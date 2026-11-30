"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OpenAICompatibleProvider = void 0;
const jsonRepair_1 = require("./jsonRepair");
const types_1 = require("./types");
class OpenAICompatibleProvider {
    id;
    name;
    type = 'openai-compatible';
    baseUrl;
    apiKey;
    localOnly;
    constructor(params) {
        this.id = params.id;
        this.name = params.name;
        this.baseUrl = (0, types_1.normalizeBaseUrl)(params.baseUrl || 'http://127.0.0.1:1234/v1');
        this.apiKey = params.apiKey || null;
        this.localOnly = params.localOnly;
    }
    headers() {
        const h = {
            'Content-Type': 'application/json',
        };
        if (this.apiKey) {
            h['Authorization'] = `Bearer ${this.apiKey}`;
        }
        return h;
    }
    async listModels(signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/models`, { method: 'GET', headers: this.headers() }, 8000, signal);
        if (!res.ok) {
            throw new Error(`Endpoint returned ${res.status} on /models`);
        }
        const data = (await res.json());
        if (Array.isArray(data.data)) {
            return data.data.map((m) => ({ id: m.id, name: m.id }));
        }
        return (data.models || []).map((m) => ({
            id: m.id || m.name || 'default',
            name: m.name || m.id || 'default',
        }));
    }
    async generateJSON(schema, messages, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        return (0, jsonRepair_1.generateValidatedJSON)(schema, messages, async (msgs, jsonSchema, callOpts) => {
            const body = {
                model: callOpts?.model || 'local-model',
                messages: msgs,
                temperature: callOpts?.temperature ?? 0.1,
                max_tokens: callOpts?.maxTokens ?? 1500,
                response_format: {
                    type: 'json_schema',
                    json_schema: {
                        name: 'structured_output',
                        strict: true,
                        schema: jsonSchema,
                    },
                },
            };
            let res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/chat/completions`, {
                method: 'POST',
                headers: this.headers(),
                body: JSON.stringify(body),
            }, callOpts?.timeoutMs ?? 45000, callOpts?.signal);
            // Fallback if server doesn't support response_format json_schema
            if (res.status === 400 || res.status === 422) {
                res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/chat/completions`, {
                    method: 'POST',
                    headers: this.headers(),
                    body: JSON.stringify({
                        model: callOpts?.model || 'local-model',
                        messages: msgs,
                        temperature: callOpts?.temperature ?? 0.1,
                        max_tokens: callOpts?.maxTokens ?? 1500,
                    }),
                }, callOpts?.timeoutMs ?? 45000, callOpts?.signal);
            }
            if (!res.ok) {
                throw new Error(`/chat/completions failed with ${res.status}`);
            }
            const data = (await res.json());
            return data.choices?.[0]?.message?.content ?? '';
        }, opts);
    }
    async chat(messages, opts, onToken) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        const streaming = Boolean(onToken);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify({
                model: opts?.model || 'local-model',
                messages,
                temperature: opts?.temperature ?? 0.2,
                max_tokens: opts?.maxTokens ?? 1500,
                stream: streaming,
            }),
        }, opts?.timeoutMs ?? 60000, opts?.signal);
        if (!res.ok) {
            throw new Error(`/chat/completions failed with ${res.status}`);
        }
        if (!streaming || !res.body) {
            const data = (await res.json());
            return data.choices?.[0]?.message?.content || '';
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
                if (!trimmed.startsWith('data:'))
                    continue;
                const payload = trimmed.slice(5).trim();
                if (payload === '[DONE]')
                    continue;
                try {
                    const parsed = JSON.parse(payload);
                    const token = parsed.choices?.[0]?.delta?.content || '';
                    if (token) {
                        fullText += token;
                        onToken?.(token);
                    }
                }
                catch {
                    // Ignore partial SSE chunk
                }
            }
        }
        return fullText;
    }
    async embed(texts, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly);
        if (texts.length === 0)
            return [];
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/embeddings`, {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify({
                model: opts?.model || 'text-embedding-3-small',
                input: texts,
            }),
        }, opts?.timeoutMs ?? 30000, opts?.signal);
        if (!res.ok) {
            throw new Error(`/embeddings failed with ${res.status}`);
        }
        const data = (await res.json());
        return (data.data || [])
            .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
            .map((d) => d.embedding);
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
exports.OpenAICompatibleProvider = OpenAICompatibleProvider;
