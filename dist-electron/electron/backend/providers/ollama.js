"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OllamaProvider = void 0;
const concurrency_1 = require("./concurrency");
const errors_1 = require("./errors");
const jsonRepair_1 = require("./jsonRepair");
const types_1 = require("./types");
function extractContextLengthFromModelInfo(info) {
    if (!info || typeof info !== 'object')
        return undefined;
    for (const [k, v] of Object.entries(info)) {
        if (k.endsWith('.context_length') && typeof v === 'number' && v > 0) {
            return v;
        }
    }
    return undefined;
}
class OllamaProvider {
    id;
    name;
    type = 'ollama';
    baseUrl;
    localOnly;
    trustedLanHosts;
    supportsThinkFlag = true;
    constructor(params) {
        this.id = params.id;
        this.name = params.name;
        this.baseUrl = (0, types_1.normalizeBaseUrl)(params.baseUrl || 'http://127.0.0.1:11434');
        this.localOnly = params.localOnly;
        this.trustedLanHosts = params.trustedLanHosts || [];
    }
    get isLocal() {
        return ((0, types_1.isLocalhostUrl)(this.baseUrl) ||
            (0, types_1.isTrustedLanHostUrl)(this.baseUrl, this.trustedLanHosts));
    }
    async showModelMeta(modelName, signal) {
        try {
            const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/show`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: modelName }),
            }, 3000, signal);
            if (!res.ok)
                return {};
            const data = (await res.json());
            return {
                maxContextLength: extractContextLengthFromModelInfo(data.model_info),
                capabilities: Array.isArray(data.capabilities)
                    ? data.capabilities
                    : undefined,
            };
        }
        catch {
            return {};
        }
    }
    async listModels(signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        let res;
        try {
            res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/tags`, { method: 'GET' }, 8000, signal);
        }
        catch (err) {
            throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                err,
                providerId: this.id,
                providerType: 'ollama',
            }), err);
        }
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                statusCode: res.status,
                responseText: text,
                providerId: this.id,
                providerType: 'ollama',
            }));
        }
        const data = (await res.json());
        const rawModels = data.models || [];
        const enriched = await Promise.all(rawModels.map(async (m) => {
            const meta = await this.showModelMeta(m.name, signal);
            const lower = m.name.toLowerCase();
            const isEmbed = meta.capabilities?.includes('embedding') ||
                (!meta.capabilities?.includes('completion') &&
                    lower.includes('embed'));
            const isVision = meta.capabilities?.includes('vision');
            const type = isEmbed
                ? 'embeddings'
                : isVision
                    ? 'vlm'
                    : 'llm';
            return {
                id: m.name,
                name: m.name,
                type,
                state: 'unknown',
                maxContextLength: meta.maxContextLength,
                capabilities: meta.capabilities,
            };
        }));
        return enriched;
    }
    async generateJSON(schema, messages, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const model = opts?.model?.trim();
        if (!model) {
            throw new errors_1.ProviderClassifiedError({
                kind: 'model-not-found',
                message: 'Choose a model',
                fixSuggestion: 'Select an installed Ollama model in Models settings.',
                transient: false,
                providerId: this.id,
            });
        }
        return (0, concurrency_1.withProviderConcurrencyLock)(this.id, this.isLocal, () => (0, jsonRepair_1.generateValidatedJSON)(schema, messages, async (msgs, jsonSchema, callOpts) => {
            return (0, errors_1.withTransientRetry)(async () => {
                const runChatCall = async (includeThink) => {
                    const payload = {
                        model,
                        messages: msgs,
                        stream: false,
                        keep_alive: callOpts?.keepAlive ?? '30m',
                        options: {
                            num_ctx: callOpts?.contextLength ?? 8192,
                            num_predict: callOpts?.maxTokens ?? 1500,
                            temperature: callOpts?.temperature ?? 0.1,
                        },
                    };
                    if (callOpts?.structuredOutputMode !== 'prompt-only') {
                        payload.format = jsonSchema;
                    }
                    if (includeThink) {
                        payload.think = false;
                    }
                    let res;
                    try {
                        res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/chat`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(payload),
                        }, callOpts?.timeoutMs ?? 45000, callOpts?.signal);
                    }
                    catch (err) {
                        throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                            err,
                            providerId: this.id,
                            model,
                            providerType: 'ollama',
                        }), err);
                    }
                    if (!res.ok) {
                        const errText = await res.text().catch(() => '');
                        if (includeThink &&
                            (res.status === 400 || res.status === 422) &&
                            errText.toLowerCase().includes('think')) {
                            this.supportsThinkFlag = false;
                            return null;
                        }
                        throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                            statusCode: res.status,
                            responseText: errText,
                            providerId: this.id,
                            model,
                            providerType: 'ollama',
                        }));
                    }
                    const data = (await res.json());
                    return (0, jsonRepair_1.stripThinkingBlocks)(data.message?.content ?? data.response ?? '');
                };
                const first = await runChatCall(this.supportsThinkFlag);
                if (first !== null)
                    return first;
                const retryNoThink = await runChatCall(false);
                return retryNoThink ?? '';
            }, { signal: callOpts?.signal });
        }, opts));
    }
    async chat(messages, opts, onToken) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const model = opts?.model?.trim();
        if (!model) {
            throw new errors_1.ProviderClassifiedError({
                kind: 'model-not-found',
                message: 'Choose a model',
                fixSuggestion: 'Select an installed Ollama model in Models settings.',
                transient: false,
                providerId: this.id,
            });
        }
        const streaming = Boolean(onToken);
        return (0, concurrency_1.withProviderConcurrencyLock)(this.id, this.isLocal, async () => {
            const sendChat = async (includeThink) => {
                const payload = {
                    model,
                    messages,
                    stream: streaming,
                    keep_alive: opts?.keepAlive ?? '30m',
                    options: {
                        num_ctx: opts?.contextLength ?? 8192,
                        num_predict: opts?.maxTokens ?? 1500,
                        temperature: opts?.temperature ?? 0.2,
                    },
                };
                if (includeThink) {
                    payload.think = false;
                }
                let res;
                try {
                    res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/chat`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    }, opts?.timeoutMs ?? 60000, opts?.signal);
                }
                catch (err) {
                    throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                        err,
                        providerId: this.id,
                        model,
                        providerType: 'ollama',
                    }), err);
                }
                if (!res.ok) {
                    const errText = await res.text().catch(() => '');
                    if (includeThink &&
                        (res.status === 400 || res.status === 422) &&
                        errText.toLowerCase().includes('think')) {
                        this.supportsThinkFlag = false;
                        return null;
                    }
                    throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                        statusCode: res.status,
                        responseText: errText,
                        providerId: this.id,
                        model,
                        providerType: 'ollama',
                    }));
                }
                return res;
            };
            let res = await (0, errors_1.withTransientRetry)(async () => {
                const attempt = await sendChat(this.supportsThinkFlag);
                if (attempt)
                    return attempt;
                const noThink = await sendChat(false);
                if (!noThink) {
                    throw new Error('Ollama /api/chat failed');
                }
                return noThink;
            }, { signal: opts?.signal });
            if (!streaming || !res.body) {
                const data = (await res.json());
                return (0, jsonRepair_1.stripThinkingBlocks)(data.message?.content || '');
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            const thinkFilter = (0, jsonRepair_1.createStreamThinkFilter)();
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
                    let chunk;
                    try {
                        chunk = JSON.parse(trimmed);
                    }
                    catch {
                        continue;
                    }
                    const rawToken = chunk.message?.content || '';
                    if (rawToken) {
                        const visible = thinkFilter.push(rawToken);
                        if (visible) {
                            fullText += visible;
                            onToken?.(visible);
                        }
                    }
                }
            }
            const tail = thinkFilter.flush();
            if (tail) {
                fullText += tail;
                onToken?.(tail);
            }
            return fullText;
        });
    }
    async embed(texts, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        if (texts.length === 0)
            return [];
        const model = opts?.model?.trim();
        if (!model) {
            throw new errors_1.ProviderClassifiedError({
                kind: 'model-not-found',
                message: 'Choose a model',
                fixSuggestion: 'Select an embedding model in Models settings.',
                transient: false,
                providerId: this.id,
            });
        }
        return (0, concurrency_1.withProviderConcurrencyLock)(this.id, this.isLocal, async () => {
            let res;
            try {
                res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/embed`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model, input: texts }),
                }, opts?.timeoutMs ?? 30000, opts?.signal);
            }
            catch (err) {
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    err,
                    providerId: this.id,
                    model,
                    providerType: 'ollama',
                }), err);
            }
            if (res.ok) {
                const data = (await res.json());
                if (Array.isArray(data.embeddings)) {
                    return data.embeddings;
                }
            }
            if (res.status !== 404) {
                const errText = await res.text().catch(() => '');
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    statusCode: res.status,
                    responseText: errText,
                    providerId: this.id,
                    model,
                    providerType: 'ollama',
                }));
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
                    const errText = await singleRes.text().catch(() => '');
                    throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                        statusCode: singleRes.status,
                        responseText: errText,
                        providerId: this.id,
                        model,
                        providerType: 'ollama',
                    }));
                }
                const singleData = (await singleRes.json());
                vectors.push(singleData.embedding || []);
            }
            return vectors;
        });
    }
    async pullModel(model, onProgress, signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/api/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: model, stream: true }),
        }, 60000, signal);
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(errText.trim() || `Ollama /api/pull failed with ${res.status}`);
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
                let item = null;
                try {
                    item = JSON.parse(trimmed);
                }
                catch {
                    // Only ignore malformed partial NDJSON line; never swallow item.error
                    continue;
                }
                if (!item)
                    continue;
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
        }
        if (buffer.trim()) {
            let item = null;
            try {
                item = JSON.parse(buffer.trim());
            }
            catch {
                item = null;
            }
            if (item?.error) {
                throw new Error(item.error);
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
            const info = (0, errors_1.classifyProviderError)({
                err,
                providerId: this.id,
                providerType: 'ollama',
            });
            return {
                ok: false,
                providerId: this.id,
                latencyMs: Date.now() - start,
                error: info.message,
                errorInfo: info,
                checkedAt: new Date().toISOString(),
            };
        }
    }
}
exports.OllamaProvider = OllamaProvider;
