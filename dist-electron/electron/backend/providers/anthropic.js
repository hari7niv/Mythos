"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AnthropicProvider = void 0;
const jsonRepair_1 = require("./jsonRepair");
const types_1 = require("./types");
const FALLBACK_ANTHROPIC_MODELS = [
    { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4' },
    { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku' },
];
class AnthropicProvider {
    id;
    name;
    type = 'anthropic';
    baseUrl;
    apiKey;
    localOnly;
    trustedLanHosts;
    constructor(params) {
        this.id = params.id;
        this.name = params.name;
        this.baseUrl = (0, types_1.normalizeBaseUrl)(params.baseUrl || 'https://api.anthropic.com');
        this.apiKey = params.apiKey || null;
        this.localOnly = params.localOnly;
        this.trustedLanHosts = params.trustedLanHosts || [];
    }
    headers() {
        const h = {
            'Content-Type': 'application/json',
            'anthropic-version': '2023-06-01',
        };
        if (this.apiKey) {
            h['x-api-key'] = this.apiKey;
        }
        return h;
    }
    splitMessages(messages) {
        const systemParts = messages
            .filter((m) => m.role === 'system')
            .map((m) => m.content);
        const nonSystem = messages
            .filter((m) => m.role !== 'system')
            .map((m) => ({
            role: m.role,
            content: m.content,
        }));
        return {
            system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
            messages: nonSystem.length > 0 ? nonSystem : [{ role: 'user', content: 'Respond.' }],
        };
    }
    async listModels(signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/v1/models`, { method: 'GET', headers: this.headers() }, 8000, signal);
        if (res.status === 404) {
            return FALLBACK_ANTHROPIC_MODELS;
        }
        if (!res.ok) {
            throw new Error(`Anthropic returned ${res.status} on /v1/models`);
        }
        const data = (await res.json());
        if (!data.data || data.data.length === 0) {
            return FALLBACK_ANTHROPIC_MODELS;
        }
        return data.data.map((m) => ({
            id: m.id,
            name: m.display_name || m.id,
        }));
    }
    async generateJSON(schema, messages, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        return (0, jsonRepair_1.generateValidatedJSON)(schema, messages, async (msgs, jsonSchema, callOpts) => {
            const split = this.splitMessages(msgs);
            const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/v1/messages`, {
                method: 'POST',
                headers: this.headers(),
                body: JSON.stringify({
                    model: callOpts?.model || 'claude-3-5-haiku-20241022',
                    max_tokens: callOpts?.maxTokens ?? 1500,
                    temperature: callOpts?.temperature ?? 0.1,
                    ...(split.system ? { system: split.system } : {}),
                    messages: split.messages,
                    tools: [
                        {
                            name: 'submit_output',
                            description: 'Submit structured JSON output matching the schema.',
                            input_schema: jsonSchema,
                        },
                    ],
                    tool_choice: { type: 'tool', name: 'submit_output' },
                }),
            }, callOpts?.timeoutMs ?? 45000, callOpts?.signal);
            if (!res.ok) {
                throw new Error(`Anthropic /v1/messages failed with ${res.status}`);
            }
            const data = (await res.json());
            const toolBlock = (data.content || []).find((c) => c.type === 'tool_use' && c.name === 'submit_output');
            if (toolBlock && toolBlock.input !== undefined) {
                return toolBlock.input;
            }
            const textBlock = (data.content || []).find((c) => c.type === 'text');
            return textBlock?.text ?? '';
        }, opts);
    }
    async chat(messages, opts, onToken) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const streaming = Boolean(onToken);
        const split = this.splitMessages(messages);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/v1/messages`, {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify({
                model: opts?.model || 'claude-3-5-haiku-20241022',
                max_tokens: opts?.maxTokens ?? 1500,
                temperature: opts?.temperature ?? 0.2,
                ...(split.system ? { system: split.system } : {}),
                messages: split.messages,
                stream: streaming,
            }),
        }, opts?.timeoutMs ?? 60000, opts?.signal);
        if (!res.ok) {
            throw new Error(`Anthropic /v1/messages failed with ${res.status}`);
        }
        if (!streaming || !res.body) {
            const data = (await res.json());
            return (data.content || [])
                .filter((c) => c.type === 'text')
                .map((c) => c.text || '')
                .join('');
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
                try {
                    const event = JSON.parse(payload);
                    if (event.type === 'content_block_delta' &&
                        event.delta?.type === 'text_delta' &&
                        event.delta.text) {
                        fullText += event.delta.text;
                        onToken?.(event.delta.text);
                    }
                }
                catch {
                    // Ignore partial SSE event
                }
            }
        }
        return fullText;
    }
    async embed(_texts, _opts) {
        throw new Error('Anthropic does not provide an embeddings API.');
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
exports.AnthropicProvider = AnthropicProvider;
