"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OllamaProvider = void 0;
const jsonRepair_1 = require("./jsonRepair");
const types_1 = require("./types");
class OllamaProvider {
    id;
    name;
    type = 'ollama';
    baseUrl;
    localOnly;
    constructor(params) {
        this.id = params.id;
        this.name = params.name;
        this.baseUrl = (0, types_1.normalizeBaseUrl)(params.baseUrl || 'http://127.0.0.1:11434');
        this.localOnly = params.localOnly;
    }
    async listModels(signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/tags`, { method: 'GET' }, 8000, signal);
        if (!res.ok) {
            throw new Error(`Ollama returned ${res.status} on /api/tags`);
        }
        const data = (await res.json());
        return (data.models || []).map((m) => ({
            id: m.name,
            name: m.name,
        }));
    }
    async generateJSON(schema, messages, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        return (0, jsonRepair_1.generateValidatedJSON)(schema, messages, async (msgs, jsonSchema, callOpts) => {
            const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: callOpts?.model || 'qwen2.5:7b-instruct',
                    messages: msgs,
                    stream: false,
                    format: jsonSchema,
                    options: {
                        temperature: callOpts?.temperature ?? 0.1,
                    },
                }),
            }, callOpts?.timeoutMs ?? 45000, callOpts?.signal);
            if (!res.ok) {
                throw new Error(`Ollama /api/chat failed with ${res.status}`);
            }
            const data = (await res.json());
            return data.message?.content ?? data.response ?? '';
        }, opts);
    }
    async chat(messages, opts, onToken) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        const streaming = Boolean(onToken);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: opts?.model || 'qwen2.5:7b-instruct',
                messages,
                stream: streaming,
                options: {
                    temperature: opts?.temperature ?? 0.2,
                },
            }),
        }, opts?.timeoutMs ?? 60000, opts?.signal);
        if (!res.ok) {
            throw new Error(`Ollama /api/chat failed with ${res.status}`);
        }
        if (!streaming || !res.body) {
            const data = (await res.json());
            return data.message?.content || '';
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let fullText = '';
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed)
                    continue;
                try {
                    const chunk = JSON.parse(trimmed);
                    const token = chunk.message?.content || '';
                    if (token) {
                        fullText += token;
                        onToken?.(token);
                    }
                }
                catch {
                    // Ignore partial NDJSON line
                }
            }
        }
        return fullText;
    }
    async embed(texts, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        if (texts.length === 0)
            return [];
        const model = opts?.model || 'nomic-embed-text';
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/embed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, input: texts }),
        }, opts?.timeoutMs ?? 30000, opts?.signal);
        if (res.ok) {
            const data = (await res.json());
            if (Array.isArray(data.embeddings)) {
                return data.embeddings;
            }
        }
        // Fallback for older Ollama versions using /api/embeddings
        const vectors = [];
        for (const text of texts) {
            const singleRes = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/embeddings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model, prompt: text }),
            }, opts?.timeoutMs ?? 30000, opts?.signal);
            if (!singleRes.ok) {
                throw new Error(`Ollama embeddings failed with ${singleRes.status}`);
            }
            const singleData = (await singleRes.json());
            vectors.push(singleData.embedding || []);
        }
        return vectors;
    }
    async pullModel(model, onProgress, signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: model, stream: true }),
        }, 600000, signal);
        if (!res.ok) {
            throw new Error(`Ollama /api/pull failed with ${res.status}`);
        }
        if (!res.body) {
            onProgress?.({
                providerId: this.id,
                model,
                status: 'success',
                percent: 100,
                done: true,
            });
            return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed)
                    continue;
                try {
                    const item = JSON.parse(trimmed);
                    if (item.error) {
                        throw new Error(item.error);
                    }
                    const percent = item.total && item.total > 0 && item.completed !== undefined
                        ? Math.min(100, Math.round((item.completed / item.total) * 100))
                        : item.status === 'success'
                            ? 100
                            : undefined;
                    onProgress?.({
                        providerId: this.id,
                        model,
                        status: item.status || 'pulling',
                        completed: item.completed,
                        total: item.total,
                        percent,
                        done: item.status === 'success',
                    });
                }
                catch (err) {
                    if (err instanceof Error && !err.message.includes('JSON')) {
                        throw err;
                    }
                }
            }
        }
        onProgress?.({
            providerId: this.id,
            model,
            status: 'success',
            percent: 100,
            done: true,
        });
    }
    async health(signal) {
        const start = Date.now();
        try {
            const models = await this.listModels(signal);
            return {
                ok: true,
                providerId: this.id,
                latencyMs: Date.now() - start,
                modelsCount: models.length,
                checkedAt: new Date().toISOString(),
            };
        }
        catch (err) {
            return {
                ok: false,
                providerId: this.id,
                latencyMs: Date.now() - start,
                error: err instanceof Error ? err.message : String(err),
                checkedAt: new Date().toISOString(),
            };
        }
    }
}
exports.OllamaProvider = OllamaProvider;
