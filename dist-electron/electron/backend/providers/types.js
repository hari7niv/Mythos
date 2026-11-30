"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LocalOnlyBlockedError = void 0;
exports.isLocalhostUrl = isLocalhostUrl;
exports.getHostFromUrl = getHostFromUrl;
exports.assertEndpointAllowed = assertEndpointAllowed;
exports.fetchWithTimeout = fetchWithTimeout;
exports.normalizeBaseUrl = normalizeBaseUrl;
class LocalOnlyBlockedError extends Error {
    constructor(host) {
        super(`Blocked by Local-Only mode: "${host}" is not a localhost endpoint.`);
        this.name = 'LocalOnlyBlockedError';
    }
}
exports.LocalOnlyBlockedError = LocalOnlyBlockedError;
function isLocalhostUrl(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        return (host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '::1' ||
            host === '[::1]');
    }
    catch {
        return false;
    }
}
function getHostFromUrl(rawUrl) {
    try {
        return new URL(rawUrl).host;
    }
    catch {
        return rawUrl;
    }
}
function assertEndpointAllowed(baseUrl, localOnly) {
    if (localOnly && !isLocalhostUrl(baseUrl)) {
        throw new LocalOnlyBlockedError(getHostFromUrl(baseUrl));
    }
}
async function fetchWithTimeout(url, init, timeoutMs = 30000, externalSignal) {
    if (externalSignal?.aborted) {
        throw externalSignal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
        controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError'));
    }, timeoutMs);
    const onExternalAbort = () => {
        controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
        return await fetch(url, {
            ...init,
            signal: controller.signal,
        });
    }
    finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener('abort', onExternalAbort);
    }
}
function normalizeBaseUrl(url) {
    return url.trim().replace(/\/+$/, '');
}
