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
const DEFAULT_MODELS_CONFIG = {
    localOnly: true,
    providers: [
        {
            id: 'ollama-local',
            name: 'Ollama (Local)',
            type: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            enabled: true,
        },
    ],
    roles: {
        extraction: { providerId: 'ollama-local', model: 'qwen2.5:7b-instruct' },
        verification: { providerId: 'ollama-local', model: 'qwen2.5:7b-instruct' },
        askStory: { providerId: 'ollama-local', model: 'qwen2.5:7b-instruct' },
        embeddings: { providerId: 'ollama-local', model: 'nomic-embed-text' },
    },
};
function createProviderInstance(config, apiKey, localOnly) {
    if (config.type === 'ollama') {
        return new ollama_1.OllamaProvider({
            id: config.id,
            name: config.name,
            baseUrl: config.baseUrl,
            localOnly,
        });
    }
    if (config.type === 'anthropic') {
        return new anthropic_1.AnthropicProvider({
            id: config.id,
            name: config.name,
            baseUrl: config.baseUrl,
            apiKey,
            localOnly,
        });
    }
    return new openaiCompatible_1.OpenAICompatibleProvider({
        id: config.id,
        name: config.name,
        baseUrl: config.baseUrl,
        apiKey,
        localOnly,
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
                providers: parsed.providers && parsed.providers.length > 0
                    ? parsed.providers
                    : DEFAULT_MODELS_CONFIG.providers,
                roles: {
                    ...DEFAULT_MODELS_CONFIG.roles,
                    ...(parsed.roles || {}),
                },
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
    toPublicState(config, secretsMap) {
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
            providers,
            roles: config.roles,
        };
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
        current.roles[role] = assignment;
        this.writeConfig(current);
        return current;
    }
}
exports.ModelsConfigStore = ModelsConfigStore;
