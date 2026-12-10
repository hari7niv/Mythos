import type { z } from 'zod';
import type {
  ModelInfo,
  ProviderHealth,
  StructuredOutputMode,
} from '../../../src/types/studio';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  contextLength?: number;
  timeoutMs?: number;
  structuredOutputMode?: StructuredOutputMode;
  keepAlive?: string;
  signal?: AbortSignal;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  contextLength?: number;
  timeoutMs?: number;
  keepAlive?: string;
  signal?: AbortSignal;
}

export interface EmbedOptions {
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LLMProvider {
  readonly id: string;
  readonly name: string;
  readonly type: 'ollama' | 'openai-compatible' | 'anthropic';
  readonly baseUrl: string;

  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  generateJSON<T>(
    schema: z.ZodType<T>,
    messages: ChatMessage[],
    opts?: GenerateOptions
  ): Promise<T | null>;
  chat(
    messages: ChatMessage[],
    opts?: ChatOptions,
    onToken?: (token: string) => void
  ): Promise<string>;
  embed(texts: string[], opts?: EmbedOptions): Promise<number[][]>;
  health(signal?: AbortSignal): Promise<ProviderHealth>;
  warmupModel?: (
    model: string,
    opts?: {
      contextLength?: number;
      keepAlive?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    }
  ) => Promise<{ ok: boolean; latencyMs: number; tokensPerSec?: number }>;
  checkModelLoadedState?: (
    model: string,
    signal?: AbortSignal
  ) => Promise<'loaded' | 'not-loaded' | 'unknown'>;
}

export class LocalOnlyBlockedError extends Error {
  constructor(host: string) {
    super(
      `Blocked by Local-only mode: "${host}" is not localhost or a trusted LAN host.`
    );
    this.name = 'LocalOnlyBlockedError';
  }
}

export class NetworkBlockedError extends Error {
  constructor() {
    super(
      'All network requests are disabled ("Block all network" is enabled in Privacy settings).'
    );
    this.name = 'NetworkBlockedError';
  }
}

let globalNetworkBlocked = false;

export function setGlobalNetworkBlocked(blocked: boolean): void {
  globalNetworkBlocked = Boolean(blocked);
}

export function isGlobalNetworkBlocked(): boolean {
  return globalNetworkBlocked;
}

export function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]'
    );
  } catch {
    return false;
  }
}

export function normalizeTrustedHostEntry(entry: string): string {
  return entry
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

export function isTrustedLanHostUrl(
  rawUrl: string,
  trustedLanHosts: string[] = []
): boolean {
  if (!trustedLanHosts || trustedLanHosts.length === 0) return false;
  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase();
    const host = parsed.host.toLowerCase();
    return trustedLanHosts.some((raw) => {
      const entry = normalizeTrustedHostEntry(raw);
      return Boolean(entry) && (entry === host || entry === hostname);
    });
  } catch {
    return false;
  }
}

export function getHostFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl;
  }
}

export function assertEndpointAllowed(
  baseUrl: string,
  localOnly: boolean,
  trustedLanHosts: string[] = []
): void {
  if (globalNetworkBlocked) {
    throw new NetworkBlockedError();
  }
  if (
    localOnly &&
    !isLocalhostUrl(baseUrl) &&
    !isTrustedLanHostUrl(baseUrl, trustedLanHosts)
  ) {
    throw new LocalOnlyBlockedError(getHostFromUrl(baseUrl));
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 30000,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw externalSignal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;

  const cleanup = () => {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    externalSignal?.removeEventListener('abort', onExternalAbort);
  };

  const armIdleTimer = () => {
    if (timer) clearTimeout(timer);
    if (settled || timeoutMs <= 0) return;
    timer = setTimeout(() => {
      const err = new DOMException(
        `Request timed out after ${timeoutMs}ms of inactivity`,
        'TimeoutError'
      );
      controller.abort(err);
      cleanup();
    }, timeoutMs);
  };

  const onExternalAbort = () => {
    controller.abort(
      externalSignal?.reason ?? new DOMException('Aborted', 'AbortError')
    );
    cleanup();
  };

  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  armIdleTimer();

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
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

  const wrappedBody = new ReadableStream<Uint8Array>({
    start(streamController) {
      const onSignalAbort = () => {
        const reason =
          controller.signal.reason ?? new DOMException('Aborted', 'AbortError');
        cleanup();
        try {
          streamController.error(reason);
        } catch {
          // Stream may already be closed/errored
        }
        void sourceReader.cancel(reason).catch(() => {});
      };

      if (controller.signal.aborted) {
        onSignalAbort();
        return;
      }
      controller.signal.addEventListener('abort', onSignalAbort, { once: true });
    },
    async pull(streamController) {
      if (controller.signal.aborted) {
        const reason =
          controller.signal.reason ?? new DOMException('Aborted', 'AbortError');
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
      } catch (err) {
        cleanup();
        if (controller.signal.aborted) {
          streamController.error(controller.signal.reason ?? err);
        } else {
          streamController.error(err);
        }
      }
    },
    async cancel(reason) {
      cleanup();
      controller.abort(reason ?? new DOMException('Aborted', 'AbortError'));
      try {
        await sourceReader.cancel(reason);
      } catch {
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

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}
