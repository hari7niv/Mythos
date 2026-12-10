"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OpenAICompatibleProvider = void 0;
const concurrency_1 = require("./concurrency");
const errors_1 = require("./errors");
const jsonRepair_1 = require("./jsonRepair");
const timeouts_1 = require("./timeouts");
const types_1 = require("./types");
class OpenAICompatibleProvider {
    id;
    name;
    type = 'openai-compatible';
    baseUrl;
    apiKey;
    localOnly;
    trustedLanHosts;
    promptOnlyModels;
    onStructuredOutputFallback;
    onReasoningDetected;
    onTokensPerSec;
    constructor(params) {
        this.id = params.id;
        this.name = params.name;
        this.baseUrl = (0, types_1.normalizeBaseUrl)(params.baseUrl || 'http://127.0.0.1:1234/v1');
        this.apiKey = params.apiKey || null;
        this.localOnly = params.localOnly;
        this.trustedLanHosts = params.trustedLanHosts || [];
        this.promptOnlyModels = new Set(params.promptOnlyModels || []);
        this.onStructuredOutputFallback = params.onStructuredOutputFallback;
        this.onReasoningDetected = params.onReasoningDetected;
        this.onTokensPerSec = params.onTokensPerSec;
    }
    get isLocal() {
        return ((0, types_1.isLocalhostUrl)(this.baseUrl) ||
            (0, types_1.isTrustedLanHostUrl)(this.baseUrl, this.trustedLanHosts));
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
    getServerRoot() {
        return this.baseUrl.replace(/\/v1\/?$/i, '');
    }
    async fetchLmStudioV0Models(signal) {
        const map = new Map();
        try {
            const root = this.getServerRoot();
            const res = await (0, types_1.fetchWithTimeout)(`${root}/api/v0/models`, { method: 'GET', headers: this.headers() }, 4000, signal);
            if (!res.ok)
                return map;
            const body = (await res.json());
            for (const m of body.data || []) {
                if (m?.id)
                    map.set(m.id, m);
            }
        }
        catch {
            // Degrade gracefully when server is not LM Studio (e.g. llama.cpp / OpenAI)
        }
        return map;
    }
    async listModels(signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        let res;
        try {
            res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/models`, { method: 'GET', headers: this.headers() }, 8000, signal);
        }
        catch (err) {
            throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                err,
                providerId: this.id,
                providerType: 'openai-compatible',
            }), err);
        }
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                statusCode: res.status,
                responseText: errText,
                providerId: this.id,
                providerType: 'openai-compatible',
            }));
        }
        const data = (await res.json());
        const nativeMap = await this.fetchLmStudioV0Models(signal);
        const rawList = Array.isArray(data.data)
            ? data.data.map((m) => ({ id: m.id, name: m.id }))
            : (data.models || []).map((m) => ({
                id: m.id || m.name || '',
                name: m.name || m.id || '',
            }));
        // Include any native-only models (e.g. downloaded but not loaded yet)
        const seen = new Set();
        const combined = [];
        const buildInfo = (id, name) => {
            const native = nativeMap.get(id);
            const heuristicEmbed = /embed|bge-|e5-|gte-/i.test(id);
            const type = native?.type ?? (heuristicEmbed ? 'embeddings' : 'llm');
            return {
                id,
                name,
                type,
                state: native?.state ?? 'unknown',
                maxContextLength: native?.max_context_length,
                loadedContextLength: native?.loaded_context_length,
            };
        };
        for (const item of rawList) {
            if (!item.id || seen.has(item.id))
                continue;
            seen.add(item.id);
            combined.push(buildInfo(item.id, item.name));
        }
        for (const [id, native] of nativeMap.entries()) {
            if (!seen.has(id)) {
                seen.add(id);
                combined.push(buildInfo(native.id, native.id));
            }
        }
        return combined;
    }
    async generateJSON(schema, messages, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const model = opts?.model?.trim();
        if (!model) {
            throw new errors_1.ProviderClassifiedError({
                kind: 'model-not-found',
                message: 'Choose a model',
                fixSuggestion: 'Select a model for this role in Models settings.',
                transient: false,
                providerId: this.id,
            });
        }
        return (0, concurrency_1.withProviderConcurrencyLock)(this.id, this.isLocal, () => (0, jsonRepair_1.generateValidatedJSON)(schema, messages, async (msgs, jsonSchema, callOpts) => {
            return (0, errors_1.withTransientRetry)(async () => {
                const mode = callOpts?.structuredOutputMode ?? 'auto';
                const rememberedPromptOnly = this.promptOnlyModels.has(model);
                const tryStrict = mode === 'strict-schema' ||
                    (mode === 'auto' && !rememberedPromptOnly);
                const sendCompletion = async (withSchema) => {
                    const callStart = Date.now();
                    const payload = {
                        model,
                        messages: withSchema
                            ? msgs
                            : [
                                ...msgs,
                                {
                                    role: 'system',
                                    content: `Return ONLY valid JSON matching this JSON schema:\n${JSON.stringify(jsonSchema)}`,
                                },
                            ],
                        temperature: callOpts?.temperature ?? 0.1,
                        max_tokens: callOpts?.maxTokens ?? timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
                    };
                    if (withSchema) {
                        payload.response_format = {
                            type: 'json_schema',
                            json_schema: {
                                name: 'structured_output',
                                strict: true,
                                schema: jsonSchema,
                            },
                        };
                    }
                    let res;
                    try {
                        res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/chat/completions`, {
                            method: 'POST',
                            headers: this.headers(),
                            body: JSON.stringify(payload),
                        }, callOpts?.timeoutMs ?? 45000, callOpts?.signal);
                    }
                    catch (err) {
                        throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                            err,
                            providerId: this.id,
                            model,
                            providerType: 'openai-compatible',
                        }), err);
                    }
                    if (!res.ok) {
                        const errText = await res.text().catch(() => '');
                        const info = (0, errors_1.classifyProviderError)({
                            statusCode: res.status,
                            responseText: errText,
                            providerId: this.id,
                            model,
                            providerType: 'openai-compatible',
                        });
                        // Fallback ONLY when server rejected json_schema / response_format (not context overflow or unloaded model!)
                        const isSchemaRejection = withSchema &&
                            (info.kind === 'unsupported-structured-output' ||
                                ((res.status === 400 || res.status === 422) &&
                                    info.kind !== 'context-overflow' &&
                                    info.kind !== 'model-not-loaded' &&
                                    info.kind !== 'model-not-found'));
                        if (isSchemaRejection) {
                            if (mode === 'strict-schema') {
                                throw new errors_1.ProviderClassifiedError({
                                    ...info,
                                    kind: 'unsupported-structured-output',
                                });
                            }
                            this.promptOnlyModels.add(model);
                            this.onStructuredOutputFallback?.(this.id, model);
                            return null;
                        }
                        throw new errors_1.ProviderClassifiedError(info);
                    }
                    const data = (await res.json());
                    const msg = data.choices?.[0]?.message;
                    const rawContent = msg?.content ?? '';
                    if (Boolean(msg?.reasoning?.trim()) ||
                        Boolean(msg?.reasoning_content?.trim()) ||
                        /<(?:think|thought)>/i.test(rawContent) ||
                        (0, timeouts_1.isLikelyThinkingModelName)(model)) {
                        if (Boolean(msg?.reasoning?.trim()) ||
                            Boolean(msg?.reasoning_content?.trim()) ||
                            /<(?:think|thought)>/i.test(rawContent)) {
                            this.onReasoningDetected?.(this.id, model);
                        }
                    }
                    const elapsedMs = Math.max(1, Date.now() - callStart);
                    const approxTok = typeof data.usage?.completion_tokens === 'number' &&
                        data.usage.completion_tokens > 0
                        ? data.usage.completion_tokens
                        : Math.max(8, Math.round(rawContent.length / 4));
                    const tokPerSec = Number((approxTok / Math.max(elapsedMs / 1000, 0.05)).toFixed(1));
                    if (Number.isFinite(tokPerSec) && tokPerSec > 0) {
                        this.onTokensPerSec?.(this.id, model, tokPerSec);
                    }
                    return (0, jsonRepair_1.stripThinkingBlocks)(rawContent);
                };
                if (tryStrict) {
                    const strictOut = await sendCompletion(true);
                    if (strictOut !== null)
                        return strictOut;
                }
                const promptOut = await sendCompletion(false);
                return promptOut ?? '';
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
                fixSuggestion: 'Select a model for this role in Models settings.',
                transient: false,
                providerId: this.id,
            });
        }
        const streaming = Boolean(onToken);
        return (0, concurrency_1.withProviderConcurrencyLock)(this.id, this.isLocal, async () => {
            const res = await (0, errors_1.withTransientRetry)(async () => {
                let r;
                try {
                    r = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/chat/completions`, {
                        method: 'POST',
                        headers: this.headers(),
                        body: JSON.stringify({
                            model,
                            messages,
                            temperature: opts?.temperature ?? 0.2,
                            max_tokens: opts?.maxTokens ?? 1500,
                            stream: streaming,
                        }),
                    }, opts?.timeoutMs ?? 60000, opts?.signal);
                }
                catch (err) {
                    throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                        err,
                        providerId: this.id,
                        model,
                        providerType: 'openai-compatible',
                    }), err);
                }
                if (!r.ok) {
                    const errText = await r.text().catch(() => '');
                    throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                        statusCode: r.status,
                        responseText: errText,
                        providerId: this.id,
                        model,
                        providerType: 'openai-compatible',
                    }));
                }
                return r;
            }, { signal: opts?.signal });
            if (!streaming || !res.body) {
                const data = (await res.json());
                return (0, jsonRepair_1.stripThinkingBlocks)(data.choices?.[0]?.message?.content || '');
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            const thinkFilter = (0, jsonRepair_1.createStreamThinkFilter)();
            let fullText = '';
            let buffer = '';
            try {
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
                        let parsed = null;
                        try {
                            parsed = JSON.parse(payload);
                        }
                        catch {
                            continue;
                        }
                        const rawToken = parsed?.choices?.[0]?.delta?.content || '';
                        if (rawToken) {
                            const visible = thinkFilter.push(rawToken);
                            if (visible) {
                                fullText += visible;
                                onToken?.(visible);
                            }
                        }
                    }
                }
            }
            catch (err) {
                if (err instanceof Error && err.name === 'AbortError') {
                    throw err;
                }
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    err,
                    providerId: this.id,
                    model,
                    providerType: 'openai-compatible',
                }), err);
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
                res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/embeddings`, {
                    method: 'POST',
                    headers: this.headers(),
                    body: JSON.stringify({
                        model,
                        input: texts,
                    }),
                }, opts?.timeoutMs ?? 30000, opts?.signal);
            }
            catch (err) {
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    err,
                    providerId: this.id,
                    model,
                    providerType: 'openai-compatible',
                }), err);
            }
            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    statusCode: res.status,
                    responseText: errText,
                    providerId: this.id,
                    model,
                    providerType: 'openai-compatible',
                }));
            }
            const data = (await res.json());
            return (data.data || [])
                .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
                .map((d) => d.embedding);
        });
    }
    async checkModelLoadedState(model, signal) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const nativeMap = await this.fetchLmStudioV0Models(signal);
        const clean = model.trim();
        const entry = nativeMap.get(clean);
        if (!entry?.state)
            return 'unknown';
        return entry.state;
    }
    async warmupModel(model, opts) {
        (0, types_1.assertEndpointAllowed)(this.baseUrl, this.localOnly, this.trustedLanHosts);
        const cleanModel = model.trim();
        if (!cleanModel) {
            throw new errors_1.ProviderClassifiedError({
                kind: 'model-not-found',
                message: 'Choose a model',
                fixSuggestion: 'Select a model for this role in Models settings.',
                transient: false,
                providerId: this.id,
            });
        }
        const started = Date.now();
        const loadedState = await this.checkModelLoadedState(cleanModel, opts?.signal);
        if (loadedState === 'not-loaded') {
            throw new errors_1.ProviderClassifiedError({
                kind: 'model-not-loaded',
                message: 'Model not loaded - load it in LM Studio',
                fixSuggestion: 'Load the model in LM Studio and click Retry.',
                transient: false,
                providerId: this.id,
                model: cleanModel,
            });
        }
        const timeoutMs = opts?.timeoutMs ?? timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS;
        return (0, concurrency_1.withProviderConcurrencyLock)(this.id, this.isLocal, async () => {
            let res;
            try {
                res = await (0, types_1.fetchWithTimeout)(`${this.baseUrl}/chat/completions`, {
                    method: 'POST',
                    headers: this.headers(),
                    body: JSON.stringify({
                        model: cleanModel,
                        messages: [{ role: 'user', content: 'Respond with OK.' }],
                        temperature: 0,
                        max_tokens: 8,
                    }),
                }, timeoutMs, opts?.signal);
            }
            catch (err) {
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    err,
                    providerId: this.id,
                    model: cleanModel,
                    providerType: 'openai-compatible',
                }), err);
            }
            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                throw new errors_1.ProviderClassifiedError((0, errors_1.classifyProviderError)({
                    statusCode: res.status,
                    responseText: errText,
                    providerId: this.id,
                    model: cleanModel,
                    providerType: 'openai-compatible',
                }));
            }
            const data = (await res.json().catch(() => ({})));
            const msg = data.choices?.[0]?.message;
            if (Boolean(msg?.reasoning?.trim()) ||
                Boolean(msg?.reasoning_content?.trim()) ||
                /<(?:think|thought)>/i.test(msg?.content || '')) {
                this.onReasoningDetected?.(this.id, cleanModel);
            }
            const latencyMs = Math.max(1, Date.now() - started);
            let tokensPerSec;
            if (typeof data.usage?.completion_tokens === 'number' && data.usage.completion_tokens > 0) {
                tokensPerSec = Number((data.usage.completion_tokens / Math.max(latencyMs / 1000, 0.05)).toFixed(1));
                this.onTokensPerSec?.(this.id, cleanModel, tokensPerSec);
            }
            return { ok: true, latencyMs, tokensPerSec };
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
                providerType: 'openai-compatible',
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
exports.OpenAICompatibleProvider = OpenAICompatibleProvider;
