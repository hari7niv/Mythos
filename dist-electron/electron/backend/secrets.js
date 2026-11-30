"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SecretsStore = void 0;
exports.maskApiKey = maskApiKey;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
function maskApiKey(key) {
    if (!key || key.trim().length === 0)
        return null;
    const trimmed = key.trim();
    if (trimmed.length <= 8) {
        return '••••••••';
    }
    const prefix = trimmed.slice(0, 3);
    const suffix = trimmed.slice(-4);
    return `${prefix}••••${suffix}`;
}
/**
 * Stores API keys encrypted via Electron safeStorage in a dedicated file
 * (<userData>/mythos-secrets.json), never inside the book SQLite database
 * and never exposed in plain text over IPC.
 */
class SecretsStore {
    filePath;
    cipher;
    constructor(userDataPath, cipher) {
        this.filePath = path_1.default.join(userDataPath, 'mythos-secrets.json');
        this.cipher = cipher;
    }
    readRaw() {
        try {
            const raw = fs_1.default.readFileSync(this.filePath, 'utf-8');
            const parsed = JSON.parse(raw);
            return {
                version: 1,
                encrypted: Boolean(parsed.encrypted),
                keys: parsed.keys || {},
            };
        }
        catch {
            return { version: 1, encrypted: this.cipher.isAvailable(), keys: {} };
        }
    }
    writeRaw(payload) {
        fs_1.default.mkdirSync(path_1.default.dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
        fs_1.default.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
        fs_1.default.renameSync(tmp, this.filePath);
    }
    setSecret(providerId, plainApiKey) {
        const data = this.readRaw();
        if (!this.cipher.isAvailable()) {
            throw new Error('OS keychain encryption (safeStorage) is unavailable.');
        }
        data.encrypted = true;
        data.keys[providerId] = this.cipher.encrypt(plainApiKey);
        this.writeRaw(data);
    }
    getSecret(providerId) {
        const data = this.readRaw();
        const encoded = data.keys[providerId];
        if (!encoded)
            return null;
        if (!this.cipher.isAvailable())
            return null;
        try {
            return this.cipher.decrypt(encoded);
        }
        catch {
            return null;
        }
    }
    deleteSecret(providerId) {
        const data = this.readRaw();
        if (!(providerId in data.keys))
            return;
        delete data.keys[providerId];
        this.writeRaw(data);
    }
    getAllDecrypted() {
        const data = this.readRaw();
        const out = {};
        if (!this.cipher.isAvailable())
            return out;
        for (const [id, enc] of Object.entries(data.keys)) {
            try {
                out[id] = this.cipher.decrypt(enc);
            }
            catch {
                // Skip unreadable secret
            }
        }
        return out;
    }
    getMaskedSummary(providerId) {
        const plain = this.getSecret(providerId);
        return {
            hasApiKey: Boolean(plain),
            maskedApiKey: maskApiKey(plain),
        };
    }
}
exports.SecretsStore = SecretsStore;
