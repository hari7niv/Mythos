"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const http_1 = __importDefault(require("http"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const zod_1 = require("zod");
const db_1 = require("../../db");
const providers_1 = require("../../providers");
const jobQueue_1 = require("../jobQueue");
function startFakeServer(handler) {
    return new Promise((resolve) => {
        const server = http_1.default.createServer((req, res) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                handler(req, Buffer.concat(chunks).toString('utf-8'), res);
            });
        });
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({
                url: `http://127.0.0.1:${port}`,
                close: () => new Promise((resClose) => server.close(() => resClose())),
            });
        });
    });
}
(0, vitest_1.describe)('Cold-start warm-up, adaptive timeouts, queue retries, and Activity metadata', () => {
    const cleanups = [];
    (0, vitest_1.afterEach)(async () => {
        vitest_1.vi.useRealTimers();
        while (cleanups.length > 0) {
            await cleanups.pop()();
        }
    });
    (0, vitest_1.it)('survives a 90s cold-start warm-up delay then switches to fast adaptive timeouts', async () => {
        vitest_1.vi.useFakeTimers();
        const warmupEvents = [];
        const seenTimeouts = [];
        let callCount = 0;
        const coldStartProvider = {
            id: 'cold-ol',
            name: 'Cold Ollama',
            type: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            listModels: async () => [{ id: 'llama3.1:8b', name: 'llama3.1:8b', type: 'llm' }],
            warmupModel: async (_model, opts) => {
                seenTimeouts.push(opts?.timeoutMs ?? 0);
                // Simulate 90s cold start load cleanly inside 180s default cold-start timeout
                await new Promise((resolve) => setTimeout(resolve, 90_000));
                return { ok: true, latencyMs: 90_000, tokensPerSec: 25 };
            },
            generateJSON: async (schema, _msgs, opts) => {
                callCount += 1;
                seenTimeouts.push(opts?.timeoutMs ?? 0);
                await new Promise((resolve) => setTimeout(resolve, 120));
                return schema.parse({
                    entities_mentioned: [],
                    facts: [],
                    events: [],
                    relationships: [],
                    state_changes: [],
                });
            },
            chat: async () => 'OK',
            embed: async () => [],
            health: async () => ({
                ok: true,
                latencyMs: 5,
                checkedAt: new Date().toISOString(),
            }),
        };
        const tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-coldstart-'));
        cleanups.push(() => fs_1.default.rmSync(tmpDir, { recursive: true, force: true }));
        const repo = new db_1.SqliteBookRepository(tmpDir);
        const book = repo.createBook({ title: 'Cold Start Test', author: 'Tester' });
        const sceneId = Object.keys(book.scenes)[0];
        const warmupManager = new providers_1.ExtractionWarmupManager({
            onStatusChanged: (st) => warmupEvents.push(`${st.status}:${st.message}`),
        });
        const queue = new jobQueue_1.JobQueue({
            repo,
            warmupManager,
            retryBackoffBaseMs: 10,
            getExtractionProvider: () => ({
                provider: coldStartProvider,
                model: 'llama3.1:8b',
                roleConfig: {
                    providerId: 'cold-ol',
                    model: 'llama3.1:8b',
                    contextLength: 8192,
                    maxOutputTokens: 800,
                },
            }),
        });
        cleanups.push(() => queue.dispose());
        queue.syncParagraphs({
            bookId: book.id,
            sceneId,
            paragraphs: [
                { pid: 'p_cold_1', idx: 1, text: 'Clara walked through the misty harbor at dawn.' },
            ],
        });
        // Advance 90s for cold-start warm-up + processing
        await vitest_1.vi.advanceTimersByTimeAsync(90_500);
        await queue.waitUntilIdle(book.id);
        (0, vitest_1.expect)(warmupEvents).toContain('loading:Loading model...');
        (0, vitest_1.expect)(warmupEvents.some((e) => e.startsWith('ready:'))).toBe(true);
        // Warm-up received the generous 180s cold-start timeout (> 90s)
        (0, vitest_1.expect)(seenTimeouts[0]).toBe(180_000);
        // Subsequent adaptive timeout reflects ~25 tok/s -> clamped between [15s floor, 180s ceiling]
        (0, vitest_1.expect)(seenTimeouts[1]).toBeGreaterThanOrEqual(15_000);
        (0, vitest_1.expect)(seenTimeouts[1]).toBeLessThan(180_000);
        // Extraction + opening-scene classifySceneTime run once warm-up finishes
        (0, vitest_1.expect)(callCount).toBe(2);
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
        try {
            const row = db
                .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
                .get('p_cold_1');
            (0, vitest_1.expect)(row.analyzed_hash).toBeTruthy();
            (0, vitest_1.expect)(row.status).toBe('analyzed');
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('checks LM Studio /api/v0/models loaded state, blocks until loaded or bypassed, and handles mid-stream stalls', async () => {
        let lmLoaded = false;
        const timers = [];
        const srv = await startFakeServer((req, _body, res) => {
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data: [{ id: 'local-gemma' }] }));
                return;
            }
            if (req.url === '/api/v0/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    data: [
                        {
                            id: 'local-gemma',
                            type: 'llm',
                            state: lmLoaded ? 'loaded' : 'not-loaded',
                            max_context_length: 16384,
                            loaded_context_length: 8192,
                        },
                    ],
                }));
                return;
            }
            if (req.url === '/v1/chat/completions') {
                if (lmLoaded) {
                    // Stall mid-stream on SSE chat
                    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                    res.write('data: {"choices":[{"delta":{"content":"Part 1 "}}]}\n\n');
                    timers.push(setTimeout(() => {
                        if (!res.writableEnded)
                            res.end();
                    }, 2000));
                    return;
                }
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Model is not loaded' } }));
                return;
            }
            res.writeHead(404).end();
        });
        cleanups.push(async () => {
            timers.forEach(clearTimeout);
            await srv.close();
        });
        const provider = new providers_1.OpenAICompatibleProvider({
            id: 'lm-test',
            name: 'LM Studio',
            baseUrl: `${srv.url}/v1`,
            localOnly: true,
        });
        const warmup = new providers_1.ExtractionWarmupManager();
        const notLoadedStatus = await warmup.ensureWarm({
            provider,
            model: 'local-gemma',
        });
        (0, vitest_1.expect)(notLoadedStatus.status).toBe('not-loaded');
        (0, vitest_1.expect)(notLoadedStatus.message).toBe('Model not loaded - load it in LM Studio');
        (0, vitest_1.expect)(warmup.isGateOpen('lm-test', 'local-gemma')).toBe(false);
        // User clicks "Continue anyway"
        const bypassed = warmup.bypass('lm-test', 'local-gemma');
        (0, vitest_1.expect)(bypassed.status).toBe('bypassed');
        (0, vitest_1.expect)(warmup.isGateOpen('lm-test', 'local-gemma')).toBe(true);
        // Mid-stream stall with 100ms idle timeout rejects cleanly even after chunk 1 arrived
        lmLoaded = true;
        const tokens = [];
        await (0, vitest_1.expect)(provider.chat([{ role: 'user', content: 'Stream test' }], { model: 'local-gemma', timeoutMs: 100 }, (t) => tokens.push(t))).rejects.toMatchObject({ kind: 'timeout' });
        (0, vitest_1.expect)(tokens).toEqual(['Part 1 ']);
    });
    (0, vitest_1.it)('detects reasoning models/output, handles reasoning text before JSON, and preserves valid JSON', async () => {
        const tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-think-'));
        cleanups.push(() => fs_1.default.rmSync(tmpDir, { recursive: true, force: true }));
        const store = new providers_1.ModelsConfigStore(tmpDir);
        const srv = await startFakeServer((req, body, res) => {
            if (req.url === '/api/chat') {
                const parsed = JSON.parse(body);
                if (parsed.think === false) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'unknown option "think"' }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    message: {
                        reasoning: 'Thinking step {invalid: [',
                        content: '<think>Consider entities {not json}</think>\n{"entity":"Rowan","value":"blue"}',
                    },
                    eval_count: 30,
                    eval_duration: 1_500_000_000, // 20 tok/s
                }));
                return;
            }
            res.writeHead(404).end();
        });
        cleanups.push(srv.close);
        let recordedTokPerSec = 0;
        const ollama = new providers_1.OllamaProvider({
            id: 'ol-think',
            name: 'Ollama Think',
            baseUrl: srv.url,
            localOnly: true,
            onReasoningDetected: (pid, model) => store.recordReasoningDetected(pid, model),
            onTokensPerSec: (_pid, _model, tps) => {
                recordedTokPerSec = tps;
            },
        });
        const parsed = await ollama.generateJSON(zod_1.z.object({ entity: zod_1.z.string(), value: zod_1.z.string() }), [{ role: 'user', content: 'Extract eye color' }], { model: 'qwen3:8b', keepAlive: '45m' });
        (0, vitest_1.expect)(parsed).toEqual({ entity: 'Rowan', value: 'blue' });
        (0, vitest_1.expect)(recordedTokPerSec).toBe(20);
        (0, vitest_1.expect)((0, providers_1.isLikelyThinkingModelName)('qwen3:8b')).toBe(true);
        (0, vitest_1.expect)((0, providers_1.isLikelyThinkingModelName)('deepseek-r1:7b')).toBe(true);
        (0, vitest_1.expect)(store.readConfig().reasoningWarnings?.['ol-think::qwen3:8b']).toBe(true);
    });
    (0, vitest_1.it)('retries timeouts up to 3x with backoff + smaller context, pauses after 3 consecutive timeouts, and never marks analyzed', async () => {
        const tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-retry-'));
        cleanups.push(() => fs_1.default.rmSync(tmpDir, { recursive: true, force: true }));
        const repo = new db_1.SqliteBookRepository(tmpDir);
        const book = repo.createBook({ title: 'Timeout Book', author: 'Author' });
        const sceneId = Object.keys(book.scenes)[0];
        const observedCtxLengths = [];
        let shouldTimeout = true;
        const timeoutProvider = {
            id: 'slow-prov',
            name: 'Slow Mock',
            type: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            listModels: async () => [{ id: 'slow-8b', name: 'slow-8b', type: 'llm' }],
            warmupModel: async () => ({ ok: true, latencyMs: 10, tokensPerSec: 5 }),
            generateJSON: async (schema, _msgs, opts) => {
                observedCtxLengths.push(opts?.contextLength ?? 0);
                if (shouldTimeout) {
                    throw new DOMException('Request timed out after 15000ms of inactivity', 'TimeoutError');
                }
                return schema.parse({
                    entities_mentioned: [],
                    facts: [],
                    events: [],
                    relationships: [],
                    state_changes: [],
                });
            },
            chat: async () => 'OK',
            embed: async () => [],
            health: async () => ({
                ok: true,
                latencyMs: 5,
                checkedAt: new Date().toISOString(),
            }),
        };
        const queue = new jobQueue_1.JobQueue({
            repo,
            retryBackoffBaseMs: 15,
            getExtractionProvider: () => ({
                provider: timeoutProvider,
                model: 'slow-8b',
                roleConfig: {
                    providerId: 'slow-prov',
                    model: 'slow-8b',
                    contextLength: 8000,
                    maxOutputTokens: 800,
                },
            }),
        });
        cleanups.push(() => queue.dispose());
        queue.syncParagraphs({
            bookId: book.id,
            sceneId,
            paragraphs: [
                {
                    pid: 'p_t1',
                    idx: 1,
                    text: 'One two three four five six seven eight nine words.',
                },
            ],
        });
        await queue.waitUntilIdle(book.id);
        // 3 consecutive timeouts on the 3 retry attempts pause the queue with 'too-slow'
        const pausedSnap = queue.getStatusSnapshot(book.id);
        (0, vitest_1.expect)(pausedSnap.pausedReason).toBe('too-slow');
        (0, vitest_1.expect)(pausedSnap.pausedMessage).toBe('The model is too slow or not responding');
        (0, vitest_1.expect)(pausedSnap.consecutiveTimeouts).toBe(3);
        // Paragraph must still be pending (attempts=3, NOT failed and NOT analyzed)
        (0, vitest_1.expect)(pausedSnap.pendingCount).toBe(1);
        (0, vitest_1.expect)(pausedSnap.failedCount).toBe(0);
        (0, vitest_1.expect)(pausedSnap.jobs[0].chapterNumber).toBe(1);
        (0, vitest_1.expect)(pausedSnap.jobs[0].textPreview).toBe('One two three four five six…');
        (0, vitest_1.expect)(pausedSnap.jobs[0].errorReason).toBe('Timed out');
        // Context length progressively shrank on retries: 8000 -> 4800 -> 2800
        (0, vitest_1.expect)(observedCtxLengths).toEqual([8000, 4800, 2800]);
        // DB check: NEVER marked analyzed when model never responded
        const db1 = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
        try {
            const pRow = db1
                .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
                .get('p_t1');
            (0, vitest_1.expect)(pRow.analyzed_hash).toBeNull();
            (0, vitest_1.expect)(pRow.status).toBe('pending');
        }
        finally {
            db1.close();
        }
        // Resume once model responds -> 4th attempt uses smaller context (1600) and succeeds
        shouldTimeout = false;
        queue.resumeQueue(book.id);
        await queue.waitUntilIdle(book.id);
        (0, vitest_1.expect)(observedCtxLengths[3]).toBe(1600);
        const doneSnap = queue.getStatusSnapshot(book.id);
        (0, vitest_1.expect)(doneSnap.pausedReason).toBeNull();
        (0, vitest_1.expect)(doneSnap.pendingCount).toBe(0);
        (0, vitest_1.expect)(doneSnap.completedCount).toBe(1);
        // Verify Clear completed works cleanly
        const cleared = queue.clearCompleted(book.id);
        (0, vitest_1.expect)(cleared.jobs).toHaveLength(0);
    });
    (0, vitest_1.it)('computes adaptive timeout formula, speed verdicts, and switches slow test extraction to chapter-save verdict', async () => {
        (0, vitest_1.expect)((0, providers_1.computeAdaptiveTimeoutMs)({
            isColdStart: true,
            coldStartTimeoutMs: 180_000,
        })).toBe(180_000);
        // 10 tok/s, 800 output + 800 prompt -> ~80s + 20s = 100s * 3 -> clamped to 180_000ms
        (0, vitest_1.expect)((0, providers_1.computeAdaptiveTimeoutMs)({
            isColdStart: false,
            measuredTokensPerSec: 10,
            estimatedPromptTokens: 800,
            estimatedOutputTokens: 800,
            minTimeoutMs: 15_000,
            maxTimeoutMs: 180_000,
        })).toBe(180_000);
        // Fast 100 tok/s -> expected ~8s * 3 = ~24s -> within [15s, 180s]
        const fastAdaptive = (0, providers_1.computeAdaptiveTimeoutMs)({
            isColdStart: false,
            measuredTokensPerSec: 100,
            estimatedPromptTokens: 500,
            estimatedOutputTokens: 800,
            minTimeoutMs: 15_000,
            maxTimeoutMs: 180_000,
        });
        (0, vitest_1.expect)(fastAdaptive).toBeGreaterThanOrEqual(15_000);
        (0, vitest_1.expect)(fastAdaptive).toBeLessThanOrEqual(40_000);
        (0, vitest_1.expect)((0, providers_1.classifySpeedVerdict)({ tokensPerSec: 22, latencyMs: 3000 })).toEqual({
            verdict: 'fast',
            label: 'Fast enough for live analysis',
            recommendedMode: 'live',
        });
        (0, vitest_1.expect)((0, providers_1.classifySpeedVerdict)({ tokensPerSec: 6, latencyMs: 15000 })).toEqual({
            verdict: 'background',
            label: 'Works, but use background mode',
            recommendedMode: 'live',
        });
        (0, vitest_1.expect)((0, providers_1.classifySpeedVerdict)({ tokensPerSec: 1.5, latencyMs: 35000 })).toEqual({
            verdict: 'too-slow',
            label: 'Too slow - try a smaller model',
            recommendedMode: 'on-chapter-save',
        });
        // Run runSampleExtractionTest with slow mock provider -> returns speedVerdict
        const slowSampleProvider = {
            id: 'slow-sample',
            name: 'Slow',
            type: 'openai-compatible',
            baseUrl: 'http://127.0.0.1:1234/v1',
            listModels: async () => [],
            generateJSON: async (schema) => {
                await new Promise((r) => setTimeout(r, 60));
                return schema.parse({
                    entities_mentioned: [],
                    facts: [],
                    events: [],
                    relationships: [],
                    state_changes: [],
                });
            },
            chat: async () => '',
            embed: async () => [],
            health: async () => ({
                ok: true,
                latencyMs: 1,
                checkedAt: new Date().toISOString(),
            }),
        };
        const res = await (0, providers_1.runSampleExtractionTest)({
            provider: slowSampleProvider,
            model: 'deepseek-r1-7b',
        });
        (0, vitest_1.expect)(res.ok).toBe(true);
        (0, vitest_1.expect)(res.isReasoningModel).toBe(true);
        (0, vitest_1.expect)(res.reasoningWarning).toBe('This looks like a reasoning model; it will be slow for extraction');
        (0, vitest_1.expect)(res.speedMessage).toBeTruthy();
    });
});
