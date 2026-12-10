import type { z } from 'zod';
import type {
  ModelInfo,
  OllamaPullProgress,
  ProviderHealth,
} from '../../../src/types/studio';
import { withProviderConcurrencyLock } from './concurrency';
import {
  ProviderClassifiedError,
  classifyProviderError,
  withTransientRetry,
} from './errors';
import {
  createStreamThinkFilter,
  generateValidatedJSON,
  stripThinkingBlocks,
} from './jsonRepair';
import {
  DEFAULT_COLD_START_TIMEOUT_MS,
  DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
  isLikelyThinkingModelName,
} from './timeouts';
import {
  assertEndpointAllowed,
  fetchWithTimeout,
  isLocalhostUrl,
  isTrustedLanHostUrl,
  normalizeBaseUrl,
  type ChatMessage,
  type ChatOptions,
  type EmbedOptions,
  type GenerateOptions,
  type LLMProvider,
} from './types';

function extractContextLengthFromModelInfo(
  info?: Record<string, unknown>
): number | undefined {
  if (!info || typeof info !== 'object') return undefined;
  for (const [k, v] of Object.entries(info)) {
    if (k.endsWith('.context_length') && typeof v === 'number' && v > 0) {
      return v;
    }
  }
  return undefined;
}

export class OllamaProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;
  readonly type = 'ollama' as const;
  readonly baseUrl: string;
  private readonly localOnly: boolean;
  private readonly trustedLanHosts: string[];
  private readonly onReasoningDetected?: (providerId: string, model: string) => void;
  private readonly onTokensPerSec?: (
    providerId: string,
    model: string,
    tokensPerSec: number
  ) => void;
  private supportsThinkFlag = true;

  constructor(params: {
    id: string;
    name: string;
    baseUrl: string;
    localOnly: boolean;
    trustedLanHosts?: string[];
    onReasoningDetected?: (providerId: string, model: string) => void;
    onTokensPerSec?: (providerId: string, model: string, tokensPerSec: number) => void;
  }) {
    this.id = params.id;
    this.name = params.name;
    this.baseUrl = normalizeBaseUrl(params.baseUrl || 'http://127.0.0.1:11434');
    this.localOnly = params.localOnly;
    this.trustedLanHosts = params.trustedLanHosts || [];
    this.onReasoningDetected = params.onReasoningDetected;
    this.onTokensPerSec = params.onTokensPerSec;
  }

  private get isLocal(): boolean {
    return (
      isLocalhostUrl(this.baseUrl) ||
      isTrustedLanHostUrl(this.baseUrl, this.trustedLanHosts)
    );
  }

  private async showModelMeta(
    modelName: string,
    signal?: AbortSignal
  ): Promise<{
    maxContextLength?: number;
    capabilities?: string[];
  }> {
    try {
      const res = await fetchWithTimeout(
        `${this.baseUrl}/api/show`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelName }),
        },
        3000,
        signal
      );
      if (!res.ok) return {};
      const data = (await res.json()) as {
        model_info?: Record<string, unknown>;
        capabilities?: string[];
      };
      return {
        maxContextLength: extractContextLengthFromModelInfo(data.model_info),
        capabilities: Array.isArray(data.capabilities)
          ? data.capabilities
          : undefined,
      };
    } catch {
      return {};
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    assertEndpointAllowed(this.baseUrl, this.localOnly, this.trustedLanHosts);
    let res: Response;
    try {
      res = await fetchWithTimeout(
        `${this.baseUrl}/api/tags`,
        { method: 'GET' },
        8000,
        signal
      );
    } catch (err) {
      throw new ProviderClassifiedError(
        classifyProviderError({
          err,
          providerId: this.id,
          providerType: 'ollama',
        }),
        err
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ProviderClassifiedError(
        classifyProviderError({
          statusCode: res.status,
          responseText: text,
          providerId: this.id,
          providerType: 'ollama',
        })
      );
    }

    const data = (await res.json()) as {
      models?: Array<{ name: string; model?: string }>;
    };
    const rawModels = data.models || [];
    const enriched = await Promise.all(
      rawModels.map(async (m) => {
        const meta = await this.showModelMeta(m.name, signal);
        const lower = m.name.toLowerCase();
        const isEmbed =
          meta.capabilities?.includes('embedding') ||
          (!meta.capabilities?.includes('completion') &&
            lower.includes('embed'));
        const isVision = meta.capabilities?.includes('vision');
        const type: ModelInfo['type'] = isEmbed
          ? 'embeddings'
          : isVision
            ? 'vlm'
            : 'llm';
        return {
          id: m.name,
          name: m.name,
          type,
          state: 'unknown' as const,
          maxContextLength: meta.maxContextLength,
          capabilities: meta.capabilities,
        };
      })
    );
    return enriched;
  }

  async generateJSON<T>(
    schema: z.ZodType<T>,
    messages: ChatMessage[],
    opts?: GenerateOptions
  ): Promise<T | null> {
    assertEndpointAllowed(this.baseUrl, this.localOnly, this.trustedLanHosts);
    const model = opts?.model?.trim();
    if (!model) {
      throw new ProviderClassifiedError({
        kind: 'model-not-found',
        message: 'Choose a model',
        fixSuggestion: 'Select an installed Ollama model in Models settings.',
        transient: false,
        providerId: this.id,
      });
    }

    return withProviderConcurrencyLock(this.id, this.isLocal, () =>
      generateValidatedJSON(
        schema,
        messages,
        async (msgs, jsonSchema, callOpts) => {
          return withTransientRetry(
            async () => {
              const runChatCall = async (includeThink: boolean) => {
                const callStart = Date.now();
                const payload: Record<string, unknown> = {
                  model,
                  messages: msgs,
                  stream: false,
                  keep_alive: callOpts?.keepAlive ?? '30m',
                  options: {
                    num_ctx: callOpts?.contextLength ?? 8192,
                    num_predict:
                      callOpts?.maxTokens ?? DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
                    temperature: callOpts?.temperature ?? 0.1,
                  },
                };
                if (callOpts?.structuredOutputMode !== 'prompt-only') {
                  payload.format = jsonSchema;
                }
                if (includeThink) {
                  payload.think = false;
                }

                let res: Response;
                try {
                  res = await fetchWithTimeout(
                    `${this.baseUrl}/api/chat`,
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(payload),
                    },
                    callOpts?.timeoutMs ?? 45000,
                    callOpts?.signal
                  );
                } catch (err) {
                  throw new ProviderClassifiedError(
                    classifyProviderError({
                      err,
                      providerId: this.id,
                      model,
                      providerType: 'ollama',
                    }),
                    err
                  );
                }

                if (!res.ok) {
                  const errText = await res.text().catch(() => '');
                  if (
                    includeThink &&
                    (res.status === 400 || res.status === 422) &&
                    errText.toLowerCase().includes('think')
                  ) {
                    this.supportsThinkFlag = false;
                    if (isLikelyThinkingModelName(model)) {
                      this.onReasoningDetected?.(this.id, model);
                    }
                    return null;
                  }
                  throw new ProviderClassifiedError(
                    classifyProviderError({
                      statusCode: res.status,
                      responseText: errText,
                      providerId: this.id,
                      model,
                      providerType: 'ollama',
                    })
                  );
                }

                const data = (await res.json()) as {
                  message?: { content?: string; reasoning?: string; thinking?: string };
                  response?: string;
                  eval_count?: number;
                  eval_duration?: number;
                };
                const rawContent = data.message?.content ?? data.response ?? '';
                const hasReasoning =
                  Boolean(data.message?.reasoning?.trim()) ||
                  Boolean(data.message?.thinking?.trim()) ||
                  /<(?:think|thought)>/i.test(rawContent);
                if (hasReasoning && !this.supportsThinkFlag) {
                  this.onReasoningDetected?.(this.id, model);
                }
                const elapsedMs = Math.max(1, Date.now() - callStart);
                const approxTok =
                  typeof data.eval_count === 'number' && data.eval_count > 0
                    ? data.eval_count
                    : Math.max(8, Math.round(rawContent.length / 4));
                const durSec =
                  typeof data.eval_duration === 'number' && data.eval_duration > 0
                    ? data.eval_duration / 1e9
                    : Math.max(elapsedMs / 1000, 0.05);
                const tokPerSec = Number((approxTok / Math.max(durSec, 0.05)).toFixed(1));
                if (Number.isFinite(tokPerSec) && tokPerSec > 0) {
                  this.onTokensPerSec?.(this.id, model, tokPerSec);
                }
                return stripThinkingBlocks(rawContent);
              };

              const first = await runChatCall(this.supportsThinkFlag);
              if (first !== null) return first;
              const retryNoThink = await runChatCall(false);
              return retryNoThink ?? '';
            },
            { signal: callOpts?.signal }
          );
        },
        opts
      )
    );
  }

  async chat(
    messages: ChatMessage[],
    opts?: ChatOptions,
    onToken?: (token: string) => void
  ): Promise<string> {
    assertEndpointAllowed(this.baseUrl, this.localOnly, this.trustedLanHosts);
    const model = opts?.model?.trim();
    if (!model) {
      throw new ProviderClassifiedError({
        kind: 'model-not-found',
        message: 'Choose a model',
        fixSuggestion: 'Select an installed Ollama model in Models settings.',
        transient: false,
        providerId: this.id,
      });
    }

    const streaming = Boolean(onToken);

    return withProviderConcurrencyLock(this.id, this.isLocal, async () => {
      const sendChat = async (includeThink: boolean): Promise<Response | null> => {
        const payload: Record<string, unknown> = {
          model,
          messages,
          stream: streaming,
          keep_alive: opts?.keepAlive ?? '30m',
          options: {
            num_ctx: opts?.contextLength ?? 8192,
            num_predict: opts?.maxTokens ?? 1500,
            temperature: opts?.temperature ?? 0.2,
          },
        };
        if (includeThink) {
          payload.think = false;
        }

        let res: Response;
        try {
          res = await fetchWithTimeout(
            `${this.baseUrl}/api/chat`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            },
            opts?.timeoutMs ?? 60000,
            opts?.signal
          );
        } catch (err) {
          throw new ProviderClassifiedError(
            classifyProviderError({
              err,
              providerId: this.id,
              model,
              providerType: 'ollama',
            }),
            err
          );
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          if (
            includeThink &&
            (res.status === 400 || res.status === 422) &&
            errText.toLowerCase().includes('think')
          ) {
            this.supportsThinkFlag = false;
            return null;
          }
          throw new ProviderClassifiedError(
            classifyProviderError({
              statusCode: res.status,
              responseText: errText,
              providerId: this.id,
              model,
              providerType: 'ollama',
            })
          );
        }
        return res;
      };

      let res = await withTransientRetry(
        async () => {
          const attempt = await sendChat(this.supportsThinkFlag);
          if (attempt) return attempt;
          const noThink = await sendChat(false);
          if (!noThink) {
            throw new Error('Ollama /api/chat failed');
          }
          return noThink;
        },
        { signal: opts?.signal }
      );

      if (!streaming || !res.body) {
        const data = (await res.json()) as { message?: { content?: string } };
        return stripThinkingBlocks(data.message?.content || '');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const thinkFilter = createStreamThinkFilter();
      let fullText = '';
      let buffer = '';

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let chunk: { message?: { content?: string }; done?: boolean };
            try {
              chunk = JSON.parse(trimmed) as {
                message?: { content?: string };
                done?: boolean;
              };
            } catch {
              continue;
            }
            const rawToken = chunk.message?.content || '';
            if (rawToken) {
              const visible = thinkFilter.push(rawToken);
              if (visible) {
                fullText += visible;
                onToken?.(visible);
              }
            }
          }
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw err;
        }
        throw new ProviderClassifiedError(
          classifyProviderError({
            err,
            providerId: this.id,
            model,
            providerType: 'ollama',
          }),
          err
        );
      }

      const tail = thinkFilter.flush();
      if (tail) {
        fullText += tail;
        onToken?.(tail);
      }

      return fullText;
    });
  }

  async embed(texts: string[], opts?: EmbedOptions): Promise<number[][]> {
    assertEndpointAllowed(this.baseUrl, this.localOnly, this.trustedLanHosts);
    if (texts.length === 0) return [];

    const model = opts?.model?.trim();
    if (!model) {
      throw new ProviderClassifiedError({
        kind: 'model-not-found',
        message: 'Choose a model',
        fixSuggestion: 'Select an embedding model in Models settings.',
        transient: false,
        providerId: this.id,
      });
    }

    return withProviderConcurrencyLock(this.id, this.isLocal, async () => {
      let res: Response;
      try {
        res = await fetchWithTimeout(
          `${this.baseUrl}/api/embed`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, input: texts }),
          },
          opts?.timeoutMs ?? 30000,
          opts?.signal
        );
      } catch (err) {
        throw new ProviderClassifiedError(
          classifyProviderError({
            err,
            providerId: this.id,
            model,
            providerType: 'ollama',
          }),
          err
        );
      }

      if (res.ok) {
        const data = (await res.json()) as { embeddings?: number[][] };
        if (Array.isArray(data.embeddings)) {
          return data.embeddings;
        }
      }

      if (res.status !== 404) {
        const errText = await res.text().catch(() => '');
        throw new ProviderClassifiedError(
          classifyProviderError({
            statusCode: res.status,
            responseText: errText,
            providerId: this.id,
            model,
            providerType: 'ollama',
          })
        );
      }

      // Fallback for older Ollama versions using /api/embeddings
      const vectors: number[][] = [];
      for (const text of texts) {
        const singleRes = await fetchWithTimeout(
          `${this.baseUrl}/api/embeddings`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt: text }),
          },
          opts?.timeoutMs ?? 30000,
          opts?.signal
        );
        if (!singleRes.ok) {
          const errText = await singleRes.text().catch(() => '');
          throw new ProviderClassifiedError(
            classifyProviderError({
              statusCode: singleRes.status,
              responseText: errText,
              providerId: this.id,
              model,
              providerType: 'ollama',
            })
          );
        }
        const singleData = (await singleRes.json()) as { embedding?: number[] };
        vectors.push(singleData.embedding || []);
      }
      return vectors;
    });
  }

  async pullModel(
    model: string,
    onProgress?: (progress: OllamaPullProgress) => void,
    signal?: AbortSignal
  ): Promise<void> {
    assertEndpointAllowed(this.baseUrl, this.localOnly, this.trustedLanHosts);
    const res = await fetchWithTimeout(
      `${this.baseUrl}/api/pull`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: model, stream: true }),
      },
      60000,
      signal
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        errText.trim() || `Ollama /api/pull failed with ${res.status}`
      );
    }

    if (!res.body) {
      onProgress?.({
        providerId: this.id,
        model,
        status: 'success',
        percent: 100,
        done: true,
      });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        let item: {
          status?: string;
          completed?: number;
          total?: number;
          error?: string;
        } | null = null;
        try {
          item = JSON.parse(trimmed);
        } catch {
          // Only ignore malformed partial NDJSON line; never swallow item.error
          continue;
        }
        if (!item) continue;
        if (item.error) {
          throw new Error(item.error);
        }
        const percent =
          item.total && item.total > 0 && item.completed !== undefined
            ? Math.min(100, Math.round((item.completed / item.total) * 100))
            : item.status === 'success'
              ? 100
              : undefined;
        onProgress?.({
          providerId: this.id,
          model,
          status: item.status || 'pulling',
          completed: item.completed,
          total: item.total,
          percent,
          done: item.status === 'success',
        });
      }
    }

    if (buffer.trim()) {
      let item: { status?: string; error?: string } | null = null;
      try {
        item = JSON.parse(buffer.trim());
      } catch {
        item = null;
      }
      if (item?.error) {
        throw new Error(item.error);
      }
    }

    onProgress?.({
      providerId: this.id,
      model,
      status: 'success',
      percent: 100,
      done: true,
    });
  }

  async warmupModel(
    model: string,
    opts?: {
      contextLength?: number;
      keepAlive?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    }
  ): Promise<{ ok: boolean; latencyMs: number; tokensPerSec?: number }> {
    assertEndpointAllowed(this.baseUrl, this.localOnly, this.trustedLanHosts);
    const cleanModel = model.trim();
    if (!cleanModel) {
      throw new ProviderClassifiedError({
        kind: 'model-not-found',
        message: 'Choose a model',
        fixSuggestion: 'Select an installed Ollama model in Models settings.',
        transient: false,
        providerId: this.id,
      });
    }

    const started = Date.now();
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_COLD_START_TIMEOUT_MS;

    const sendPing = async (includeThink: boolean): Promise<Response | null> => {
      const payload: Record<string, unknown> = {
        model: cleanModel,
        messages: [{ role: 'user', content: 'Respond with OK.' }],
        stream: false,
        keep_alive: opts?.keepAlive ?? '30m',
        options: {
          num_ctx: opts?.contextLength ?? 8192,
          num_predict: 8,
          temperature: 0,
        },
      };
      if (includeThink) {
        payload.think = false;
      }

      let res: Response;
      try {
        res = await fetchWithTimeout(
          `${this.baseUrl}/api/chat`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          timeoutMs,
          opts?.signal
        );
      } catch (err) {
        throw new ProviderClassifiedError(
          classifyProviderError({
            err,
            providerId: this.id,
            model: cleanModel,
            providerType: 'ollama',
          }),
          err
        );
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (
          includeThink &&
          (res.status === 400 || res.status === 422) &&
          errText.toLowerCase().includes('think')
        ) {
          this.supportsThinkFlag = false;
          if (isLikelyThinkingModelName(cleanModel)) {
            this.onReasoningDetected?.(this.id, cleanModel);
          }
          return null;
        }
        throw new ProviderClassifiedError(
          classifyProviderError({
            statusCode: res.status,
            responseText: errText,
            providerId: this.id,
            model: cleanModel,
            providerType: 'ollama',
          })
        );
      }
      return res;
    };

    return withProviderConcurrencyLock(this.id, this.isLocal, async () => {
      const first = await sendPing(this.supportsThinkFlag);
      const res = first ?? (await sendPing(false));
      const data = res
        ? ((await res.json().catch(() => ({}))) as {
            message?: { content?: string; reasoning?: string; thinking?: string };
            eval_count?: number;
            eval_duration?: number;
          })
        : {};
      if (
        (data.message?.reasoning?.trim() ||
          data.message?.thinking?.trim() ||
          /<(?:think|thought)>/i.test(data.message?.content || '')) &&
        !this.supportsThinkFlag
      ) {
        this.onReasoningDetected?.(this.id, cleanModel);
      }
      const latencyMs = Math.max(1, Date.now() - started);
      let tokensPerSec: number | undefined;
      if (
        typeof data.eval_count === 'number' &&
        data.eval_count > 0 &&
        typeof data.eval_duration === 'number' &&
        data.eval_duration > 0
      ) {
        tokensPerSec = Number(
          (data.eval_count / Math.max(data.eval_duration / 1e9, 0.01)).toFixed(1)
        );
        this.onTokensPerSec?.(this.id, cleanModel, tokensPerSec);
      }
      return { ok: true, latencyMs, tokensPerSec };
    });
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
      const info = classifyProviderError({
        err,
        providerId: this.id,
        providerType: 'ollama',
      });
      return {
        ok: false,
        providerId: this.id,
        latencyMs: Date.now() - start,
        error: info.message,
        errorInfo: info,
        checkedAt: new Date().toISOString(),
      };
    }
  }
}
