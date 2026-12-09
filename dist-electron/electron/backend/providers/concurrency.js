"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withProviderConcurrencyLock = withProviderConcurrencyLock;
const providerQueues = new Map();
/**
 * Enforces concurrency = 1 per local provider so Ollama / LM Studio instances
 * never get saturated by simultaneous background extraction, summary, and Ask calls.
 */
function withProviderConcurrencyLock(providerId, limitToOne, fn) {
    if (!limitToOne) {
        return fn();
    }
    const prev = providerQueues.get(providerId) || Promise.resolve();
    const next = prev.catch(() => undefined).then(() => fn());
    const tail = next.then(() => undefined, () => undefined);
    providerQueues.set(providerId, tail);
    return next.finally(() => {
        if (providerQueues.get(providerId) === tail) {
            providerQueues.delete(providerId);
        }
    });
}
