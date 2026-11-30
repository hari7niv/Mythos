import type { z } from 'zod';
import type { ModelInfo, ProviderHealth } from '../../../src/types/studio';
import { generateValidatedJSON } from './jsonRepair';
import {
  assertEndpointAllowed,
  fetchWithTimeout,
  normalizeBaseUrl,
  type ChatMessage,
  type ChatOptions,
  type EmbedOptions,
  type GenerateOptions,
  type LLMProvider,
} from './types';

export class OpenAICompatibleProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;
  readonly type = 'openai-compatible' as const;
  readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly localOnly: boolean;

  constructor(params: {
    id: string;
    name: string;
    baseUrl: string;
    apiKey?: string | null;
    localOnly: boolean;
  }) {
    this.id = params.id;
    this.name = params.name;
    this.baseUrl = normalizeBaseUrl(params.baseUrl || 'http://127.0.0.1:1234/v1');
    this.apiKey = params.apiKey || null;
    this.localOnly = params.localOnly;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      h['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return h;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    assertEndpointAllowed(this.baseUrl, this.localOnly);
    const res = await fetchWithTimeout(
      `${this.baseUrl}/models`,
      { method: 'GET', headers: this.headers() },
      8000,
      signal
    );
    if (!res.ok) {
      throw new Error(`Endpoint returned ${res.status} on /models`);
    }
    const data = (await res.json()) as {
      data?: Array<{ id: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    if (Array.isArray(data.data)) {
      return data.data.map((m) => ({ id: m.id, name: m.id }));
    }
    return (data.models || []).map((m) => ({
      id: m.id || m.name || 'default',
      name: m.name || m.id || 'default',
    }));
  }

  async generateJSON<T>(
    schema: z.ZodType<T>,
    messages: ChatMessage[],
    opts?: GenerateOptions
  ): Promise<T | null> {
    assertEndpointAllowed(this.baseUrl, this.localOnly);
    return generateValidatedJSON(
      schema,
      messages,
      async (msgs, jsonSchema, callOpts) => {
        const body = {
          model: callOpts?.model || 'local-model',
          messages: msgs,
          temperature: callOpts?.temperature ?? 0.1,
          max_tokens: callOpts?.maxTokens ?? 1500,
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'structured_output',
              strict: true,
              schema: jsonSchema,
            },
          },
        };

        let res = await fetchWithTimeout(
          `${this.baseUrl}/chat/completions`,
          {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify(body),
          },
          callOpts?.timeoutMs ?? 45000,
          callOpts?.signal
        );

        // Fallback if server doesn't support response_format json_schema
        if (res.status === 400 || res.status === 422) {
          res = await fetchWithTimeout(
            `${this.baseUrl}/chat/completions`,
            {
              method: 'POST',
              headers: this.headers(),
              body: JSON.stringify({
                model: callOpts?.model || 'local-model',
                messages: msgs,
                temperature: callOpts?.temperature ?? 0.1,
                max_tokens: callOpts?.maxTokens ?? 1500,
              }),
            },
            callOpts?.timeoutMs ?? 45000,
            callOpts?.signal
          );
        }

        if (!res.ok) {
          throw new Error(`/chat/completions failed with ${res.status}`);
        }
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return data.choices?.[0]?.message?.content ?? '';
      },
      opts
    );
  }

  async chat(
    messages: ChatMessage[],
    opts?: ChatOptions,
    onToken?: (token: string) => void
  ): Promise<string> {
    assertEndpointAllowed(this.baseUrl, this.localOnly);
    const streaming = Boolean(onToken);

    const res = await fetchWithTimeout(
      `${this.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: opts?.model || 'local-model',
          messages,
          temperature: opts?.temperature ?? 0.2,
          max_tokens: opts?.maxTokens ?? 1500,
          stream: streaming,
        }),
      },
      opts?.timeoutMs ?? 60000,
      opts?.signal
    );

    if (!res.ok) {
      throw new Error(`/chat/completions failed with ${res.status}`);
    }

    if (!streaming || !res.body) {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content || '';
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullText = '';
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const token = parsed.choices?.[0]?.delta?.content || '';
          if (token) {
            fullText += token;
            onToken?.(token);
          }
        } catch {
          // Ignore partial SSE chunk
        }
      }
    }

    return fullText;
  }

  async embed(texts: string[], opts?: EmbedOptions): Promise<number[][]> {
    assertEndpointAllowed(this.baseUrl, this.localOnly);
    if (texts.length === 0) return [];

    const res = await fetchWithTimeout(
      `${this.baseUrl}/embeddings`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: opts?.model || 'text-embedding-3-small',
          input: texts,
        }),
      },
      opts?.timeoutMs ?? 30000,
      opts?.signal
    );
    if (!res.ok) {
      throw new Error(`/embeddings failed with ${res.status}`);
    }
    const data = (await res.json()) as {
      data?: Array<{ embedding: number[]; index?: number }>;
    };
    return (data.data || [])
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => d.embedding);
  }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const start = Date.now();
    try {
      const models = await this.listModels(signal);
      return {
        ok: true,
        providerId: this.id,
        latencyMs: Date.now() - start,
        modelsCount: models.length,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        providerId: this.id,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      };
    }
  }
}
