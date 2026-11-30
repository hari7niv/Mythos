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
const secrets_1 = require("../../secrets");
const index_1 = require("../index");
function startMockServer(handler) {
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
(0, vitest_1.describe)('LLM Providers, JSON Repair/Retry, Local-Only, and Secrets', () => {
    const closers = [];
    const tmpDirs = [];
    (0, vitest_1.afterEach)(async () => {
        while (closers.length > 0) {
            const fn = closers.pop();
            await fn();
        }
        while (tmpDirs.length > 0) {
            const dir = tmpDirs.pop();
            fs_1.default.rmSync(dir, { recursive: true, force: true });
        }
    });
    (0, vitest_1.it)('OllamaProvider: listModels, generateJSON with repair, streaming chat, embed, and pullModel progress', async () => {
        let chatCalls = 0;
        const srv = await startMockServer((req, body, res) => {
            if (req.url === '/api/tags' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    models: [{ name: 'qwen2.5:7b-instruct' }, { name: 'nomic-embed-text' }],
                }));
                return;
            }
            if (req.url === '/api/chat' && req.method === 'POST') {
                const parsed = JSON.parse(body);
                if (parsed.stream) {
                    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
                    res.write(JSON.stringify({ message: { content: 'Blue ' }, done: false }) + '\n');
                    res.write(JSON.stringify({ message: { content: 'eyes.' }, done: true }) + '\n');
                    res.end();
                    return;
                }
                chatCalls += 1;
                (0, vitest_1.expect)(parsed.format).toBeDefined();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                // Return markdown-fenced JSON with a trailing comma to exercise repair
                res.end(JSON.stringify({
                    message: {
                        content: '```json\n{"entity": "Elena", "value": "Blue",}\n```',
                    },
                }));
                return;
            }
            if (req.url === '/api/embed' && req.method === 'POST') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ embeddings: [[0.1, 0.2, 0.3]] }));
                return;
            }
            if (req.url === '/api/pull' && req.method === 'POST') {
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
                res.write(JSON.stringify({ status: 'downloading', completed: 50, total: 100 }) + '\n');
                res.write(JSON.stringify({ status: 'success' }) + '\n');
                res.end();
                return;
            }
            res.writeHead(404).end();
        });
        closers.push(srv.close);
        const ollama = new index_1.OllamaProvider({
            id: 'ollama-local',
            name: 'Ollama',
            baseUrl: srv.url,
            localOnly: true,
        });
        const health = await ollama.health();
        (0, vitest_1.expect)(health.ok).toBe(true);
        (0, vitest_1.expect)(health.modelsCount).toBe(2);
        const models = await ollama.listModels();
        (0, vitest_1.expect)(models.map((m) => m.id)).toEqual([
            'qwen2.5:7b-instruct',
            'nomic-embed-text',
        ]);
        const jsonOut = await ollama.generateJSON(FactSchema, [
            { role: 'user', content: 'Extract eye color' },
        ]);
        (0, vitest_1.expect)(jsonOut).toEqual({ entity: 'Elena', value: 'Blue' });
        (0, vitest_1.expect)(chatCalls).toBe(1);
        const tokens = [];
        const chatOut = await ollama.chat([{ role: 'user', content: 'Say it' }], { model: 'qwen2.5:7b-instruct' }, (t) => tokens.push(t));
        (0, vitest_1.expect)(chatOut).toBe('Blue eyes.');
        (0, vitest_1.expect)(tokens).toEqual(['Blue ', 'eyes.']);
        const vecs = await ollama.embed(['hello']);
        (0, vitest_1.expect)(vecs).toEqual([[0.1, 0.2, 0.3]]);
        const progressEvents = [];
        await ollama.pullModel('qwen2.5:7b-instruct', (p) => {
            if (p.percent !== undefined)
                progressEvents.push(p.percent);
        });
        (0, vitest_1.expect)(progressEvents).toContain(50);
        (0, vitest_1.expect)(progressEvents).toContain(100);
    });
    (0, vitest_1.it)('OpenAICompatibleProvider: auth header, retry once on invalid schema, and discard if still invalid', async () => {
        let attempt = 0;
        let seenAuth = '';
        const srv = await startMockServer((req, body, res) => {
            seenAuth = String(req.headers.authorization || '');
            if (req.url === '/models' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data: [{ id: 'local-llama' }] }));
                return;
            }
            if (req.url === '/chat/completions' && req.method === 'POST') {
                const parsed = JSON.parse(body);
                if (parsed.stream) {
                    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                    res.write('data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
                    res.write('data: {"choices":[{"delta":{"content":"there"}}]}\n\n');
                    res.write('data: [DONE]\n\n');
                    res.end();
                    return;
                }
                attempt += 1;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (attempt === 1) {
                    // Missing required "value" field -> triggers 1 retry
                    res.end(JSON.stringify({
                        choices: [{ message: { content: JSON.stringify({ entity: 'Elena' }) } }],
                    }));
                    return;
                }
                if (attempt === 2) {
                    // Retry succeeds
                    res.end(JSON.stringify({
                        choices: [
                            {
                                message: {
                                    content: JSON.stringify({ entity: 'Elena', value: 'Blue' }),
                                },
                            },
                        ],
                    }));
                    return;
                }
                // Attempts 3 & 4 always invalid -> discarded (returns null)
                res.end(JSON.stringify({
                    choices: [{ message: { content: 'not json at all' } }],
                }));
                return;
            }
            if (req.url === '/embeddings' && req.method === 'POST') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.9, 0.8] }] }));
                return;
            }
            res.writeHead(404).end();
        });
        closers.push(srv.close);
        const provider = new index_1.OpenAICompatibleProvider({
            id: 'lm-studio',
            name: 'LM Studio',
            baseUrl: srv.url,
            apiKey: 'sk-test-secret-1234',
            localOnly: true,
        });
        const models = await provider.listModels();
        (0, vitest_1.expect)(models[0].id).toBe('local-llama');
        (0, vitest_1.expect)(seenAuth).toBe('Bearer sk-test-secret-1234');
        // Attempt 1 fails Zod -> Attempt 2 succeeds
        const retried = await provider.generateJSON(FactSchema, [
            { role: 'user', content: 'Extract' },
        ]);
        (0, vitest_1.expect)(retried).toEqual({ entity: 'Elena', value: 'Blue' });
        (0, vitest_1.expect)(attempt).toBe(2);
        // Attempts 3 & 4 fail -> discarded (returns null)
        const discarded = await provider.generateJSON(FactSchema, [
            { role: 'user', content: 'Extract again' },
        ]);
        (0, vitest_1.expect)(discarded).toBeNull();
        (0, vitest_1.expect)(attempt).toBe(4);
        const streamed = [];
        const chat = await provider.chat([{ role: 'user', content: 'Hello' }], undefined, (t) => streamed.push(t));
        (0, vitest_1.expect)(chat).toBe('Hi there');
        (0, vitest_1.expect)(streamed).toEqual(['Hi ', 'there']);
        const emb = await provider.embed(['test']);
        (0, vitest_1.expect)(emb).toEqual([[0.9, 0.8]]);
    });
    (0, vitest_1.it)('AnthropicProvider: tool-use structured output, x-api-key header, and abort support', async () => {
        let seenKey = '';
        let seenToolName = '';
        const srv = await startMockServer((req, body, res) => {
            seenKey = String(req.headers['x-api-key'] || '');
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ data: [{ id: 'claude-3-5-haiku-20241022' }] }));
                return;
            }
            if (req.url === '/v1/messages') {
                const parsed = JSON.parse(body);
                if (parsed.tool_choice?.name) {
                    seenToolName = parsed.tool_choice.name;
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        content: [
                            {
                                type: 'tool_use',
                                name: 'submit_output',
                                input: { entity: 'Marcus', value: 'Silver Key' },
                            },
                        ],
                    }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ content: [{ type: 'text', text: 'Answer.' }] }));
                return;
            }
            res.writeHead(404).end();
        });
        closers.push(srv.close);
        const anthropic = new index_1.AnthropicProvider({
            id: 'anth',
            name: 'Anthropic Mock',
            baseUrl: srv.url,
            apiKey: 'sk-ant-secret-8888',
            localOnly: true,
        });
        const out = await anthropic.generateJSON(FactSchema, [
            { role: 'user', content: 'Extract item' },
        ]);
        (0, vitest_1.expect)(out).toEqual({ entity: 'Marcus', value: 'Silver Key' });
        (0, vitest_1.expect)(seenKey).toBe('sk-ant-secret-8888');
        (0, vitest_1.expect)(seenToolName).toBe('submit_output');
        // Verify abort signal support
        const ac = new AbortController();
        ac.abort(new Error('Cancelled by user'));
        await (0, vitest_1.expect)(anthropic.generateJSON(FactSchema, [{ role: 'user', content: 'Aborted' }], { signal: ac.signal })).rejects.toThrow();
    });
    (0, vitest_1.it)('Local-only mode blocks non-localhost endpoints and SecretsStore never leaks keys in public IPC payloads', async () => {
        const cloudProvider = new index_1.OpenAICompatibleProvider({
            id: 'openai-cloud',
            name: 'OpenAI',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-cloud-9999',
            localOnly: true,
        });
        await (0, vitest_1.expect)(cloudProvider.listModels()).rejects.toBeInstanceOf(index_1.LocalOnlyBlockedError);
        const dir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-secrets-test-'));
        tmpDirs.push(dir);
        const mockCipher = {
            isAvailable: () => true,
            encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf-8').toString('base64'),
            decrypt: (cipherText) => {
                const decoded = Buffer.from(cipherText, 'base64').toString('utf-8');
                return decoded.replace(/^enc:/, '');
            },
        };
        const rawSecret = 'sk-super-secret-value-9999';
        const secretsStore = new secrets_1.SecretsStore(dir, mockCipher);
        secretsStore.setSecret('openai-cloud', rawSecret);
        // Ensure raw secret is NOT written in plain text on disk
        const rawDisk = fs_1.default.readFileSync(path_1.default.join(dir, 'mythos-secrets.json'), 'utf-8');
        (0, vitest_1.expect)(rawDisk).not.toContain(rawSecret);
        (0, vitest_1.expect)(secretsStore.getSecret('openai-cloud')).toBe(rawSecret);
        (0, vitest_1.expect)((0, secrets_1.maskApiKey)(rawSecret)).toBe('sk-••••9999');
        // Ensure public IPC state sent to renderer never contains raw API keys
        const configStore = new index_1.ModelsConfigStore(dir);
        configStore.upsertProvider({
            id: 'openai-cloud',
            name: 'OpenAI',
            type: 'openai-compatible',
            baseUrl: 'https://api.openai.com/v1',
        });
        const publicState = configStore.toPublicState(configStore.readConfig(), secretsStore.getAllDecrypted());
        const serializedIpc = JSON.stringify(publicState);
        (0, vitest_1.expect)(serializedIpc).not.toContain(rawSecret);
        const cloudPublic = publicState.providers.find((p) => p.id === 'openai-cloud');
        (0, vitest_1.expect)(cloudPublic?.hasApiKey).toBe(true);
        (0, vitest_1.expect)(cloudPublic?.maskedApiKey).toBe('sk-••••9999');
    });
});
