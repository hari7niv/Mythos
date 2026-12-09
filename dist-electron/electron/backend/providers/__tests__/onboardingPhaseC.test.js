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
const secrets_1 = require("../../secrets");
const index_1 = require("../index");
function createTempDir(prefix) {
    return fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), prefix));
}
async function startTestServer(handler) {
    const server = http_1.default.createServer(handler);
    await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    return {
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        }),
    };
}
(0, vitest_1.describe)('Phase C: Onboarding, Role Tests, Trusted LAN, Keychain', () => {
    const cleanups = [];
    (0, vitest_1.afterEach)(async () => {
        while (cleanups.length > 0) {
            const fn = cleanups.pop();
            await fn();
        }
    });
    (0, vitest_1.it)('starts with unassigned roles and no hard-coded model names', () => {
        const dir = createTempDir('mythos-cfg-');
        cleanups.push(() => fs_1.default.rmSync(dir, { recursive: true, force: true }));
        const store = new index_1.ModelsConfigStore(dir);
        const cfg = store.readConfig();
        const pub = store.toPublicState(cfg, {}, true);
        (0, vitest_1.expect)(pub.providers).toEqual([]);
        (0, vitest_1.expect)(pub.onboardingCompleted).toBe(false);
        (0, vitest_1.expect)(pub.trustedLanHosts).toEqual([]);
        (0, vitest_1.expect)(pub.localOnly).toBe(true);
        (0, vitest_1.expect)(pub.keychainAvailable).toBe(true);
        (0, vitest_1.expect)(pub.roles.extraction.providerId).toBe('');
        (0, vitest_1.expect)(pub.roles.extraction.model).toBe('');
        (0, vitest_1.expect)(pub.roles.verification.model).toBe('');
        (0, vitest_1.expect)(pub.roles.askStory.model).toBe('');
        (0, vitest_1.expect)(pub.roles.embeddings.model).toBe('');
        const noKeychainPub = store.toPublicState(cfg, {}, false);
        (0, vitest_1.expect)(noKeychainPub.keychainAvailable).toBe(false);
    });
    (0, vitest_1.it)('detects local Ollama and LM Studio loopback servers and recommends models', async () => {
        const ollamaServer = await startTestServer((req, res) => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/api/tags') {
                res.end(JSON.stringify({
                    models: [
                        { name: 'nomic-embed-text:latest' },
                        { name: 'qwen2.5:7b-instruct' },
                    ],
                }));
                return;
            }
            if (req.url === '/api/ps') {
                res.end(JSON.stringify({
                    models: [
                        {
                            name: 'qwen2.5:7b-instruct',
                            context_length: 8192,
                        },
                    ],
                }));
                return;
            }
            res.statusCode = 404;
            res.end('{}');
        });
        cleanups.push(ollamaServer.close);
        const lmServer = await startTestServer((req, res) => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/v1/models') {
                res.end(JSON.stringify({
                    data: [
                        {
                            id: 'llama-3.1-8b-instruct',
                            type: 'llm',
                            state: 'loaded',
                            max_context_length: 16384,
                            loaded_context_length: 8192,
                        },
                    ],
                }));
                return;
            }
            res.statusCode = 404;
            res.end('{}');
        });
        cleanups.push(lmServer.close);
        const detected = await (0, index_1.detectLocalProviders)({
            ollamaBaseUrl: ollamaServer.url,
            lmStudioBaseUrl: `${lmServer.url}/v1`,
            timeoutMs: 2000,
        });
        (0, vitest_1.expect)(detected).toHaveLength(2);
        const ollama = detected.find((d) => d.kind === 'ollama');
        (0, vitest_1.expect)(ollama.recommendedExtractionModel).toBe('qwen2.5:7b-instruct');
        (0, vitest_1.expect)(ollama.recommendedEmbeddingsModel).toBe('nomic-embed-text:latest');
        const lm = detected.find((d) => d.kind === 'lmstudio');
        (0, vitest_1.expect)(lm.recommendedExtractionModel).toBe('llama-3.1-8b-instruct');
        (0, vitest_1.expect)(lm.recommendedEmbeddingsModel).toBeNull();
        // Non-loopback host passed to detectLocalProviders is never probed
        const remoteIgnored = await (0, index_1.detectLocalProviders)({
            ollamaBaseUrl: 'http://192.168.1.88:11434',
            lmStudioBaseUrl: 'https://api.example.com/v1',
            timeoutMs: 500,
        });
        (0, vitest_1.expect)(remoteIgnored).toEqual([]);
        (0, vitest_1.expect)((0, index_1.recommendExtractionModel)([
            { id: 'bge-small', name: 'bge-small', type: 'embeddings' },
            { id: 'mistral:7b', name: 'mistral:7b', type: 'llm' },
        ])).toBe('mistral:7b');
        (0, vitest_1.expect)((0, index_1.recommendEmbeddingModel)([
            { id: 'mistral:7b', name: 'mistral:7b', type: 'llm' },
            { id: 'mxbai-embed-large', name: 'mxbai-embed-large', type: 'embeddings' },
        ])).toBe('mxbai-embed-large');
    });
    (0, vitest_1.it)('runs built-in sample extraction test, filters grounded facts, and reports latency + tok/s', async () => {
        const server = await startTestServer(async (req, res) => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/api/chat') {
                res.end(JSON.stringify({
                    message: {
                        content: JSON.stringify({
                            entities_mentioned: [
                                { surface: 'Mara', resolved_entity_id: null, category: 'character' },
                                { surface: 'Ashwood Archive', resolved_entity_id: null, category: 'location' },
                            ],
                            facts: [
                                {
                                    entity: 'Mara',
                                    attribute: 'eye_color',
                                    value: 'green',
                                    scope: 'permanent',
                                    certainty: 'stated',
                                    claimed_by: null,
                                    evidence: 'her green eyes scanning the cracked slate floor',
                                },
                                {
                                    entity: 'Mara',
                                    attribute: 'weapon',
                                    value: 'silver sword',
                                    scope: 'current',
                                    certainty: 'stated',
                                    claimed_by: null,
                                    evidence: 'not actually in the sample paragraph at all',
                                },
                            ],
                            events: [],
                            relationships: [],
                            state_changes: [],
                        }),
                    },
                }));
                return;
            }
            res.statusCode = 404;
            res.end('{}');
        });
        cleanups.push(server.close);
        const provider = new index_1.OllamaProvider({
            id: 'ollama-test',
            name: 'Ollama',
            baseUrl: server.url,
            localOnly: true,
        });
        const result = await (0, index_1.runSampleExtractionTest)({
            provider,
            model: 'qwen2.5:7b-instruct',
        });
        (0, vitest_1.expect)(result.ok).toBe(true);
        (0, vitest_1.expect)(result.sampleParagraph).toBe(index_1.SAMPLE_ONBOARDING_PARAGRAPH);
        (0, vitest_1.expect)(result.latencyMs).toBeGreaterThan(0);
        (0, vitest_1.expect)(result.tokensPerSec).toBeGreaterThan(0);
        (0, vitest_1.expect)(result.entities).toHaveLength(2);
        // Ungrounded fact must be filtered out
        (0, vitest_1.expect)(result.facts).toHaveLength(1);
        (0, vitest_1.expect)(result.facts[0]).toMatchObject({
            entity: 'Mara',
            attribute: 'eye_color',
            value: 'green',
        });
    });
    (0, vitest_1.it)('tests assigned roles (extraction, embeddings, missing model, unassigned)', async () => {
        const server = await startTestServer(async (req, res) => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/v1/models' || req.url === '/api/v0/models') {
                res.end(JSON.stringify({
                    data: [
                        {
                            id: 'local-chat',
                            type: 'llm',
                            state: 'loaded',
                            loaded_context_length: 8192,
                            max_context_length: 32768,
                        },
                        {
                            id: 'local-embed',
                            type: 'embeddings',
                            state: 'loaded',
                            max_context_length: 2048,
                        },
                    ],
                }));
                return;
            }
            if (req.url === '/v1/chat/completions') {
                res.end(JSON.stringify({
                    choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
                }));
                return;
            }
            if (req.url === '/v1/embeddings') {
                res.end(JSON.stringify({
                    data: [{ embedding: [0.1, 0.2, 0.3] }],
                }));
                return;
            }
            res.statusCode = 404;
            res.end('{}');
        });
        cleanups.push(server.close);
        const provider = new index_1.OpenAICompatibleProvider({
            id: 'lm-test',
            name: 'LM Studio',
            baseUrl: `${server.url}/v1`,
            localOnly: true,
        });
        const unassigned = await (0, index_1.testRoleAssignment)({
            role: 'extraction',
            provider: null,
            model: '',
        });
        (0, vitest_1.expect)(unassigned.ok).toBe(false);
        const extOk = await (0, index_1.testRoleAssignment)({
            role: 'extraction',
            provider,
            model: 'local-chat',
            roleConfig: { contextLength: 8192, structuredOutputMode: 'auto' },
        });
        (0, vitest_1.expect)(extOk.ok).toBe(true);
        (0, vitest_1.expect)(extOk.loadedContextLength).toBe(8192);
        (0, vitest_1.expect)(extOk.structuredOutputEnforced).toBe(true);
        const embOk = await (0, index_1.testRoleAssignment)({
            role: 'embeddings',
            provider,
            model: 'local-embed',
        });
        (0, vitest_1.expect)(embOk.ok).toBe(true);
        (0, vitest_1.expect)(embOk.message).toContain('3d embeddings');
        const missingModel = await (0, index_1.testRoleAssignment)({
            role: 'extraction',
            provider,
            model: 'does-not-exist',
        });
        (0, vitest_1.expect)(missingModel.ok).toBe(false);
        (0, vitest_1.expect)(missingModel.errorInfo?.kind).toBe('model-not-found');
    });
    (0, vitest_1.it)('enforces Local-only mode while allowing explicit Trusted LAN hosts', () => {
        const dir = createTempDir('mythos-lan-');
        cleanups.push(() => fs_1.default.rmSync(dir, { recursive: true, force: true }));
        const store = new index_1.ModelsConfigStore(dir);
        store.setTrustedLanHosts(['http://192.168.1.50:11434/', 'STUDIO-MAC.local']);
        const cfg = store.readConfig();
        (0, vitest_1.expect)(cfg.trustedLanHosts).toEqual(['192.168.1.50:11434', 'studio-mac.local']);
        (0, vitest_1.expect)(() => (0, index_1.assertEndpointAllowed)('http://192.168.1.50:11434/api/tags', true, [])).toThrow(index_1.LocalOnlyBlockedError);
        (0, vitest_1.expect)(() => (0, index_1.assertEndpointAllowed)('http://192.168.1.50:11434/api/tags', true, cfg.trustedLanHosts)).not.toThrow();
        (0, vitest_1.expect)(() => (0, index_1.assertEndpointAllowed)('http://studio-mac.local:1234/v1/models', true, cfg.trustedLanHosts)).not.toThrow();
        (0, vitest_1.expect)(() => (0, index_1.assertEndpointAllowed)('https://api.openai.com/v1/chat/completions', true, cfg.trustedLanHosts)).toThrow(index_1.LocalOnlyBlockedError);
    });
    (0, vitest_1.it)('refuses to store API keys when OS keychain is unavailable and never writes plaintext', () => {
        const dir = createTempDir('mythos-keychain-');
        cleanups.push(() => fs_1.default.rmSync(dir, { recursive: true, force: true }));
        const unavailableCipher = {
            isAvailable: () => false,
            encrypt: () => {
                throw new Error('Should not be called');
            },
            decrypt: () => {
                throw new Error('Should not be called');
            },
        };
        const store = new secrets_1.SecretsStore(dir, unavailableCipher);
        (0, vitest_1.expect)(() => store.setSecret('prov-cloud', 'sk-secret-value')).toThrow(/keychain encryption/i);
        (0, vitest_1.expect)(fs_1.default.existsSync(path_1.default.join(dir, 'mythos-secrets.json'))).toBe(false);
    });
});
