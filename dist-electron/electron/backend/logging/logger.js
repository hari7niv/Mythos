"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.StructuredLogger = void 0;
exports.sanitizeLogString = sanitizeLogString;
exports.sanitizeLogValue = sanitizeLogValue;
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const LEVEL_WEIGHT = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
};
const SENSITIVE_KEY_RE = /^(text|content|contenthtml|prose|quote|evidence|evidencea|evidenceb|conflictingtext|surroundingcontext|surroundingcontexta|surroundingcontextb|excerpt|summary|synopsis|body|manuscript|paragraph|paragraphs|prompt|messages|apikey|api_key|secret|token|authorization)$/i;
function sanitizeLogString(raw, maxLen = 220) {
    // Collapse whitespace & strip long quoted manuscript excerpts (> 60 chars inside quotes)
    let cleaned = raw
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/"[^"]{60,}"/g, '"[REDACTED_QUOTE]"')
        .trim();
    if (cleaned.length > maxLen) {
        cleaned = `${cleaned.slice(0, maxLen)}…`;
    }
    return cleaned;
}
function sanitizeLogValue(value, depth = 0) {
    if (value === null || value === undefined)
        return value;
    if (typeof value === 'string')
        return sanitizeLogString(value);
    if (typeof value === 'number' || typeof value === 'boolean')
        return value;
    if (value instanceof Error) {
        return {
            name: value.name,
            message: sanitizeLogString(value.message || 'Unknown error'),
        };
    }
    if (depth >= 4)
        return '[DEPTH_LIMIT]';
    if (Array.isArray(value)) {
        return value.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
    }
    if (typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (SENSITIVE_KEY_RE.test(k.trim())) {
                out[k] = '[REDACTED]';
            }
            else {
                out[k] = sanitizeLogValue(v, depth + 1);
            }
        }
        return out;
    }
    return String(value);
}
class StructuredLogger {
    logsDir;
    logFilePath;
    recentErrorsPath;
    maxBytes;
    maxFiles;
    minLevel;
    recentErrors = [];
    constructor(userDataPath, opts) {
        this.logsDir = path_1.default.join(userDataPath, 'logs');
        this.logFilePath = path_1.default.join(this.logsDir, 'mythos.log');
        this.recentErrorsPath = path_1.default.join(this.logsDir, 'recent-errors.json');
        this.maxBytes = opts?.maxBytes ?? 2 * 1024 * 1024;
        this.maxFiles = opts?.maxFiles ?? 3;
        this.minLevel = opts?.minLevel ?? 'info';
        this.loadRecentErrorsFromDisk();
    }
    getLogFilePath() {
        return this.logFilePath;
    }
    getRecentErrors(limit = 50) {
        return this.recentErrors.slice(0, limit);
    }
    loadRecentErrorsFromDisk() {
        try {
            if (!fs_1.default.existsSync(this.recentErrorsPath))
                return;
            const parsed = JSON.parse(fs_1.default.readFileSync(this.recentErrorsPath, 'utf-8'));
            if (Array.isArray(parsed)) {
                this.recentErrors = parsed.slice(0, 50);
            }
        }
        catch {
            this.recentErrors = [];
        }
    }
    persistRecentErrors() {
        try {
            fs_1.default.mkdirSync(this.logsDir, { recursive: true });
            const tmp = `${this.recentErrorsPath}.tmp-${process.pid}`;
            fs_1.default.writeFileSync(tmp, JSON.stringify(this.recentErrors.slice(0, 50), null, 2), 'utf-8');
            fs_1.default.renameSync(tmp, this.recentErrorsPath);
        }
        catch {
            // Best effort
        }
    }
    rotateIfNeeded() {
        try {
            if (!fs_1.default.existsSync(this.logFilePath))
                return;
            const stat = fs_1.default.statSync(this.logFilePath);
            if (stat.size < this.maxBytes)
                return;
            for (let i = this.maxFiles; i >= 1; i--) {
                const src = i === 1
                    ? this.logFilePath
                    : path_1.default.join(this.logsDir, `mythos.${i - 1}.log`);
                const dst = path_1.default.join(this.logsDir, `mythos.${i}.log`);
                if (fs_1.default.existsSync(src)) {
                    if (i === this.maxFiles && fs_1.default.existsSync(dst)) {
                        fs_1.default.unlinkSync(dst);
                    }
                    fs_1.default.renameSync(src, dst);
                }
            }
        }
        catch {
            // Best-effort log rotation
        }
    }
    log(level, scope, event, meta) {
        if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.minLevel])
            return;
        const timestamp = new Date().toISOString();
        const sanitizedMeta = meta
            ? sanitizeLogValue(meta)
            : undefined;
        const lineObj = {
            timestamp,
            level,
            scope,
            event,
            ...(sanitizedMeta && Object.keys(sanitizedMeta).length > 0
                ? { meta: sanitizedMeta }
                : {}),
        };
        try {
            fs_1.default.mkdirSync(this.logsDir, { recursive: true });
            this.rotateIfNeeded();
            fs_1.default.appendFileSync(this.logFilePath, `${JSON.stringify(lineObj)}\n`, 'utf-8');
        }
        catch {
            // Never crash app due to logging IO failure
        }
        if (level === 'warn' || level === 'error') {
            const msg = typeof sanitizedMeta?.message === 'string'
                ? sanitizedMeta.message
                : typeof sanitizedMeta?.error === 'string'
                    ? sanitizedMeta.error
                    : event;
            const code = typeof sanitizedMeta?.code === 'string'
                ? sanitizedMeta.code
                : undefined;
            this.recentErrors.unshift({
                id: `err_${crypto_1.default.randomUUID().slice(0, 8)}`,
                timestamp,
                level,
                scope,
                event,
                message: sanitizeLogString(msg),
                code,
            });
            if (this.recentErrors.length > 50) {
                this.recentErrors.length = 50;
            }
            this.persistRecentErrors();
        }
    }
    debug(scope, event, meta) {
        this.log('debug', scope, event, meta);
    }
    info(scope, event, meta) {
        this.log('info', scope, event, meta);
    }
    warn(scope, event, meta) {
        this.log('warn', scope, event, meta);
    }
    error(scope, event, errOrMsg, meta) {
        const message = errOrMsg instanceof Error
            ? errOrMsg.message
            : typeof errOrMsg === 'string'
                ? errOrMsg
                : String(errOrMsg ?? 'Unknown error');
        const code = errOrMsg && typeof errOrMsg === 'object' && 'kind' in errOrMsg
            ? String(errOrMsg.kind)
            : undefined;
        this.log('error', scope, event, {
            ...(meta || {}),
            message,
            ...(code ? { code } : {}),
        });
    }
}
exports.StructuredLogger = StructuredLogger;
