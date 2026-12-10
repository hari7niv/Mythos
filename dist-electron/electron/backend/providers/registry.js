"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ModelsConfigStore = void 0;
exports.createProviderInstance = createProviderInstance;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const secrets_1 = require("../secrets");
const anthropic_1 = require("./anthropic");
const ollama_1 = require("./ollama");
const openaiCompatible_1 = require("./openaiCompatible");
const timeouts_1 = require("./timeouts");
const types_1 = require("./types");
const DEFAULT_MODELS_CONFIG = {
    localOnly: true,
    blockAllNetwork: false,
    trustedLanHosts: [],
    onboardingCompleted: false,
    providers: [],
    roles: {
        extraction: {
            providerId: '',
            model: '',
            contextLength: 8192,
            maxOutputTokens: timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
            temperature: 0.1,
            requestTimeoutMs: 45000,
            coldStartTimeoutMs: timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS,
            minTimeoutMs: timeouts_1.DEFAULT_MIN_TIMEOUT_MS,
            maxTimeoutMs: timeouts_1.DEFAULT_MAX_TIMEOUT_MS,
            structuredOutputMode: 'auto',
            keepAlive: '30m',
        },
        verification: {
            providerId: '',
            model: '',
            contextLength: 8192,
            maxOutputTokens: timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
            temperature: 0.1,
            requestTimeoutMs: 45000,
            coldStartTimeoutMs: timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS,
            minTimeoutMs: timeouts_1.DEFAULT_MIN_TIMEOUT_MS,
            maxTimeoutMs: timeouts_1.DEFAULT_MAX_TIMEOUT_MS,
            structuredOutputMode: 'auto',
            keepAlive: '30m',
        },
        askStory: {
            providerId: '',
            model: '',
            contextLength: 8192,
            maxOutputTokens: 1500,
            temperature: 0.2,
            requestTimeoutMs: 60000,
            coldStartTimeoutMs: timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS,
            minTimeoutMs: timeouts_1.DEFAULT_MIN_TIMEOUT_MS,
            maxTimeoutMs: timeouts_1.DEFAULT_MAX_TIMEOUT_MS,
            structuredOutputMode: 'auto',
            keepAlive: '30m',
        },
        embeddings: {
            providerId: '',
            model: '',
            contextLength: 8192,
            requestTimeoutMs: 30000,
            coldStartTimeoutMs: timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS,
            minTimeoutMs: timeouts_1.DEFAULT_MIN_TIMEOUT_MS,
            maxTimeoutMs: timeouts_1.DEFAULT_MAX_TIMEOUT_MS,
        },
    },
    structuredOutputWarnings: {},
    reasoningWarnings: {},
};
function normalizeRoleAssignment(role, raw) {
    const def = DEFAULT_MODELS_CONFIG.roles[role];
    return {
        providerId: raw?.providerId ?? def.providerId,
        model: raw?.model ?? def.model,
        contextLength: raw?.contextLength ?? def.contextLength ?? 8192,
        maxOutputTokens: raw?.maxOutputTokens ??
            def.maxOutputTokens ??
            (role === 'askStory' ? 1500 : timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS),
        temperature: raw?.temperature ?? def.temperature ?? (role === 'askStory' ? 0.2 : 0.1),
        requestTimeoutMs: raw?.requestTimeoutMs ??
            def.requestTimeoutMs ??
            (role === 'askStory' ? 60000 : 45000),
        coldStartTimeoutMs: raw?.coldStartTimeoutMs ?? def.coldStartTimeoutMs ?? timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS,
        minTimeoutMs: raw?.minTimeoutMs ?? def.minTimeoutMs ?? timeouts_1.DEFAULT_MIN_TIMEOUT_MS,
        maxTimeoutMs: raw?.maxTimeoutMs ?? def.maxTimeoutMs ?? timeouts_1.DEFAULT_MAX_TIMEOUT_MS,
        structuredOutputMode: raw?.structuredOutputMode ?? def.structuredOutputMode ?? 'auto',
        keepAlive: raw?.keepAlive ?? def.keepAlive ?? '30m',
    };
}
function createProviderInstance(config, apiKey, localOnly, options) {
    if (config.type === 'ollama') {
        return new ollama_1.OllamaProvider({
            id: config.id,
            name: config.name,
            baseUrl: config.baseUrl,
            localOnly,
            trustedLanHosts: options?.trustedLanHosts,
            onReasoningDetected: options?.onReasoningDetected,
            onTokensPerSec: options?.onTokensPerSec,
        });
    }
    if (config.type === 'anthropic') {
        return new anthropic_1.AnthropicProvider({
            id: config.id,
            name: config.name,
            baseUrl: config.baseUrl,
            apiKey,
            localOnly,
            trustedLanHosts: options?.trustedLanHosts,
        });
    }
    return new openaiCompatible_1.OpenAICompatibleProvider({
        id: config.id,
        name: config.name,
        baseUrl: config.baseUrl,
        apiKey,
        localOnly,
        trustedLanHosts: options?.trustedLanHosts,
        promptOnlyModels: options?.promptOnlyModels,
        onStructuredOutputFallback: options?.onStructuredOutputFallback,
        onReasoningDetected: options?.onReasoningDetected,
        onTokensPerSec: options?.onTokensPerSec,
    });
}
class ModelsConfigStore {
    filePath;
    constructor(userDataPath) {
        this.filePath = path_1.default.join(userDataPath, 'mythos-models.json');
    }
    readConfig() {
        try {
            const raw = fs_1.default.readFileSync(this.filePath, 'utf-8');
            const parsed = JSON.parse(raw);
            return {
                localOnly: parsed.localOnly ?? true,
                blockAllNetwork: Boolean(parsed.blockAllNetwork),
                trustedLanHosts: Array.isArray(parsed.trustedLanHosts)
                    ? parsed.trustedLanHosts
                    : [],
                onboardingCompleted: Boolean(parsed.onboardingCompleted),
                measuredTokensPerSec: typeof parsed.measuredTokensPerSec === 'number' &&
                    parsed.measuredTokensPerSec > 0
                    ? parsed.measuredTokensPerSec
                    : undefined,
                providers: Array.isArray(parsed.providers) ? parsed.providers : [],
                roles: {
                    extraction: normalizeRoleAssignment('extraction', parsed.roles?.extraction),
                    verification: normalizeRoleAssignment('verification', parsed.roles?.verification),
                    askStory: normalizeRoleAssignment('askStory', parsed.roles?.askStory),
                    embeddings: normalizeRoleAssignment('embeddings', parsed.roles?.embeddings),
                },
                structuredOutputWarnings: parsed.structuredOutputWarnings || {},
                reasoningWarnings: parsed.reasoningWarnings || {},
            };
        }
        catch {
            return JSON.parse(JSON.stringify(DEFAULT_MODELS_CONFIG));
        }
    }
    writeConfig(config) {
        fs_1.default.mkdirSync(path_1.default.dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
        fs_1.default.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8');
        fs_1.default.renameSync(tmp, this.filePath);
    }
    toPublicState(config, secretsMap, keychainAvailable = true) {
        const providers = config.providers.map((p) => {
            const secret = secretsMap[p.id];
            return {
                id: p.id,
                name: p.name,
                type: p.type,
                baseUrl: p.baseUrl,
                hasApiKey: Boolean(secret),
                maskedApiKey: (0, secrets_1.maskApiKey)(secret),
                enabled: p.enabled,
            };
        });
        return {
            localOnly: config.localOnly,
            blockAllNetwork: Boolean(config.blockAllNetwork),
            trustedLanHosts: config.trustedLanHosts || [],
            onboardingCompleted: Boolean(config.onboardingCompleted),
            keychainAvailable,
            providers,
            roles: config.roles,
            structuredOutputWarnings: config.structuredOutputWarnings || {},
            reasoningWarnings: config.reasoningWarnings || {},
            measuredTokensPerSec: config.measuredTokensPerSec,
        };
    }
    setBlockAllNetwork(blockAllNetwork) {
        const current = this.readConfig();
        current.blockAllNetwork = Boolean(blockAllNetwork);
        this.writeConfig(current);
        return current;
    }
    buildPrivacyReport(config) {
        const cfg = config ?? this.readConfig();
        const blockAllNetwork = Boolean(cfg.blockAllNetwork);
        if (blockAllNetwork) {
            return {
                blockAllNetwork: true,
                localOnly: cfg.localOnly,
                hasCloudProviderAssigned: false,
                allowedHosts: [],
                statement: 'All network traffic is blocked. Only offline continuity rules, spellcheck, and your local SQLite book files run.',
                telemetryEnabled: false,
            };
        }
        const hostMap = new Map();
        for (const p of cfg.providers) {
            if (!p.enabled)
                continue;
            let origin = p.baseUrl;
            try {
                origin = new URL(p.baseUrl).origin;
            }
            catch {
                origin = p.baseUrl;
            }
            const isLocal = (0, types_1.isLocalhostUrl)(p.baseUrl);
            const isTrustedLan = !isLocal && (0, types_1.isTrustedLanHostUrl)(p.baseUrl, cfg.trustedLanHosts);
            if (cfg.localOnly && !isLocal && !isTrustedLan) {
                continue;
            }
            const kind = isLocal
                ? 'local'
                : isTrustedLan
                    ? 'trusted-lan'
                    : 'cloud';
            const existing = hostMap.get(origin);
            if (existing) {
                if (!existing.providerNames.includes(p.name)) {
                    existing.providerNames.push(p.name);
                }
            }
            else {
                hostMap.set(origin, {
                    origin,
                    kind,
                    providerNames: [p.name],
                });
            }
        }
        for (const host of cfg.trustedLanHosts || []) {
            const cleaned = (0, types_1.normalizeTrustedHostEntry)(host);
            if (!cleaned)
                continue;
            const origin = `http://${cleaned}`;
            if (!hostMap.has(origin) && !hostMap.has(`https://${cleaned}`)) {
                hostMap.set(origin, {
                    origin,
                    kind: 'trusted-lan',
                    providerNames: ['Trusted LAN allowlist'],
                });
            }
        }
        const assignedProviderIds = new Set(Object.values(cfg.roles)
            .map((r) => r.providerId)
            .filter(Boolean));
        const hasCloudProviderAssigned = cfg.providers.some((p) => {
            if (!p.enabled || !assignedProviderIds.has(p.id))
                return false;
            if (p.type === 'anthropic')
                return true;
            return (!(0, types_1.isLocalhostUrl)(p.baseUrl) &&
                !(0, types_1.isTrustedLanHostUrl)(p.baseUrl, cfg.trustedLanHosts));
        });
        return {
            blockAllNetwork: false,
            localOnly: cfg.localOnly,
            hasCloudProviderAssigned,
            allowedHosts: Array.from(hostMap.values()),
            statement: 'Your writing never leaves your machine unless you assign a cloud provider for a model role. Zero telemetry leaves Mythos.',
            telemetryEnabled: false,
        };
    }
    setTrustedLanHosts(hosts) {
        const current = this.readConfig();
        const cleaned = Array.from(new Set(hosts.map((h) => (0, types_1.normalizeTrustedHostEntry)(h)).filter(Boolean)));
        current.trustedLanHosts = cleaned;
        this.writeConfig(current);
        return current;
    }
    setOnboardingCompleted(completed) {
        const current = this.readConfig();
        current.onboardingCompleted = completed;
        this.writeConfig(current);
        return current;
    }
    recordMeasuredTokensPerSec(tokPerSec) {
        if (!Number.isFinite(tokPerSec) || tokPerSec <= 0)
            return;
        const current = this.readConfig();
        const prev = current.measuredTokensPerSec;
        const smoothed = typeof prev === 'number' && prev > 0
            ? prev * 0.6 + tokPerSec * 0.4
            : tokPerSec;
        current.measuredTokensPerSec = Number(smoothed.toFixed(1));
        this.writeConfig(current);
    }
    recordReasoningDetected(providerId, model) {
        if (!providerId || !model)
            return;
        const current = this.readConfig();
        const warnings = { ...(current.reasoningWarnings || {}) };
        const key = `${providerId}::${model}`;
        if (warnings[key])
            return;
        warnings[key] = true;
        current.reasoningWarnings = warnings;
        this.writeConfig(current);
    }
    getPromptOnlyModelsForProvider(providerId) {
        const cfg = this.readConfig();
        const warnings = cfg.structuredOutputWarnings || {};
        const prefix = `${providerId}::`;
        return Object.entries(warnings)
            .filter(([k, val]) => val && k.startsWith(prefix))
            .map(([k]) => k.slice(prefix.length));
    }
    recordStructuredOutputFallback(providerId, model) {
        const current = this.readConfig();
        const warnings = { ...(current.structuredOutputWarnings || {}) };
        warnings[`${providerId}::${model}`] = true;
        current.structuredOutputWarnings = warnings;
        this.writeConfig(current);
    }
    upsertProvider(input) {
        const current = this.readConfig();
        const id = input.id?.trim() ||
            `prov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const nextEntry = {
            id,
            name: input.name.trim() || 'Unnamed Provider',
            type: input.type,
            baseUrl: input.baseUrl.trim(),
            enabled: input.enabled ?? true,
        };
        const idx = current.providers.findIndex((p) => p.id === id);
        if (idx >= 0) {
            current.providers[idx] = nextEntry;
        }
        else {
            current.providers.push(nextEntry);
        }
        this.writeConfig(current);
        return { config: current, savedId: id };
    }
    deleteProvider(providerId) {
        const current = this.readConfig();
        current.providers = current.providers.filter((p) => p.id !== providerId);
        const fallbackId = current.providers[0]?.id || '';
        Object.keys(current.roles).forEach((role) => {
            if (current.roles[role].providerId === providerId) {
                current.roles[role] = {
                    providerId: fallbackId,
                    model: current.roles[role].model,
                };
            }
        });
        this.writeConfig(current);
        return current;
    }
    setLocalOnly(localOnly) {
        const current = this.readConfig();
        current.localOnly = localOnly;
        this.writeConfig(current);
        return current;
    }
    assignRole(role, assignment) {
        const current = this.readConfig();
        current.roles[role] = normalizeRoleAssignment(role, assignment);
        if (assignment.structuredOutputMode === 'strict-schema' &&
            assignment.providerId &&
            assignment.model &&
            current.structuredOutputWarnings) {
            delete current.structuredOutputWarnings[`${assignment.providerId}::${assignment.model}`];
        }
        this.writeConfig(current);
        return current;
    }
}
exports.ModelsConfigStore = ModelsConfigStore;
