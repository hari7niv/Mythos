import { z } from 'zod';
import type {
  DetectedLocalProvider,
  ModelInfo,
  ModelRole,
  OnboardingExtractionTestResult,
  RoleAssignment,
  RoleTestResult,
} from '../../../src/types/studio';
import {
  ExtractionOutputSchema,
  isEvidenceGrounded,
} from '../pipeline/extractParagraph';
import { classifyProviderError } from './errors';
import { OllamaProvider } from './ollama';
import { OpenAICompatibleProvider } from './openaiCompatible';
import {
  DEFAULT_COLD_START_TIMEOUT_MS,
  DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
  classifySpeedVerdict,
  isLikelyThinkingModelName,
} from './timeouts';
import { isGlobalNetworkBlocked, isLocalhostUrl, type LLMProvider } from './types';

export const DEFAULT_OLLAMA_LOOPBACK_URL = 'http://127.0.0.1:11434';
export const DEFAULT_LMSTUDIO_LOOPBACK_URL = 'http://127.0.0.1:1234/v1';

export const SAMPLE_ONBOARDING_PARAGRAPH =
  'Mara stepped into the Ashwood Archive with her brass lantern raised, her green eyes scanning the cracked slate floor. Behind her, Captain Rowan adjusted his iron cloak and reminded her that their truce would end at dawn.';

const RolePingSchema = z.object({
  ok: z.boolean(),
});

function isLikelyEmbeddingModel(model: ModelInfo): boolean {
  if (model.type === 'embeddings') return true;
  if (model.type === 'llm' || model.type === 'vlm') return false;
  const id = `${model.id} ${model.name}`.toLowerCase();
  return (
    id.includes('embed') ||
    id.includes('bge-') ||
    id.includes('/bge') ||
    id.includes('e5-') ||
    id.includes('minilm') ||
    id.includes('arctic-embed')
  );
}

