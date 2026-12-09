"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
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
const contextPack_1 = require("../../pipeline/contextPack");
const extractParagraph_1 = require("../../pipeline/extractParagraph");
const index_1 = require("../index");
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
const FactSchema = zod_1.z.object({
    entity: zod_1.z.string(),
    value: zod_1.z.string(),
});
(0, vitest_1.describe)('Phase B: First-Class Ollama, LM Studio, Error Classification & Token Budgeter', () => {
    const closers = [];
    const tmpDirs = [];
    (0, vitest_1.afterEach)(async () => {
        while (closers.length > 0) {
            await closers.pop()();
        }
        while (tmpDirs.length > 0) {
            fs_1.default.rmSync(tmpDirs.pop(), { recursive: true, force: true });
        }
    });
    (0, vitest_1.it)('Fake Ollama server: options/keep_alive/think fallback, /api/show metadata, 404 model-not-found, pull JSON error, think stripping, concurrency 1', async () => {
        let rejectThinkOnce = true;
        let activeRequests = 0;
        let maxConcurrent = 0;
        const seenBodies = [];
        const srv = await startFakeServer((req, body, res) => {
            if (req.url === '/api/tags' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    models: [{ name: 'qwen3:8b' }, { name: 'nomic-embed-text' }],
                }));
                return;
            }
            if (req.url === '/api/show' && req.method === 'POST') {
                const parsed = JSON.parse(body);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (parsed.model === 'nomic-embed-text') {
                    res.end(JSON.stringify({
                        capabilities: ['embedding'],
                        model_info: { 'nomic-bert.context_length': 2048 },
                    }));
                }
                else {
                    res.end(JSON.stringify({
                        capabilities: ['completion'],
                        model_info: { 'qwen3.context_length': 32768 },
                    }));
                }
                return;
            }
            if (req.url === '/api/chat' && req.method === 'POST') {
                activeRequests += 1;
                maxConcurrent = Math.max(maxConcurrent, activeRequests);
                const parsed = JSON.parse(body);
                seenBodies.push(parsed);
                if (parsed.model === 'missing-model') {
                    activeRequests -= 1;
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: "model 'missing-model' not found" }));
                    return;
                }
                if (rejectThinkOnce && parsed.think === false) {
                    rejectThinkOnce = false;
                    activeRequests -= 1;
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'invalid option "think"' }));
                    return;
                }
                setTimeout(() => {
                    activeRequests -= 1;
                    if (parsed.stream) {
                        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
                        res.write(JSON.stringify({ message: { content: '<think>secret ' } }) + '\n');
                        res.write(JSON.stringify({ message: { content: 'notes</think>Hello ' } }) + '\n');
                        res.write(JSON.stringify({ message: { content: 'world' }, done: true }) + '\n');
                        res.end();
                        return;
                    }
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        message: {
                            reasoning: 'ignore this field {bad}',
                            content: '<think>Let me consider {pseudo json}</think>\n{"entity":"Elena","value":"Amber"}',
                        },
                    }));
                }, 25);
                return;
            }
            if (req.url === '/api/pull' && req.method === 'POST') {
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
                res.write(JSON.stringify({ error: 'invalid JSON manifest from registry' }) + '\n');
                res.end();
                return;
            }
            res.writeHead(404).end();
        });
        closers.push(srv.close);
        const ollama = new index_1.OllamaProvider({
            id: 'ollama-fake',
            name: 'Ollama',
            baseUrl: srv.url,
            localOnly: true,
        });
        const models = await ollama.listModels();
        const qwen = models.find((m) => m.id === 'qwen3:8b');
        const embed = models.find((m) => m.id === 'nomic-embed-text');
        (0, vitest_1.expect)(qwen?.type).toBe('llm');
        (0, vitest_1.expect)(qwen?.maxContextLength).toBe(32768);
        (0, vitest_1.expect)(embed?.type).toBe('embeddings');
        (0, vitest_1.expect)(embed?.maxContextLength).toBe(2048);
        // Concurrency = 1 + think:false auto fallback + options/keep_alive verification + think stripping
        const [r1, r2] = await Promise.all([
            ollama.generateJSON(FactSchema, [{ role: 'user', content: 'Extract' }], {
                model: 'qwen3:8b',
                contextLength: 4096,
                maxTokens: 700,
                temperature: 0.15,
                keepAlive: '45m',
            }),
            ollama.chat([{ role: 'user', content: 'Stream' }], { model: 'qwen3:8b', contextLength: 4096 }, () => { }),
        ]);
        (0, vitest_1.expect)(maxConcurrent).toBe(1);
        (0, vitest_1.expect)(r1).toEqual({ entity: 'Elena', value: 'Amber' });
        (0, vitest_1.expect)(r2).toBe('Hello world');
        // First call sent think:false -> rejected; second & third omitted think and sent num_ctx/num_predict/keep_alive
        const okCallBody = seenBodies.find((b) => b.think === undefined);
        (0, vitest_1.expect)(okCallBody?.keep_alive).toBe('45m');
        (0, vitest_1.expect)(okCallBody?.options?.num_ctx).toBe(4096);
        (0, vitest_1.expect)(okCallBody?.options?.num_predict).toBe(700);
        // 404 model-not-found classified cleanly
        await (0, vitest_1.expect)(ollama.generateJSON(FactSchema, [{ role: 'user', content: 'Hi' }], {
            model: 'missing-model',
        })).rejects.toMatchObject({ kind: 'model-not-found' });
        // pullModel must NOT swallow errors containing the word "JSON"
        await (0, vitest_1.expect)(ollama.pullModel('bad-model')).rejects.toThrow(/invalid JSON manifest/i);
    });
    (0, vitest_1.it)('Fake LM Studio server: /v1/models + /api/v0/models filtering, empty model guard, schema rejection fallback remembered, think stripping, overflow recovery', async () => {
        const tmp = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-lmstudio-test-'));
        tmpDirs.push(tmp);
        const store = new index_1.ModelsConfigStore(tmp);
        store.upsertProvider({
            id: 'lm-1',
            name: 'LM Studio',
            type: 'openai-compatible',
            baseUrl: 'http://127.0.0.1:1234/v1',
        });
        let schemaAttemptCount = 0;
        let promptOnlyCount = 0;
        const srv = await startFakeServer((req, body, res) => {
            if (req.url === '/v1/models' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    data: [
                        { id: 'qwen2.5-7b-instruct' },
                        { id: 'nomic-embed-text-v1.5' },
                        { id: 'deepseek-r1-distill' },
                    ],
                }));
                return;
            }
            if (req.url === '/api/v0/models' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    object: 'list',
                    data: [
                        {
                            id: 'qwen2.5-7b-instruct',
                            type: 'llm',
                            state: 'loaded',
                            max_context_length: 32768,
                            loaded_context_length: 4096,
                        },
                        {
                            id: 'nomic-embed-text-v1.5',
                            type: 'embeddings',
                            state: 'loaded',
                            max_context_length: 2048,
                            loaded_context_length: 2048,
                        },
                        {
                            id: 'deepseek-r1-distill',
                            type: 'llm',
                            state: 'not-loaded',
                            max_context_length: 16384,
                        },
                    ],
                }));
                return;
            }
            if (req.url === '/v1/chat/completions' && req.method === 'POST') {
                const parsed = JSON.parse(body);
                if (parsed.model === 'deepseek-r1-distill') {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: { message: 'Model is not loaded' } }));
                    return;
                }
                if (parsed.response_format?.type === 'json_schema') {
                    schemaAttemptCount += 1;
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        error: { message: 'response_format json_schema is not supported' },
                    }));
                    return;
                }
                promptOnlyCount += 1;
                if (parsed.stream) {
                    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                    res.write('data: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\n\n');
                    res.write('data: {"choices":[{"delta":{"content":"<think>draft</think>Answer"}}]}\n\n');
                    res.write('data: [DONE]\n\n');
                    res.end();
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    choices: [
                        {
                            message: {
                                reasoning_content: 'secret {not valid json}',
                                content: '<think>thinking {bad: json}</think>{"entity":"Marcus","value":"Key"}',
                            },
                        },
                    ],
                }));
                return;
            }
            res.writeHead(404).end();
        });
        closers.push(srv.close);
        const lm = new index_1.OpenAICompatibleProvider({
            id: 'lm-1',
            name: 'LM Studio',
            baseUrl: `${srv.url}/v1`,
            localOnly: true,
            promptOnlyModels: store.getPromptOnlyModelsForProvider('lm-1'),
            onStructuredOutputFallback: (pid, model) => store.recordStructuredOutputFallback(pid, model),
        });
        // Empty model must block with "Choose a model"
        await (0, vitest_1.expect)(lm.generateJSON(FactSchema, [{ role: 'user', content: 'hi' }], {
            model: '',
        })).rejects.toThrow(/Choose a model/);
        const listed = await lm.listModels();
        const chatOnly = listed.filter((m) => m.type !== 'embeddings');
        const embedOnly = listed.filter((m) => m.type === 'embeddings');
        (0, vitest_1.expect)(chatOnly.map((m) => m.id)).toEqual([
            'qwen2.5-7b-instruct',
            'deepseek-r1-distill',
        ]);
        (0, vitest_1.expect)(embedOnly.map((m) => m.id)).toEqual(['nomic-embed-text-v1.5']);
        (0, vitest_1.expect)(listed.find((m) => m.id === 'qwen2.5-7b-instruct')?.loadedContextLength).toBe(4096);
        (0, vitest_1.expect)(listed.find((m) => m.id === 'deepseek-r1-distill')?.state).toBe('not-loaded');
        // First call tries strict json_schema (rejected -> falls back + persists warning)
        const first = await lm.generateJSON(FactSchema, [{ role: 'user', content: 'Extract' }], { model: 'qwen2.5-7b-instruct' });
        (0, vitest_1.expect)(first).toEqual({ entity: 'Marcus', value: 'Key' });
        (0, vitest_1.expect)(schemaAttemptCount).toBe(1);
        (0, vitest_1.expect)(promptOnlyCount).toBe(1);
        (0, vitest_1.expect)(store.readConfig().structuredOutputWarnings?.['lm-1::qwen2.5-7b-instruct']).toBe(true);
        // Second call remembers prompt-only choice and does NOT retry failing json_schema
        const second = await lm.generateJSON(FactSchema, [{ role: 'user', content: 'Extract again' }], { model: 'qwen2.5-7b-instruct' });
        (0, vitest_1.expect)(second).toEqual({ entity: 'Marcus', value: 'Key' });
        (0, vitest_1.expect)(schemaAttemptCount).toBe(1);
        (0, vitest_1.expect)(promptOnlyCount).toBe(2);
        // SSE stream strips <think> and ignores delta.reasoning_content
        const streamedTokens = [];
        const streamed = await lm.chat([{ role: 'user', content: 'Ask' }], { model: 'qwen2.5-7b-instruct' }, (t) => streamedTokens.push(t));
        (0, vitest_1.expect)(streamed).toBe('Answer');
        // Unloaded model classified cleanly
        await (0, vitest_1.expect)(lm.generateJSON(FactSchema, [{ role: 'user', content: 'hi' }], {
            model: 'deepseek-r1-distill',
        })).rejects.toMatchObject({ kind: 'model-not-loaded' });
    });
    (0, vitest_1.it)('classifies all 7 error kinds, strips braces inside unclosed thinking text, and shrinks contextPack under tight token budgets', async () => {
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({ err: new Error('connect ECONNREFUSED') }).kind).toBe('server-not-running');
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({ statusCode: 404, responseText: 'model not found' }).kind).toBe('model-not-found');
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({ statusCode: 400, responseText: 'model not loaded' }).kind).toBe('model-not-loaded');
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({
            statusCode: 400,
            responseText: 'Prompt exceeds the available context length',
        }).kind).toBe('context-overflow');
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({ err: new DOMException('timed out', 'TimeoutError') }).kind).toBe('timeout');
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({
            statusCode: 400,
            responseText: 'response_format json_schema unsupported',
        }).kind).toBe('unsupported-structured-output');
        (0, vitest_1.expect)((0, index_1.classifyProviderError)({ err: new Error('Invalid JSON response') }).kind).toBe('invalid-output');
        // Unclosed thinking prose containing braces before valid JSON object
        const tricky = '<think>Maybe {foo: bar} or {baz\nThen actual output:\n{"entity":"Lyra","value":"Scar"}';
        (0, vitest_1.expect)((0, index_1.repairAndParseJson)(tricky)).toEqual({ entity: 'Lyra', value: 'Scar' });
        // Token budgeter + context-overflow single retry inside extractAndPersistParagraph
        const tmp = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-budget-test-'));
        tmpDirs.push(tmp);
        const repo = new db_1.SqliteBookRepository(tmp);
        const book = repo.createBook({ title: 'Budget Book', author: 'Tester' });
        const sceneId = Object.keys(book.scenes)[0];
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
        try {
            const pText = 'Elena held the brass astrolabe steady.';
            const old1 = 'Old paragraph 1 '.repeat(40);
            const old2 = 'Old paragraph 2 '.repeat(40);
            db.prepare(`INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status)
         VALUES ('p1', ?, 1, ?, 'h1', 'done'),
                ('p2', ?, 2, ?, 'h2', 'done'),
                ('p3', ?, 3, ?, 'h3', 'pending')`).run(sceneId, old1, sceneId, old2, sceneId, pText);
            // Update hashes accurately
            const { hashParagraphText } = await Promise.resolve().then(() => __importStar(require('../../db/repository')));
            const targetHash = hashParagraphText(pText);
            db.prepare(`UPDATE paragraphs SET text_hash = ? WHERE id = 'p3'`).run(targetHash);
            const budget = (0, contextPack_1.computePromptTokenBudget)({
                contextLength: 2048,
                maxOutputTokens: 512,
                schemaTokens: 550,
            });
            (0, vitest_1.expect)(budget).toBe(986);
            const pack = (0, contextPack_1.buildExtractionContextPack)(db, sceneId, 3, pText, {
                contextLength: 1600,
                maxOutputTokens: 600,
                schemaTokens: 550,
            });
            (0, vitest_1.expect)(pack.estimatedTokens).toBeLessThanOrEqual((0, contextPack_1.computePromptTokenBudget)({
                contextLength: 1600,
                maxOutputTokens: 600,
                schemaTokens: 550,
            }));
            (0, vitest_1.expect)(pack.promptText).toContain('Elena held the brass astrolabe steady.');
            (0, vitest_1.expect)((0, contextPack_1.estimateTokens)('abcdefg')).toBe(2);
            // Context-overflow retry once with halved budget
            const promptLengths = [];
            let callNum = 0;
            const overflowProvider = {
                id: 'mock-ov',
                name: 'Overflow',
                type: 'openai-compatible',
                baseUrl: 'http://127.0.0.1:1234/v1',
                listModels: async () => [],
                chat: async () => '',
                embed: async () => [],
                health: async () => ({
                    ok: true,
                    latencyMs: 1,
                    checkedAt: new Date().toISOString(),
                }),
                generateJSON: async (schema, messages) => {
                    callNum += 1;
                    promptLengths.push(messages[1].content.length);
                    if (callNum === 1) {
                        throw new index_1.ProviderClassifiedError((0, index_1.classifyProviderError)({
                            statusCode: 400,
                            responseText: 'exceeds context length',
                        }));
                    }
                    return schema.parse({
                        entities_mentioned: [],
                        facts: [],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    });
                },
            };
            const res = await (0, extractParagraph_1.extractAndPersistParagraph)({
                db,
                provider: overflowProvider,
                model: 'test-model',
                sceneId,
                paragraphId: 'p3',
                paragraphIdx: 3,
                textHash: targetHash,
                roleConfig: { contextLength: 4096, maxOutputTokens: 1000 },
            });
            (0, vitest_1.expect)(res.extracted).toBe(true);
            (0, vitest_1.expect)(callNum).toBe(2);
            (0, vitest_1.expect)(promptLengths[1]).toBeLessThanOrEqual(promptLengths[0]);
        }
        finally {
            db.close();
        }
    });
});
