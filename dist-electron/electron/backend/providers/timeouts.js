"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS = exports.DEFAULT_MAX_TIMEOUT_MS = exports.DEFAULT_MIN_TIMEOUT_MS = exports.DEFAULT_COLD_START_TIMEOUT_MS = void 0;
exports.isLikelyThinkingModelName = isLikelyThinkingModelName;
exports.computeAdaptiveTimeoutMs = computeAdaptiveTimeoutMs;
exports.resolveRoleTimeoutMs = resolveRoleTimeoutMs;
exports.classifySpeedVerdict = classifySpeedVerdict;
exports.formatReadableErrorReason = formatReadableErrorReason;
exports.DEFAULT_COLD_START_TIMEOUT_MS = 180_000;
exports.DEFAULT_MIN_TIMEOUT_MS = 15_000;
exports.DEFAULT_MAX_TIMEOUT_MS = 180_000;
exports.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS = 800;
function isLikelyThinkingModelName(model) {
    const m = (model || '').trim().toLowerCase();
    if (!m)
        return false;
    return /(?:^|[/:-])(qwen3|deepseek[-_]?r1|deepseek[-_]?reasoner|qwq|o1|o3|o4[-_]?mini)(?:$|[/:-])|thinking|reasoner|[-_]r1(?:$|[-:_])/.test(m);
}
function computeAdaptiveTimeoutMs(params) {
    const coldStartMs = Math.max(5_000, params.coldStartTimeoutMs ?? exports.DEFAULT_COLD_START_TIMEOUT_MS);
    if (params.isColdStart) {
        return coldStartMs;
    }
    const minMs = Math.max(2_000, params.minTimeoutMs ?? exports.DEFAULT_MIN_TIMEOUT_MS);
    const maxMs = Math.max(minMs, params.maxTimeoutMs ?? exports.DEFAULT_MAX_TIMEOUT_MS);
    const tokPerSec = params.measuredTokensPerSec;
    if (!tokPerSec || !Number.isFinite(tokPerSec) || tokPerSec <= 0) {
        const base = params.fallbackTimeoutMs ?? Math.min(coldStartMs, 90_000);
        return Math.max(minMs, Math.min(maxMs, base));
    }
    const promptTokens = Math.max(0, params.estimatedPromptTokens ?? 500);
    const outputTokens = Math.max(1, params.estimatedOutputTokens ?? exports.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS);
    // Prompt eval is typically much faster than token generation (~4x, min 20 tok/s)
    const promptEvalSec = promptTokens / Math.max(tokPerSec * 4, 20);
    const genSec = outputTokens / tokPerSec;
    const expectedMs = (promptEvalSec + genSec) * 1000;
    const targetMs = Math.round(expectedMs * 3);
    return Math.max(minMs, Math.min(maxMs, targetMs));
}
function resolveRoleTimeoutMs(params) {
    return computeAdaptiveTimeoutMs({
        isColdStart: params.isColdStart,
        estimatedPromptTokens: params.estimatedPromptTokens,
        estimatedOutputTokens: params.estimatedOutputTokens ??
            params.roleConfig?.maxOutputTokens ??
            exports.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
        measuredTokensPerSec: params.measuredTokensPerSec,
        coldStartTimeoutMs: params.roleConfig?.coldStartTimeoutMs,
        minTimeoutMs: params.roleConfig?.minTimeoutMs,
        maxTimeoutMs: params.roleConfig?.maxTimeoutMs,
        fallbackTimeoutMs: params.roleConfig?.requestTimeoutMs,
    });
}
function classifySpeedVerdict(params) {
    const tps = params.tokensPerSec ?? 0;
    const ms = params.latencyMs;
    if (tps >= 12 && ms <= 10_000) {
        return {
            verdict: 'fast',
            label: 'Fast enough for live analysis',
            recommendedMode: 'live',
        };
    }
    if (tps >= 4 && ms <= 25_000) {
        return {
            verdict: 'background',
            label: 'Works, but use background mode',
            recommendedMode: 'live',
        };
    }
    return {
        verdict: 'too-slow',
        label: 'Too slow - try a smaller model',
        recommendedMode: 'on-chapter-save',
    };
}
function formatReadableErrorReason(kind, rawMessage) {
    switch (kind) {
        case 'timeout':
            return 'Timed out';
        case 'model-not-found':
            return 'Model not found';
        case 'server-not-running':
            return 'Server not running';
        case 'invalid-output':
        case 'unsupported-structured-output':
            return 'Output invalid';
        case 'context-overflow':
            return 'Context too large';
        case 'model-not-loaded':
            return 'Model not loaded';
        default: {
            const lower = (rawMessage || '').toLowerCase();
            if (lower.includes('timed out') || lower.includes('timeout'))
                return 'Timed out';
            if (lower.includes('not loaded'))
                return 'Model not loaded';
            if (lower.includes('not found') || lower.includes('choose a model')) {
                return 'Model not found';
            }
            if (lower.includes('econnrefused') ||
                lower.includes('not reachable') ||
                lower.includes('not running') ||
                lower.includes('fetch failed')) {
                return 'Server not running';
            }
            if (lower.includes('context') || lower.includes('too many tokens')) {
                return 'Context too large';
            }
            if (lower.includes('json') || lower.includes('schema') || lower.includes('invalid output')) {
                return 'Output invalid';
            }
            return rawMessage?.trim() || 'Analysis failed';
        }
    }
}
