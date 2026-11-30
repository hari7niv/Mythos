"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AttributeRegistryStore = exports.DEFAULT_ATTRIBUTE_REGISTRY = exports.AttributeRegistryConfigSchema = exports.AttributeDefinitionSchema = void 0;
exports.resolveAttributeDefinition = resolveAttributeDefinition;
exports.resolveCanonicalAttributeKey = resolveCanonicalAttributeKey;
exports.normalizeValue = normalizeValue;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const zod_1 = require("zod");
const defaultAttributeRegistry_json_1 = __importDefault(require("./defaultAttributeRegistry.json"));
exports.AttributeDefinitionSchema = zod_1.z.object({
    key: zod_1.z.string().min(1),
    label: zod_1.z.string().min(1),
    kind: zod_1.z.enum(['trait', 'state', 'mutable']),
    cardinality: zod_1.z.enum(['single', 'multi']),
    aliases: zod_1.z.array(zod_1.z.string()).default([]),
    synonyms: zod_1.z.record(zod_1.z.string(), zod_1.z.string()).default({}),
    terminalValues: zod_1.z.array(zod_1.z.string()).default([]),
});
exports.AttributeRegistryConfigSchema = zod_1.z.object({
    version: zod_1.z.number().int().min(1).default(1),
    attributes: zod_1.z.array(exports.AttributeDefinitionSchema),
});
exports.DEFAULT_ATTRIBUTE_REGISTRY = exports.AttributeRegistryConfigSchema.parse(defaultAttributeRegistry_json_1.default);
function sanitizeDefinition(def) {
    const cleanKey = def.key.trim().toLowerCase().replace(/\s+/g, '_');
    const cleanSynonyms = {};
    for (const [k, v] of Object.entries(def.synonyms || {})) {
        const ck = k.trim().toLowerCase();
        const cv = v.trim().toLowerCase();
        if (ck && cv)
            cleanSynonyms[ck] = cv;
    }
    return {
        key: cleanKey,
        label: def.label.trim() || cleanKey,
        kind: def.kind,
        cardinality: def.cardinality,
        aliases: Array.from(new Set((def.aliases || [])
            .map((a) => a.trim().toLowerCase())
            .filter((a) => a && a !== cleanKey))),
        synonyms: cleanSynonyms,
        terminalValues: Array.from(new Set((def.terminalValues || [])
            .map((t) => t.trim().toLowerCase())
            .filter(Boolean))),
    };
}
class AttributeRegistryStore {
    filePath;
    constructor(userDataPath) {
        this.filePath = path_1.default.join(userDataPath, 'attribute-registry.json');
    }
    readConfig() {
        try {
            if (!fs_1.default.existsSync(this.filePath)) {
                return this.writeConfig(exports.DEFAULT_ATTRIBUTE_REGISTRY);
            }
            const raw = fs_1.default.readFileSync(this.filePath, 'utf-8');
            const parsed = exports.AttributeRegistryConfigSchema.safeParse(JSON.parse(raw));
            if (!parsed.success) {
                return exports.DEFAULT_ATTRIBUTE_REGISTRY;
            }
            return {
                version: parsed.data.version,
                attributes: parsed.data.attributes.map(sanitizeDefinition),
            };
        }
        catch {
            return exports.DEFAULT_ATTRIBUTE_REGISTRY;
        }
    }
    writeConfig(config) {
        fs_1.default.mkdirSync(path_1.default.dirname(this.filePath), { recursive: true });
        const parsed = exports.AttributeRegistryConfigSchema.parse(config);
        const cleaned = {
            version: parsed.version,
            attributes: parsed.attributes.map(sanitizeDefinition),
        };
        const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
        fs_1.default.writeFileSync(tmp, JSON.stringify(cleaned, null, 2), 'utf-8');
        fs_1.default.renameSync(tmp, this.filePath);
        return cleaned;
    }
    resetConfig() {
        return this.writeConfig(exports.DEFAULT_ATTRIBUTE_REGISTRY);
    }
}
exports.AttributeRegistryStore = AttributeRegistryStore;
function resolveAttributeDefinition(registry, rawAttribute) {
    const trimmed = rawAttribute.replace(/\s+/g, ' ').trim();
    if (!trimmed)
        return null;
    const lower = trimmed.toLowerCase();
    const underscored = lower.replace(/[\s-]+/g, '_');
    for (const def of registry.attributes) {
        if (def.key.toLowerCase() === lower ||
            def.key.toLowerCase() === underscored ||
            def.label.toLowerCase() === lower) {
            return def;
        }
    }
    for (const def of registry.attributes) {
        if (def.aliases.some((alias) => {
            const al = alias.toLowerCase();
            return al === lower || al === underscored || al.replace(/[\s-]+/g, '_') === underscored;
        })) {
            return def;
        }
    }
    return null;
}
function resolveCanonicalAttributeKey(registry, rawAttribute) {
    const def = resolveAttributeDefinition(registry, rawAttribute);
    if (def)
        return def.key;
    return rawAttribute.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\s+/g, '_');
}
function normalizeValue(attribute, value, registry = exports.DEFAULT_ATTRIBUTE_REGISTRY) {
    const collapsed = value
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
        .replace(/[.,;:!?]+$/, '');
    if (!collapsed)
        return '';
    const def = resolveAttributeDefinition(registry, attribute);
    if (!def || !def.synonyms || Object.keys(def.synonyms).length === 0) {
        return collapsed;
    }
    const synMap = {};
    for (const [k, v] of Object.entries(def.synonyms)) {
        synMap[k.trim().toLowerCase()] = v.trim().toLowerCase();
    }
    if (synMap[collapsed]) {
        return synMap[collapsed];
    }
    const tokens = collapsed.split(' ').map((tok) => synMap[tok] ?? tok);
    const deduped = [];
    for (const tok of tokens) {
        if (deduped.length === 0 || deduped[deduped.length - 1] !== tok) {
            deduped.push(tok);
        }
    }
    const joined = deduped.join(' ');
    return synMap[joined] ?? joined;
}
