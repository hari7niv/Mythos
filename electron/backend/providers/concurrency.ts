const providerQueues = new Map<string, Promise<unknown>>();

/**
 * Enforces concurrency = 1 per local provider so Ollama / LM Studio instances
 * never get saturated by simultaneous background extraction, summary, and Ask calls.
 */
export function withProviderConcurrencyLock<T>(
  providerId: string,
  limitToOne: boolean,
  fn: () => Promise<T>
): Promise<T> {
  if (!limitToOne) {
    return fn();
  }

  const prev = providerQueues.get(providerId) || Promise.resolve();
  const next = prev.catch(() => undefined).then(() => fn());

  const tail = next.then(
    () => undefined,
    () => undefined
  );
  providerQueues.set(providerId, tail);

  return next.finally(() => {
    if (providerQueues.get(providerId) === tail) {
      providerQueues.delete(providerId);
    }
  });
}
