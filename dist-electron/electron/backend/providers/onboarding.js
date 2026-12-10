"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAMPLE_ONBOARDING_PARAGRAPH = exports.DEFAULT_LMSTUDIO_LOOPBACK_URL = exports.DEFAULT_OLLAMA_LOOPBACK_URL = void 0;
exports.recommendExtractionModel = recommendExtractionModel;
exports.recommendEmbeddingModel = recommendEmbeddingModel;
exports.detectLocalProviders = detectLocalProviders;
exports.testRoleAssignment = testRoleAssignment;
exports.runSampleExtractionTest = runSampleExtractionTest;
const zod_1 = require("zod");
const extractParagraph_1 = require("../pipeline/extractParagraph");
const errors_1 = require("./errors");
const ollama_1 = require("./ollama");
const openaiCompatible_1 = require("./openaiCompatible");
const timeouts_1 = require("./timeouts");
const types_1 = require("./types");
exports.DEFAULT_OLLAMA_LOOPBACK_URL = 'http://127.0.0.1:11434';
exports.DEFAULT_LMSTUDIO_LOOPBACK_URL = 'http://127.0.0.1:1234/v1';
exports.SAMPLE_ONBOARDING_PARAGRAPH = 'Mara stepped into the Ashwood Archive with her brass lantern raised, her green eyes scanning the cracked slate floor. Behind her, Captain Rowan adjusted his iron cloak and reminded her that their truce would end at dawn.';
const RolePingSchema = zod_1.z.object({
    ok: zod_1.z.boolean(),
});
function isLikelyEmbeddingModel(model) {
    if (model.type === 'embeddings')
        return true;
    if (model.type === 'llm' || model.type === 'vlm')
        return false;
    const id = `${model.id} ${model.name}`.toLowerCase();
    return (id.includes('embed') ||
        id.includes('bge-') ||
        id.includes('/bge') ||
        id.includes('e5-') ||
        id.includes('minilm') ||
        id.includes('arctic-embed'));
}
function recommendExtractionModel(models) {
    const candidates = models.filter((m) => !isLikelyEmbeddingModel(m));
    if (candidates.length === 0)
        return null;
    const preferredPatterns = [
        'qwen2.5',
        'qwen3',
        'llama3.1',
        'llama3.2',
        'llama-3',
        'mistral',
        'gemma3',
        'gemma2',
        'phi4',
        'phi-4',
        'phi3',
        'deepseek',
    ];
    const scored = candidates.map((m, idx) => {
        const lower = `${m.id} ${m.name}`.toLowerCase();
        let score = 0;
        if (m.state === 'loaded')
            score += 50;
        const matchIndex = preferredPatterns.findIndex((pat) => lower.includes(pat));
        if (matchIndex >= 0) {
            score += 40 - matchIndex;
        }
        if (lower.includes('7b') || lower.includes('8b') || lower.includes('9b')) {
            score += 10;
        }
        else if (lower.includes('14b') || lower.includes('12b')) {
            score += 6;
        }
        return { model: m, score, idx };
    });
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored[0]?.model.id ?? null;
}
function recommendEmbeddingModel(models) {
    const candidates = models.filter((m) => isLikelyEmbeddingModel(m));
    if (candidates.length === 0)
        return null;
    const preferredPatterns = [
        'nomic-embed',
        'mxbai-embed',
        'bge-',
        'snowflake-arctic-embed',
        'text-embedding',
        'all-minilm',
        'embed',
    ];
    const scored = candidates.map((m, idx) => {
        const lower = `${m.id} ${m.name}`.toLowerCase();
        let score = m.type === 'embeddings' ? 30 : 10;
        const matchIndex = preferredPatterns.findIndex((pat) => lower.includes(pat));
        if (matchIndex >= 0) {
            score += 30 - matchIndex;
        }
        return { model: m, score, idx };
    });
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored[0]?.model.id ?? null;
}
async function detectLocalProviders(options) {
    if ((0, types_1.isGlobalNetworkBlocked)()) {
        return [];
    }
    const timeoutMs = options?.timeoutMs ?? 2000;
    const targets = [
        {
            kind: 'ollama',
            name: 'Ollama (Local)',
            baseUrl: options?.ollamaBaseUrl ?? exports.DEFAULT_OLLAMA_LOOPBACK_URL,
        },
        {
            kind: 'lmstudio',
            name: 'LM Studio (Local)',
            baseUrl: options?.lmStudioBaseUrl ?? exports.DEFAULT_LMSTUDIO_LOOPBACK_URL,
        },
    ];
    const results = await Promise.all(targets.map(async (target) => {
        if (!(0, types_1.isLocalhostUrl)(target.baseUrl)) {
            return null;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const started = Date.now();
        try {
            const provider = target.kind === 'ollama'
                ? new ollama_1.OllamaProvider({
                    id: 'detect-ollama',
                    name: target.name,
                    baseUrl: target.baseUrl,
                    localOnly: true,
                })
                : new openaiCompatible_1.OpenAICompatibleProvider({
                    id: 'detect-lmstudio',
                    name: target.name,
                    baseUrl: target.baseUrl,
                    localOnly: true,
                });
            const models = await provider.listModels(controller.signal);
            const latencyMs = Date.now() - started;
            return {
                kind: target.kind,
                name: target.name,
                baseUrl: target.baseUrl,
                latencyMs,
                models,
                recommendedExtractionModel: recommendExtractionModel(models),
                recommendedEmbeddingsModel: recommendEmbeddingModel(models),
            };
        }
        catch {
            return null;
        }
        finally {
            clearTimeout(timer);
        }
    }));
    return results.filter((item) => item !== null);
}
function findMatchingModel(models, targetModel) {
    const norm = targetModel.trim().toLowerCase();
    return models.find((m) => {
        const id = m.id.toLowerCase();
        const name = m.name.toLowerCase();
        return (id === norm ||
            name === norm ||
            id.replace(/:latest$/, '') === norm.replace(/:latest$/, ''));
    });
}
async function testRoleAssignment(params) {
    const { role, provider, model, roleConfig, promptOnlyModels } = params;
    const timeoutMs = params.timeoutMs ?? roleConfig?.requestTimeoutMs ?? 30_000;
    const started = Date.now();
    if (!provider || !model.trim()) {
        return {
            role,
            ok: false,
            latencyMs: 0,
            message: 'No provider or model is assigned to this role.',
        };
    }
    try {
        let models = [];
        try {
            models = await provider.listModels();
        }
        catch (err) {
            const info = (0, errors_1.classifyProviderError)({
                err,
                providerId: provider.id,
                providerType: provider.type,
                model,
            });
            return {
                role,
                ok: false,
                latencyMs: Date.now() - started,
                message: `${info.message} ${info.fixSuggestion}`,
                errorInfo: info,
            };
        }
        const matched = findMatchingModel(models, model);
        if (models.length > 0 && !matched && provider.type !== 'anthropic') {
            const info = (0, errors_1.classifyProviderError)({
                err: new Error(`model '${model}' not found`),
                providerId: provider.id,
                providerType: provider.type,
                model,
                statusCode: 404,
            });
            return {
                role,
                ok: false,
                latencyMs: Date.now() - started,
                message: `${info.message} ${info.fixSuggestion}`,
                errorInfo: info,
            };
        }
        const contextLength = roleConfig?.contextLength ?? matched?.loadedContextLength ?? matched?.maxContextLength;
        const loadedContextLength = matched?.loadedContextLength ?? matched?.maxContextLength;
        if (role === 'embeddings') {
            const vectors = await provider.embed(['Mythos continuity health check.'], {
                model,
                timeoutMs,
            });
            const dim = vectors[0]?.length ?? 0;
            if (dim === 0) {
                return {
                    role,
                    ok: false,
                    latencyMs: Date.now() - started,
                    contextLength,
                    loadedContextLength,
                    message: 'Embedding endpoint returned an empty vector.',
                };
            }
            return {
                role,
                ok: true,
                latencyMs: Date.now() - started,
                contextLength,
                loadedContextLength,
                message: `Connected (${dim}d embeddings).`,
            };
        }
        if (role === 'askStory') {
            const reply = await provider.chat([{ role: 'user', content: 'Reply with a single word: OK.' }], {
                model,
                temperature: 0,
                maxTokens: 16,
                contextLength,
                timeoutMs,
                keepAlive: roleConfig?.keepAlive,
            });
            return {
                role,
                ok: reply.trim().length > 0,
                latencyMs: Date.now() - started,
                contextLength,
                loadedContextLength,
                message: reply.trim().length > 0
                    ? 'Connected and responding to chat requests.'
                    : 'Model returned an empty response.',
            };
        }
        const mode = roleConfig?.structuredOutputMode ?? 'auto';
        const result = await provider.generateJSON(RolePingSchema, [
            {
                role: 'system',
                content: 'Return valid JSON matching {"ok": true}.',
            },
            {
                role: 'user',
                content: 'Respond with {"ok": true}.',
            },
        ], {
            model,
            temperature: 0,
            maxTokens: 120,
            contextLength,
            timeoutMs,
            structuredOutputMode: mode,
            keepAlive: roleConfig?.keepAlive,
        });
        if (!result) {
            return {
                role,
                ok: false,
                latencyMs: Date.now() - started,
                contextLength,
                loadedContextLength,
                structuredOutputEnforced: false,
                message: 'Model responded, but did not return valid JSON matching the test schema.',
            };
        }
        const structuredOutputEnforced = mode !== 'prompt-only' && !promptOnlyModels?.includes(model);
        return {
            role,
            ok: true,
            latencyMs: Date.now() - started,
            contextLength,
            loadedContextLength,
            structuredOutputEnforced,
            message: structuredOutputEnforced
                ? 'Connected with structured JSON output enabled.'
                : 'Connected using prompt-only JSON fallback.',
        };
    }
    catch (err) {
        const info = (0, errors_1.classifyProviderError)({
            err,
            providerId: provider.id,
            providerType: provider.type,
            model,
        });
        return {
            role,
            ok: false,
            latencyMs: Date.now() - started,
            message: `${info.message} ${info.fixSuggestion}`,
            errorInfo: info,
        };
    }
}
async function runSampleExtractionTest(params) {
    const sampleParagraph = params.sampleParagraph ?? exports.SAMPLE_ONBOARDING_PARAGRAPH;
    const started = Date.now();
    const isReasoningModel = (0, timeouts_1.isLikelyThinkingModelName)(params.model);
    let detectedTokPerSec;
    if (!params.provider || !params.model.trim()) {
        return {
            ok: false,
            latencyMs: 0,
            sampleParagraph,
            facts: [],
            entities: [],
            error: 'Select a provider and model before testing extraction.',
        };
    }
    try {
        const output = await params.provider.generateJSON(extractParagraph_1.ExtractionOutputSchema, [
            {
                role: 'system',
                content: [
                    'You are a read-only continuity extractor for a fiction manuscript.',
                    'Extract entities, facts, events, relationships, and state_changes stated in the paragraph.',
                    'Every evidence field MUST be an exact verbatim substring of the paragraph.',
                    'Return JSON with keys: entities_mentioned, facts, events, relationships, state_changes.',
                ].join('\n'),
            },
            {
                role: 'user',
                content: `TARGET PARAGRAPH:\n${sampleParagraph}`,
            },
        ], {
            model: params.model,
            temperature: params.roleConfig?.temperature ?? 0.1,
            maxTokens: params.roleConfig?.maxOutputTokens ?? timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
            contextLength: params.roleConfig?.contextLength ?? 8192,
            timeoutMs: params.roleConfig?.coldStartTimeoutMs ?? timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS,
            structuredOutputMode: params.roleConfig?.structuredOutputMode ?? 'auto',
            keepAlive: params.roleConfig?.keepAlive,
        });
        const latencyMs = Math.max(1, Date.now() - started);
        if (!output) {
            return {
                ok: false,
                latencyMs,
                sampleParagraph,
                facts: [],
                entities: [],
                error: 'The model did not produce valid extraction JSON after retry.',
            };
        }
        const groundedFacts = output.facts
            .filter((f) => (0, extractParagraph_1.isEvidenceGrounded)(sampleParagraph, f.evidence))
            .map((f) => ({
            entity: f.entity,
            attribute: f.attribute,
            value: f.value,
            evidence: f.evidence,
        }));
        const entities = output.entities_mentioned.map((e) => ({
            surface: e.surface,
            category: e.category,
        }));
        const approxOutputTokens = Math.max(12, Math.round(JSON.stringify(output).length / 4));
        detectedTokPerSec = Number((approxOutputTokens / Math.max(latencyMs / 1000, 0.05)).toFixed(1));
        const speed = (0, timeouts_1.classifySpeedVerdict)({
            tokensPerSec: detectedTokPerSec,
            latencyMs,
        });
        const reasoningWarning = isReasoningModel && params.provider.type !== 'ollama'
            ? 'This looks like a reasoning model; it will be slow for extraction'
            : undefined;
        return {
            ok: true,
            latencyMs,
            tokensPerSec: detectedTokPerSec,
            speedVerdict: speed.verdict,
            speedMessage: speed.label,
            recommendedAnalysisMode: speed.recommendedMode,
            isReasoningModel,
            reasoningWarning,
            sampleParagraph,
            facts: groundedFacts,
            entities,
        };
    }
    catch (err) {
        const latencyMs = Math.max(1, Date.now() - started);
        const info = (0, errors_1.classifyProviderError)({
            err,
            providerId: params.provider.id,
            providerType: params.provider.type,
            model: params.model,
        });
        return {
            ok: false,
            latencyMs,
            sampleParagraph,
            facts: [],
            entities: [],
            error: `${info.message} ${info.fixSuggestion}`,
            errorInfo: info,
        };
    }
}
