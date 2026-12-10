"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NetworkBlockedError = exports.LocalOnlyBlockedError = void 0;
exports.setGlobalNetworkBlocked = setGlobalNetworkBlocked;
exports.isGlobalNetworkBlocked = isGlobalNetworkBlocked;
exports.isLocalhostUrl = isLocalhostUrl;
exports.normalizeTrustedHostEntry = normalizeTrustedHostEntry;
exports.isTrustedLanHostUrl = isTrustedLanHostUrl;
exports.getHostFromUrl = getHostFromUrl;
exports.assertEndpointAllowed = assertEndpointAllowed;
exports.fetchWithTimeout = fetchWithTimeout;
exports.normalizeBaseUrl = normalizeBaseUrl;
class LocalOnlyBlockedError extends Error {
    constructor(host) {
        super(`Blocked by Local-only mode: "${host}" is not localhost or a trusted LAN host.`);
        this.name = 'LocalOnlyBlockedError';
    }
}
exports.LocalOnlyBlockedError = LocalOnlyBlockedError;
class NetworkBlockedError extends Error {
    constructor() {
        super('All network requests are disabled ("Block all network" is enabled in Privacy settings).');
        this.name = 'NetworkBlockedError';
    }
}
exports.NetworkBlockedError = NetworkBlockedError;
let globalNetworkBlocked = false;
function setGlobalNetworkBlocked(blocked) {
    globalNetworkBlocked = Boolean(blocked);
}
function isGlobalNetworkBlocked() {
    return globalNetworkBlocked;
}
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
function normalizeTrustedHostEntry(entry) {
    return entry
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase();
}
function isTrustedLanHostUrl(rawUrl, trustedLanHosts = []) {
    if (!trustedLanHosts || trustedLanHosts.length === 0)
        return false;
    try {
        const parsed = new URL(rawUrl);
        const hostname = parsed.hostname.toLowerCase();
        const host = parsed.host.toLowerCase();
        return trustedLanHosts.some((raw) => {
            const entry = normalizeTrustedHostEntry(raw);
            return Boolean(entry) && (entry === host || entry === hostname);
        });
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
function assertEndpointAllowed(baseUrl, localOnly, trustedLanHosts = []) {
    if (globalNetworkBlocked) {
        throw new NetworkBlockedError();
    }
    if (localOnly &&
        !isLocalhostUrl(baseUrl) &&
        !isTrustedLanHostUrl(baseUrl, trustedLanHosts)) {
        throw new LocalOnlyBlockedError(getHostFromUrl(baseUrl));
    }
}
async function fetchWithTimeout(url, init, timeoutMs = 30000, externalSignal) {
    if (externalSignal?.aborted) {
        throw externalSignal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    const controller = new AbortController();
    let timer = null;
    let settled = false;
    const cleanup = () => {
        if (settled)
            return;
        settled = true;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        externalSignal?.removeEventListener('abort', onExternalAbort);
    };
    const armIdleTimer = () => {
        if (timer)
            clearTimeout(timer);
        if (settled || timeoutMs <= 0)
            return;
        timer = setTimeout(() => {
            const err = new DOMException(`Request timed out after ${timeoutMs}ms of inactivity`, 'TimeoutError');
            controller.abort(err);
            cleanup();
        }, timeoutMs);
    };
    const onExternalAbort = () => {
        controller.abort(externalSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
        cleanup();
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    armIdleTimer();
    let res;
    try {
        res = await fetch(url, {
            ...init,
            signal: controller.signal,
        });
    }
    catch (err) {
        cleanup();
        throw err;
    }
    if (!res.body || [204, 205, 304].includes(res.status)) {
        cleanup();
        return res;
    }
    // Headers received: reset idle timer and keep both idle timeout + external abort
    // active until the entire response body/stream is consumed or cancelled.
    armIdleTimer();
    const sourceReader = res.body.getReader();
    const wrappedBody = new ReadableStream({
        start(streamController) {
            const onSignalAbort = () => {
                const reason = controller.signal.reason ?? new DOMException('Aborted', 'AbortError');
                cleanup();
                try {
                    streamController.error(reason);
                }
                catch {
                    // Stream may already be closed/errored
                }
                void sourceReader.cancel(reason).catch(() => { });
            };
            if (controller.signal.aborted) {
                onSignalAbort();
                return;
            }
            controller.signal.addEventListener('abort', onSignalAbort, { once: true });
        },
        async pull(streamController) {
            if (controller.signal.aborted) {
                const reason = controller.signal.reason ?? new DOMException('Aborted', 'AbortError');
                cleanup();
                streamController.error(reason);
                return;
            }
            try {
                const { value, done } = await sourceReader.read();
                if (done) {
                    cleanup();
                    streamController.close();
                    return;
                }
                armIdleTimer();
                streamController.enqueue(value);
            }
            catch (err) {
                cleanup();
                if (controller.signal.aborted) {
                    streamController.error(controller.signal.reason ?? err);
                }
                else {
                    streamController.error(err);
                }
            }
        },
        async cancel(reason) {
            cleanup();
            controller.abort(reason ?? new DOMException('Aborted', 'AbortError'));
            try {
                await sourceReader.cancel(reason);
            }
            catch {
                // Ignore cancel failure
            }
        },
    });
    return new Response(wrappedBody, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
    });
}
function normalizeBaseUrl(url) {
    return url.trim().replace(/\/+$/, '');
}
