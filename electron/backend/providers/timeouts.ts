import type {
  AnalysisMode,
  ModelSpeedVerdict,
  ProviderErrorKind,
  RoleAssignment,
} from '../../../src/types/studio';

export const DEFAULT_COLD_START_TIMEOUT_MS = 180_000;
export const DEFAULT_MIN_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_TIMEOUT_MS = 180_000;
export const DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS = 800;

export function isLikelyThinkingModelName(model?: string | null): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return false;
  return /(?:^|[/:-])(qwen3|deepseek[-_]?r1|deepseek[-_]?reasoner|qwq|o1|o3|o4[-_]?mini)(?:$|[/:-])|thinking|reasoner|[-_]r1(?:$|[-:_])/.test(
    m
  );
}

export function computeAdaptiveTimeoutMs(params: {
  isColdStart?: boolean;
  estimatedPromptTokens?: number;
  estimatedOutputTokens?: number;
  measuredTokensPerSec?: number | null;
  coldStartTimeoutMs?: number;
  minTimeoutMs?: number;
  maxTimeoutMs?: number;
  fallbackTimeoutMs?: number;
}): number {
  const coldStartMs = Math.max(
    5_000,
    params.coldStartTimeoutMs ?? DEFAULT_COLD_START_TIMEOUT_MS
  );
  if (params.isColdStart) {
    return coldStartMs;
  }

  const minMs = Math.max(2_000, params.minTimeoutMs ?? DEFAULT_MIN_TIMEOUT_MS);
  const maxMs = Math.max(minMs, params.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS);
  const tokPerSec = params.measuredTokensPerSec;

  if (!tokPerSec || !Number.isFinite(tokPerSec) || tokPerSec <= 0) {
    const base = params.fallbackTimeoutMs ?? Math.min(coldStartMs, 90_000);
    return Math.max(minMs, Math.min(maxMs, base));
  }

  const promptTokens = Math.max(0, params.estimatedPromptTokens ?? 500);
  const outputTokens = Math.max(
    1,
    params.estimatedOutputTokens ?? DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS
  );

  // Prompt eval is typically much faster than token generation (~4x, min 20 tok/s)
  const promptEvalSec = promptTokens / Math.max(tokPerSec * 4, 20);
  const genSec = outputTokens / tokPerSec;
  const expectedMs = (promptEvalSec + genSec) * 1000;
  const targetMs = Math.round(expectedMs * 3);

  return Math.max(minMs, Math.min(maxMs, targetMs));
}

export function resolveRoleTimeoutMs(params: {
  roleConfig?: Partial<RoleAssignment>;
  isColdStart?: boolean;
  estimatedPromptTokens?: number;
  estimatedOutputTokens?: number;
  measuredTokensPerSec?: number | null;
}): number {
  return computeAdaptiveTimeoutMs({
    isColdStart: params.isColdStart,
    estimatedPromptTokens: params.estimatedPromptTokens,
    estimatedOutputTokens:
      params.estimatedOutputTokens ??
      params.roleConfig?.maxOutputTokens ??
      DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
    measuredTokensPerSec: params.measuredTokensPerSec,
    coldStartTimeoutMs: params.roleConfig?.coldStartTimeoutMs,
    minTimeoutMs: params.roleConfig?.minTimeoutMs,
    maxTimeoutMs: params.roleConfig?.maxTimeoutMs,
    fallbackTimeoutMs: params.roleConfig?.requestTimeoutMs,
  });
}

export function classifySpeedVerdict(params: {
  tokensPerSec?: number | null;
  latencyMs: number;
}): {
  verdict: ModelSpeedVerdict;
  label: string;
  recommendedMode: AnalysisMode;
} {
  const tps = params.tokensPerSec ?? 0;
  const ms = params.latencyMs;

  if (tps >= 12 && ms <= 10_000) {
    return {
      verdict: 'fast',
      label: 'Fast enough for live analysis',
      recommendedMode: 'live',
    };
  }
  if (tps >= 4 && ms <= 25_000) {
    return {
      verdict: 'background',
      label: 'Works, but use background mode',
      recommendedMode: 'live',
    };
  }
  return {
    verdict: 'too-slow',
    label: 'Too slow - try a smaller model',
    recommendedMode: 'on-chapter-save',
  };
}

export function formatReadableErrorReason(
  kind?: ProviderErrorKind | string | null,
  rawMessage?: string | null
): string {
  switch (kind) {
    case 'timeout':
      return 'Timed out';
    case 'model-not-found':
      return 'Model not found';
    case 'server-not-running':
      return 'Server not running';
    case 'invalid-output':
    case 'unsupported-structured-output':
      return 'Output invalid';
    case 'context-overflow':
      return 'Context too large';
    case 'model-not-loaded':
      return 'Model not loaded';
    default: {
      const lower = (rawMessage || '').toLowerCase();
      if (lower.includes('timed out') || lower.includes('timeout')) return 'Timed out';
      if (lower.includes('not loaded')) return 'Model not loaded';
      if (lower.includes('not found') || lower.includes('choose a model')) {
        return 'Model not found';
      }
      if (
        lower.includes('econnrefused') ||
        lower.includes('not reachable') ||
        lower.includes('not running') ||
        lower.includes('fetch failed')
      ) {
        return 'Server not running';
      }
      if (lower.includes('context') || lower.includes('too many tokens')) {
        return 'Context too large';
      }
      if (lower.includes('json') || lower.includes('schema') || lower.includes('invalid output')) {
        return 'Output invalid';
      }
      return rawMessage?.trim() || 'Analysis failed';
    }
  }
}
