"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProviderClassifiedError = void 0;
exports.classifyProviderError = classifyProviderError;
exports.withTransientRetry = withTransientRetry;
class ProviderClassifiedError extends Error {
    kind;
    fixSuggestion;
    transient;
    statusCode;
    providerId;
    model;
    constructor(info, cause) {
        super(info.message);
        this.name = 'ProviderClassifiedError';
        this.kind = info.kind;
        this.fixSuggestion = info.fixSuggestion;
        this.transient = info.transient;
        this.statusCode = info.statusCode;
        this.providerId = info.providerId;
        this.model = info.model;
        if (cause !== undefined) {
            this.cause = cause;
        }
    }
    toInfo() {
        return {
            kind: this.kind,
            message: this.message,
            fixSuggestion: this.fixSuggestion,
            transient: this.transient,
            statusCode: this.statusCode,
            providerId: this.providerId,
            model: this.model,
        };
    }
}
exports.ProviderClassifiedError = ProviderClassifiedError;
function classifyProviderError(params) {
    const { err, statusCode, providerId, model, providerType } = params;
    if (err instanceof ProviderClassifiedError) {
        return err.toInfo();
    }
    const rawMsg = (err instanceof Error ? err.message : err ? String(err) : '') +
        (params.responseText ? ` ${params.responseText}` : '');
    const lower = rawMsg.toLowerCase();
    // AbortError triggered externally should stay distinguishable unless timeout
    if (err instanceof Error && err.name === 'TimeoutError') {
        return {
            kind: 'timeout',
            message: 'Model request timed out.',
            fixSuggestion: 'Increase Request Timeout or lower Context Length in Models settings.',
            transient: true,
            statusCode,
            providerId,
            model,
        };
    }
    if (lower.includes('timed out') || lower.includes('etimedout')) {
        return {
            kind: 'timeout',
            message: 'Model request timed out.',
            fixSuggestion: 'Increase Request Timeout or lower Context Length in Models settings.',
            transient: true,
            statusCode,
            providerId,
            model,
        };
    }
    if (lower.includes('econnrefused') ||
        lower.includes('enotfound') ||
        lower.includes('ehostunreach') ||
        lower.includes('econnreset') ||
        lower.includes('fetch failed') ||
        lower.includes('failed to fetch') ||
        statusCode === 502 ||
        statusCode === 503 ||
        statusCode === 504) {
        return {
            kind: 'server-not-running',
            message: providerType === 'ollama'
                ? 'Ollama server is not reachable.'
                : providerType === 'openai-compatible'
                    ? 'Local/OpenAI-compatible server is not reachable.'
                    : 'Model endpoint is not reachable.',
            fixSuggestion: 'Start the model server (e.g. Ollama or LM Studio) and check the Base URL.',
            transient: true,
            statusCode,
            providerId,
            model,
        };
    }
    if (lower.includes('context length') ||
        lower.includes('context_length') ||
        lower.includes('maximum context') ||
        lower.includes('max_context') ||
        lower.includes('too many tokens') ||
        lower.includes('exceeds the available context') ||
        lower.includes('prompt is too long') ||
        lower.includes('n_ctx') ||
        statusCode === 413) {
        return {
            kind: 'context-overflow',
            message: 'Prompt exceeded the model context window.',
            fixSuggestion: 'Reduce role Context Length or load the model with a larger context window.',
            transient: false,
            statusCode,
            providerId,
            model,
        };
    }
    if (lower.includes('not loaded') ||
        lower.includes('no models loaded') ||
        lower.includes('model is unloaded') ||
        lower.includes('no model loaded')) {
        return {
            kind: 'model-not-loaded',
            message: providerType === 'openai-compatible'
                ? 'Model not loaded - load it in LM Studio'
                : model
                    ? `Model "${model}" is not loaded in memory.`
                    : 'No model is currently loaded in memory.',
            fixSuggestion: 'Load the model in LM Studio (or pick a loaded model in Models settings).',
            transient: false,
            statusCode,
            providerId,
            model,
        };
    }
    if (lower.includes('response_format') ||
        lower.includes('json_schema') ||
        lower.includes('structured output') ||
        lower.includes('grammar') && lower.includes('unsupported')) {
        return {
            kind: 'unsupported-structured-output',
            message: 'Server does not support strict json_schema structured output.',
            fixSuggestion: 'Prompt-only JSON fallback will be used, or switch structured output mode in role settings.',
            transient: false,
            statusCode,
            providerId,
            model,
        };
    }
    if (statusCode === 404 ||
        (lower.includes('model') && lower.includes('not found')) ||
        lower.includes('pull model') ||
        lower.includes('choose a model')) {
        return {
            kind: 'model-not-found',
            message: model
                ? `Model "${model}" was not found on the server.`
                : 'Choose a model in Models settings.',
            fixSuggestion: providerType === 'ollama' && model
                ? `Download "${model}" using the Download model button or choose an installed model.`
                : 'Choose an available model in Models settings.',
            transient: false,
            statusCode,
            providerId,
            model,
        };
    }
    if (lower.includes('invalid json') || lower.includes('schema')) {
        return {
            kind: 'invalid-output',
            message: 'Model returned malformed or off-schema output.',
            fixSuggestion: 'Try a stronger instruction-tuned model or enable strict structured output.',
            transient: false,
            statusCode,
            providerId,
            model,
        };
    }
    return {
        kind: 'server-not-running',
        message: rawMsg.trim() || 'Model request failed.',
        fixSuggestion: 'Check your model server logs and connection settings.',
        transient: statusCode ? statusCode >= 500 : true,
        statusCode,
        providerId,
        model,
    };
}
async function withTransientRetry(fn, opts) {
    const maxRetries = opts?.maxRetries ?? 2;
    const baseDelayMs = opts?.baseDelayMs ?? 200;
    let lastErr;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (opts?.signal?.aborted) {
            throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
        }
        try {
            return await fn();
        }
        catch (err) {
            lastErr = err;
            if (opts?.signal?.aborted ||
                (err instanceof Error &&
                    (err.name === 'AbortError' || err.name === 'LocalOnlyBlockedError'))) {
                throw err;
            }
            const info = err instanceof ProviderClassifiedError
                ? err.toInfo()
                : classifyProviderError({ err });
            // Timeouts are retried by JobQueue with exponential backoff and a smaller context pack.
            if (!info.transient || info.kind === 'timeout' || attempt >= maxRetries) {
                throw err;
            }
            const delay = baseDelayMs * Math.pow(2, attempt);
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    opts?.signal?.removeEventListener('abort', onAbort);
                    resolve();
                }, delay);
                const onAbort = () => {
                    clearTimeout(timer);
                    reject(opts?.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
                };
                opts?.signal?.addEventListener('abort', onAbort, { once: true });
            });
        }
    }
    throw lastErr;
}