export function recommendExtractionModel(models: ModelInfo[]): string | null {
  const candidates = models.filter((m) => !isLikelyEmbeddingModel(m));
  if (candidates.length === 0) return null;

  const preferredPatterns = [
    'qwen2.5',
    'qwen3',
    'llama3.1',
    'llama3.2',
    'llama-3',
    'mistral',
    'gemma3',
    'gemma2',
    'phi4',
    'phi-4',
    'phi3',
    'deepseek',
  ];

  const scored = candidates.map((m, idx) => {
    const lower = `${m.id} ${m.name}`.toLowerCase();
    let score = 0;
    if (m.state === 'loaded') score += 50;
    const matchIndex = preferredPatterns.findIndex((pat) => lower.includes(pat));
    if (matchIndex >= 0) {
      score += 40 - matchIndex;
    }
    if (lower.includes('7b') || lower.includes('8b') || lower.includes('9b')) {
      score += 10;
    } else if (lower.includes('14b') || lower.includes('12b')) {
      score += 6;
    }
    return { model: m, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored[0]?.model.id ?? null;
}

export function recommendEmbeddingModel(models: ModelInfo[]): string | null {
  const candidates = models.filter((m) => isLikelyEmbeddingModel(m));
  if (candidates.length === 0) return null;

  const preferredPatterns = [
    'nomic-embed',
    'mxbai-embed',
    'bge-',
    'snowflake-arctic-embed',
    'text-embedding',
    'all-minilm',
    'embed',
  ];

  const scored = candidates.map((m, idx) => {
    const lower = `${m.id} ${m.name}`.toLowerCase();
    let score = m.type === 'embeddings' ? 30 : 10;
    const matchIndex = preferredPatterns.findIndex((pat) => lower.includes(pat));
    if (matchIndex >= 0) {
      score += 30 - matchIndex;
    }
    return { model: m, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored[0]?.model.id ?? null;
}

export async function detectLocalProviders(options?: {
  ollamaBaseUrl?: string;
  lmStudioBaseUrl?: string;
  timeoutMs?: number;
}): Promise<DetectedLocalProvider[]> {
  if (isGlobalNetworkBlocked()) {
    return [];
  }
  const timeoutMs = options?.timeoutMs ?? 2000;
  const targets: Array<{
    kind: 'ollama' | 'lmstudio';
    name: string;
    baseUrl: string;
  }> = [
    {
      kind: 'ollama',
      name: 'Ollama (Local)',
      baseUrl: options?.ollamaBaseUrl ?? DEFAULT_OLLAMA_LOOPBACK_URL,
    },
    {
      kind: 'lmstudio',
      name: 'LM Studio (Local)',
      baseUrl: options?.lmStudioBaseUrl ?? DEFAULT_LMSTUDIO_LOOPBACK_URL,
    },
  ];

  const results = await Promise.all(
    targets.map(async (target): Promise<DetectedLocalProvider | null> => {
      if (!isLocalhostUrl(target.baseUrl)) {
        return null;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const started = Date.now();

      try {
        const provider: LLMProvider =
          target.kind === 'ollama'
            ? new OllamaProvider({
                id: 'detect-ollama',
                name: target.name,
                baseUrl: target.baseUrl,
                localOnly: true,
              })
            : new OpenAICompatibleProvider({
                id: 'detect-lmstudio',
                name: target.name,
                baseUrl: target.baseUrl,
                localOnly: true,
              });

        const models = await provider.listModels(controller.signal);
        const latencyMs = Date.now() - started;

        return {
          kind: target.kind,
          name: target.name,
          baseUrl: target.baseUrl,
          latencyMs,
          models,
          recommendedExtractionModel: recommendExtractionModel(models),
          recommendedEmbeddingsModel: recommendEmbeddingModel(models),
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })
  );

  return results.filter((item): item is DetectedLocalProvider => item !== null);
}

function findMatchingModel(models: ModelInfo[], targetModel: string): ModelInfo | undefined {
  const norm = targetModel.trim().toLowerCase();
  return models.find((m) => {
    const id = m.id.toLowerCase();
    const name = m.name.toLowerCase();
    return (
      id === norm ||
      name === norm ||
      id.replace(/:latest$/, '') === norm.replace(/:latest$/, '')
    );
  });
}

export async function testRoleAssignment(params: {
  role: ModelRole;
  provider: LLMProvider | null;
  model: string;
  roleConfig?: Partial<RoleAssignment>;
  promptOnlyModels?: string[];
  timeoutMs?: number;
}): Promise<RoleTestResult> {
  const { role, provider, model, roleConfig, promptOnlyModels } = params;
  const timeoutMs = params.timeoutMs ?? roleConfig?.requestTimeoutMs ?? 30_000;
  const started = Date.now();

  if (!provider || !model.trim()) {
    return {
      role,
      ok: false,
      latencyMs: 0,
      message: 'No provider or model is assigned to this role.',
    };
  }

  try {
    let models: ModelInfo[] = [];
    try {
      models = await provider.listModels();
    } catch (err) {
      const info = classifyProviderError({
        err,
        providerId: provider.id,
        providerType: provider.type,
        model,
      });
      return {
        role,
        ok: false,
        latencyMs: Date.now() - started,
        message: `${info.message} ${info.fixSuggestion}`,
        errorInfo: info,
      };
    }

    const matched = findMatchingModel(models, model);
    if (models.length > 0 && !matched && provider.type !== 'anthropic') {
      const info = classifyProviderError({
        err: new Error(`model '${model}' not found`),
        providerId: provider.id,
        providerType: provider.type,
        model,
        statusCode: 404,
      });
      return {
        role,
        ok: false,
        latencyMs: Date.now() - started,
        message: `${info.message} ${info.fixSuggestion}`,
        errorInfo: info,
      };
    }

    const contextLength = roleConfig?.contextLength ?? matched?.loadedContextLength ?? matched?.maxContextLength;
    const loadedContextLength = matched?.loadedContextLength ?? matched?.maxContextLength;

    if (role === 'embeddings') {
      const vectors = await provider.embed(['Mythos continuity health check.'], {
        model,
        timeoutMs,
      });
      const dim = vectors[0]?.length ?? 0;
      if (dim === 0) {
        return {
          role,
          ok: false,
          latencyMs: Date.now() - started,
          contextLength,
          loadedContextLength,
          message: 'Embedding endpoint returned an empty vector.',
        };
      }
      return {
        role,
        ok: true,
        latencyMs: Date.now() - started,
        contextLength,
        loadedContextLength,
        message: `Connected (${dim}d embeddings).`,
      };
    }

    if (role === 'askStory') {
      const reply = await provider.chat(
        [{ role: 'user', content: 'Reply with a single word: OK.' }],
        {
          model,
          temperature: 0,
          maxTokens: 16,
          contextLength,
          timeoutMs,
          keepAlive: roleConfig?.keepAlive,
        }
      );
      return {
        role,
        ok: reply.trim().length > 0,
        latencyMs: Date.now() - started,
        contextLength,
        loadedContextLength,
        message:
          reply.trim().length > 0
            ? 'Connected and responding to chat requests.'
            : 'Model returned an empty response.',
      };
    }

    const mode = roleConfig?.structuredOutputMode ?? 'auto';
    const result = await provider.generateJSON(
      RolePingSchema,
      [
        {
          role: 'system',
          content: 'Return valid JSON matching {"ok": true}.',
        },
        {
          role: 'user',
          content: 'Respond with {"ok": true}.',
        },
      ],
      {
        model,
        temperature: 0,
        maxTokens: 120,
        contextLength,
        timeoutMs,
        structuredOutputMode: mode,
        keepAlive: roleConfig?.keepAlive,
      }
    );

    if (!result) {
      return {
        role,
        ok: false,
        latencyMs: Date.now() - started,
        contextLength,
        loadedContextLength,
        structuredOutputEnforced: false,
        message: 'Model responded, but did not return valid JSON matching the test schema.',
      };
    }

    const structuredOutputEnforced =
      mode !== 'prompt-only' && !promptOnlyModels?.includes(model);

    return {
      role,
      ok: true,
      latencyMs: Date.now() - started,
      contextLength,
      loadedContextLength,
      structuredOutputEnforced,
      message: structuredOutputEnforced
        ? 'Connected with structured JSON output enabled.'
        : 'Connected using prompt-only JSON fallback.',
    };
  } catch (err) {
    const info = classifyProviderError({
      err,
      providerId: provider.id,
      providerType: provider.type,
      model,
    });
    return {
      role,
      ok: false,
      latencyMs: Date.now() - started,
      message: `${info.message} ${info.fixSuggestion}`,
      errorInfo: info,
    };
  }
}

export async function runSampleExtractionTest(params: {
  provider: LLMProvider | null;
  model: string;
  roleConfig?: Partial<RoleAssignment>;
  sampleParagraph?: string;
}): Promise<OnboardingExtractionTestResult> {
  const sampleParagraph = params.sampleParagraph ?? SAMPLE_ONBOARDING_PARAGRAPH;
  const started = Date.now();
  const isReasoningModel = isLikelyThinkingModelName(params.model);
  let detectedTokPerSec: number | undefined;

  if (!params.provider || !params.model.trim()) {
    return {
      ok: false,
      latencyMs: 0,
      sampleParagraph,
      facts: [],
      entities: [],
      error: 'Select a provider and model before testing extraction.',
    };
  }

  try {
    const output = await params.provider.generateJSON(
      ExtractionOutputSchema,
      [
        {
          role: 'system',
          content: [
            'You are a read-only continuity extractor for a fiction manuscript.',
            'Extract entities, facts, events, relationships, and state_changes stated in the paragraph.',
            'Every evidence field MUST be an exact verbatim substring of the paragraph.',
            'Return JSON with keys: entities_mentioned, facts, events, relationships, state_changes.',
          ].join('\n'),
        },
        {
          role: 'user',
          content: `TARGET PARAGRAPH:\n${sampleParagraph}`,
        },
      ],
      {
        model: params.model,
        temperature: params.roleConfig?.temperature ?? 0.1,
        maxTokens:
          params.roleConfig?.maxOutputTokens ?? DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
        contextLength: params.roleConfig?.contextLength ?? 8192,
        timeoutMs:
          params.roleConfig?.coldStartTimeoutMs ?? DEFAULT_COLD_START_TIMEOUT_MS,
        structuredOutputMode: params.roleConfig?.structuredOutputMode ?? 'auto',
        keepAlive: params.roleConfig?.keepAlive,
      }
    );

    const latencyMs = Math.max(1, Date.now() - started);

    if (!output) {
      return {
        ok: false,
        latencyMs,
        sampleParagraph,
        facts: [],
        entities: [],
        error: 'The model did not produce valid extraction JSON after retry.',
      };
    }

    const groundedFacts = output.facts
      .filter((f) => isEvidenceGrounded(sampleParagraph, f.evidence))
      .map((f) => ({
        entity: f.entity,
        attribute: f.attribute,
        value: f.value,
        evidence: f.evidence,
      }));

    const entities = output.entities_mentioned.map((e) => ({
      surface: e.surface,
      category: e.category,
    }));

    const approxOutputTokens = Math.max(12, Math.round(JSON.stringify(output).length / 4));
    detectedTokPerSec = Number(
      (approxOutputTokens / Math.max(latencyMs / 1000, 0.05)).toFixed(1)
    );
    const speed = classifySpeedVerdict({
      tokensPerSec: detectedTokPerSec,
      latencyMs,
    });
    const reasoningWarning =
      isReasoningModel && params.provider.type !== 'ollama'
        ? 'This looks like a reasoning model; it will be slow for extraction'
        : undefined;

    return {
      ok: true,
      latencyMs,
      tokensPerSec: detectedTokPerSec,
      speedVerdict: speed.verdict,
      speedMessage: speed.label,
      recommendedAnalysisMode: speed.recommendedMode,
      isReasoningModel,
      reasoningWarning,
      sampleParagraph,
      facts: groundedFacts,
      entities,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    const info = classifyProviderError({
      err,
      providerId: params.provider.id,
      providerType: params.provider.type,
      model: params.model,
    });
    return {
      ok: false,
      latencyMs,
      sampleParagraph,
      facts: [],
      entities: [],
      error: `${info.message} ${info.fixSuggestion}`,
      errorInfo: info,
    };
  }
}
