import type { z } from 'zod';
import type { ModelInfo, ProviderHealth } from '../../../src/types/studio';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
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
}

export class LocalOnlyBlockedError extends Error {
  constructor(host: string) {
    super(`Blocked by Local-Only mode: "${host}" is not a localhost endpoint.`);
    this.name = 'LocalOnlyBlockedError';
  }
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

export function getHostFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl;
  }
}

export function assertEndpointAllowed(baseUrl: string, localOnly: boolean): void {
  if (localOnly && !isLocalhostUrl(baseUrl)) {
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
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}
