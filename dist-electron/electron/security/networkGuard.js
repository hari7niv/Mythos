"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildAllowedProviderOrigins = buildAllowedProviderOrigins;
exports.shouldAllowSessionRequest = shouldAllowSessionRequest;
exports.isAllowedNavigationTarget = isAllowedNavigationTarget;
const path_1 = __importDefault(require("path"));
function getOriginSafe(rawUrl) {
    try {
        return new URL(rawUrl).origin.toLowerCase();
    }
    catch {
        return null;
    }
}
function isPathInsideRoot(fileUrl, rootDir) {
    try {
        const parsed = new URL(fileUrl);
        if (parsed.protocol !== 'file:')
            return false;
        let decoded = decodeURIComponent(parsed.pathname);
        // On Windows file:///C:/... produces leading /C:/...
        if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
            decoded = decoded.slice(1);
        }
        const resolvedTarget = path_1.default.resolve(decoded);
        const resolvedRoot = path_1.default.resolve(rootDir);
        const rel = path_1.default.relative(resolvedRoot, resolvedTarget);
        return (rel === '' ||
            (!rel.startsWith('..') && !path_1.default.isAbsolute(rel)));
    }
    catch {
        return false;
    }
}
function buildAllowedProviderOrigins(providerUrls, trustedLanHosts = []) {
    const origins = new Set();
    for (const raw of providerUrls) {
        const origin = getOriginSafe(raw);
        if (origin)
            origins.add(origin);
    }
    for (const hostEntry of trustedLanHosts) {
        const cleaned = hostEntry
            .trim()
            .replace(/^https?:\/\//i, '')
            .replace(/\/.*$/, '')
            .toLowerCase();
        if (!cleaned)
            continue;
        origins.add(`http://${cleaned}`);
        origins.add(`https://${cleaned}`);
    }
    return Array.from(origins);
}
function shouldAllowSessionRequest(details, config) {
    const rawUrl = details.url || '';
    let parsed;
    try {
        parsed = new URL(rawUrl);
    }
    catch {
        return { allowed: false, reason: 'Blocked malformed URL request.' };
    }
    const protocol = parsed.protocol.toLowerCase();
    // Internal Chromium / inline asset schemes needed by Tiptap & font/image rendering
    if (protocol === 'data:' || protocol === 'blob:' || rawUrl === 'about:blank') {
        return { allowed: true, reason: 'Local data/blob resource.' };
    }
    // DevTools allowed strictly in dev mode
    if (config.isDev &&
        (protocol === 'devtools:' || protocol === 'chrome-devtools:')) {
        return { allowed: true, reason: 'DevTools allowed in development.' };
    }
    // App bundle files
    if (protocol === 'file:') {
        if (!config.appRootDir || isPathInsideRoot(rawUrl, config.appRootDir)) {
            return { allowed: true, reason: 'Bundled app file.' };
        }
        return {
            allowed: false,
            reason: 'Blocked file:// access outside the application directory.',
        };
    }
    // Vite dev server & HMR websocket allowed strictly in dev mode
    if (config.isDev && config.devServerUrl) {
        try {
            const devParsed = new URL(config.devServerUrl);
            const sameHostPort = parsed.host.toLowerCase() === devParsed.host.toLowerCase() &&
                (protocol === 'http:' ||
                    protocol === 'https:' ||
                    protocol === 'ws:' ||
                    protocol === 'wss:');
            if (sameHostPort) {
                return { allowed: true, reason: 'Vite dev server request.' };
            }
        }
        catch {
            // Ignore invalid devServerUrl
        }
    }
    // The renderer itself communicates strictly via typed IPC (never raw fetch/XHR/WS)
    const rType = (details.resourceType || '').toLowerCase();
    if (rType === 'xhr' || rType === 'fetch' || rType === 'websocket') {
        return {
            allowed: false,
            reason: 'Renderer network requests are blocked; use IPC backend.',
        };
    }
    if (config.blockAllNetwork) {
        return {
            allowed: false,
            reason: 'All outbound network traffic is blocked ("Block all network" is enabled).',
        };
    }
    if (config.localOnly) {
        const reqOrigin = parsed.origin.toLowerCase();
        const isProviderHost = config.allowedProviderOrigins.some((allowedOrigin) => {
            try {
                const ao = new URL(allowedOrigin);
                if (ao.port) {
                    return ao.origin.toLowerCase() === reqOrigin;
                }
                return (ao.protocol.toLowerCase() === protocol &&
                    ao.hostname.toLowerCase() === parsed.hostname.toLowerCase());
            }
            catch {
                return false;
            }
        });
        if (isProviderHost) {
            return { allowed: true, reason: 'Configured provider host.' };
        }
        return {
            allowed: false,
            reason: `Blocked outbound request to "${parsed.host}" while Local-only mode is enabled.`,
        };
    }
    return { allowed: true, reason: 'Outbound network allowed (Local-only off).' };
}
function isAllowedNavigationTarget(targetUrl, opts) {
    try {
        const target = new URL(targetUrl);
        if (opts.isDev && opts.devServerUrl) {
            const dev = new URL(opts.devServerUrl);
            return target.origin.toLowerCase() === dev.origin.toLowerCase();
        }
        if (opts.appHtmlPath && target.protocol === 'file:') {
            let decoded = decodeURIComponent(target.pathname);
            if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
                decoded = decoded.slice(1);
            }
            return path_1.default.resolve(decoded) === path_1.default.resolve(opts.appHtmlPath);
        }
    }
    catch {
        return false;
    }
    return false;
}
