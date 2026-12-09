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
const types_1 = require("./types");
const DEFAULT_MODELS_CONFIG = {
    localOnly: true,
    trustedLanHosts: [],
    onboardingCompleted: false,
    providers: [],
    roles: {
        extraction: {
            providerId: '',
            model: '',
            contextLength: 8192,
            maxOutputTokens: 1500,
            temperature: 0.1,
            requestTimeoutMs: 45000,
            structuredOutputMode: 'auto',
            keepAlive: '30m',
        },
        verification: {
            providerId: '',
            model: '',
            contextLength: 8192,
            maxOutputTokens: 1500,
            temperature: 0.1,
            requestTimeoutMs: 45000,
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
            structuredOutputMode: 'auto',
            keepAlive: '30m',
        },
        embeddings: {
            providerId: '',
            model: '',
            contextLength: 8192,
            requestTimeoutMs: 30000,
        },
    },
    structuredOutputWarnings: {},
};
function normalizeRoleAssignment(role, raw) {
    const def = DEFAULT_MODELS_CONFIG.roles[role];
    return {
        providerId: raw?.providerId ?? def.providerId,
        model: raw?.model ?? def.model,
        contextLength: raw?.contextLength ?? def.contextLength ?? 8192,
        maxOutputTokens: raw?.maxOutputTokens ?? def.maxOutputTokens ?? 1500,
        temperature: raw?.temperature ?? def.temperature ?? (role === 'askStory' ? 0.2 : 0.1),
        requestTimeoutMs: raw?.requestTimeoutMs ??
            def.requestTimeoutMs ??
            (role === 'askStory' ? 60000 : 45000),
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
                trustedLanHosts: Array.isArray(parsed.trustedLanHosts)
                    ? parsed.trustedLanHosts
                    : [],
                onboardingCompleted: Boolean(parsed.onboardingCompleted),
                providers: Array.isArray(parsed.providers) ? parsed.providers : [],
                roles: {
                    extraction: normalizeRoleAssignment('extraction', parsed.roles?.extraction),
                    verification: normalizeRoleAssignment('verification', parsed.roles?.verification),
                    askStory: normalizeRoleAssignment('askStory', parsed.roles?.askStory),
                    embeddings: normalizeRoleAssignment('embeddings', parsed.roles?.embeddings),
                },
                structuredOutputWarnings: parsed.structuredOutputWarnings || {},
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
            trustedLanHosts: config.trustedLanHosts || [],
            onboardingCompleted: Boolean(config.onboardingCompleted),
            keychainAvailable,
            providers,
            roles: config.roles,
            structuredOutputWarnings: config.structuredOutputWarnings || {},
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
