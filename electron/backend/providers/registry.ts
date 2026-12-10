import fs from 'fs';
import path from 'path';
import type {
  AllowedHostEntry,
  ModelRole,
  ModelsSettingsState,
  PrivacyStatusReport,
  ProviderConfigInput,
  ProviderConfigPublic,
  ProviderType,
  RoleAssignment,
} from '../../../src/types/studio';
import { maskApiKey } from '../secrets';
import { AnthropicProvider } from './anthropic';
import { OllamaProvider } from './ollama';
import { OpenAICompatibleProvider } from './openaiCompatible';
import {
  DEFAULT_COLD_START_TIMEOUT_MS,
  DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_MIN_TIMEOUT_MS,
} from './timeouts';
import {
  isLocalhostUrl,
  isTrustedLanHostUrl,
  normalizeTrustedHostEntry,
  type LLMProvider,
} from './types';

export interface StoredProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  enabled: boolean;
}

export interface StoredModelsConfig {
  localOnly: boolean;
  blockAllNetwork: boolean;
  trustedLanHosts: string[];
  onboardingCompleted: boolean;
  measuredTokensPerSec?: number;
  providers: StoredProviderConfig[];
  roles: Record<ModelRole, RoleAssignment>;
  structuredOutputWarnings?: Record<string, boolean>;
  reasoningWarnings?: Record<string, boolean>;
}

const DEFAULT_MODELS_CONFIG: StoredModelsConfig = {
  localOnly: true,
  blockAllNetwork: false,
  trustedLanHosts: [],
  onboardingCompleted: false,
  providers: [],
  roles: {
    extraction: {
      providerId: '',
      model: '',
      contextLength: 8192,
      maxOutputTokens: DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
      temperature: 0.1,
      requestTimeoutMs: 45000,
      coldStartTimeoutMs: DEFAULT_COLD_START_TIMEOUT_MS,
      minTimeoutMs: DEFAULT_MIN_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_TIMEOUT_MS,
      structuredOutputMode: 'auto',
      keepAlive: '30m',
    },
    verification: {
      providerId: '',
      model: '',
      contextLength: 8192,
      maxOutputTokens: DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
      temperature: 0.1,
      requestTimeoutMs: 45000,
      coldStartTimeoutMs: DEFAULT_COLD_START_TIMEOUT_MS,
      minTimeoutMs: DEFAULT_MIN_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_TIMEOUT_MS,
      structuredOutputMode: 'auto',
      keepAlive: '30m',
    },
    askStory: {
      providerId: '',
      model: '',
      contextLength: 8192,
      maxOutputTokens: 1500,
      temperature: 0.2,
      requestTimeoutMs: 60000,
      coldStartTimeoutMs: DEFAULT_COLD_START_TIMEOUT_MS,
      minTimeoutMs: DEFAULT_MIN_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_TIMEOUT_MS,
      structuredOutputMode: 'auto',
      keepAlive: '30m',
    },
    embeddings: {
      providerId: '',
      model: '',
      contextLength: 8192,
      requestTimeoutMs: 30000,
      coldStartTimeoutMs: DEFAULT_COLD_START_TIMEOUT_MS,
      minTimeoutMs: DEFAULT_MIN_TIMEOUT_MS,
      maxTimeoutMs: DEFAULT_MAX_TIMEOUT_MS,
    },
  },
  structuredOutputWarnings: {},
  reasoningWarnings: {},
};

function normalizeRoleAssignment(
  role: ModelRole,
  raw?: Partial<RoleAssignment>
): RoleAssignment {
  const def = DEFAULT_MODELS_CONFIG.roles[role];
  return {
    providerId: raw?.providerId ?? def.providerId,
    model: raw?.model ?? def.model,
    contextLength: raw?.contextLength ?? def.contextLength ?? 8192,
    maxOutputTokens:
      raw?.maxOutputTokens ??
      def.maxOutputTokens ??
      (role === 'askStory' ? 1500 : DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS),
    temperature: raw?.temperature ?? def.temperature ?? (role === 'askStory' ? 0.2 : 0.1),
    requestTimeoutMs:
      raw?.requestTimeoutMs ??
      def.requestTimeoutMs ??
      (role === 'askStory' ? 60000 : 45000),
    coldStartTimeoutMs:
      raw?.coldStartTimeoutMs ?? def.coldStartTimeoutMs ?? DEFAULT_COLD_START_TIMEOUT_MS,
    minTimeoutMs: raw?.minTimeoutMs ?? def.minTimeoutMs ?? DEFAULT_MIN_TIMEOUT_MS,
    maxTimeoutMs: raw?.maxTimeoutMs ?? def.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS,
    structuredOutputMode: raw?.structuredOutputMode ?? def.structuredOutputMode ?? 'auto',
    keepAlive: raw?.keepAlive ?? def.keepAlive ?? '30m',
  };
}

export function createProviderInstance(
  config: StoredProviderConfig,
  apiKey: string | null | undefined,
  localOnly: boolean,
  options?: {
    trustedLanHosts?: string[];
    promptOnlyModels?: Iterable<string>;
    onStructuredOutputFallback?: (providerId: string, model: string) => void;
    onReasoningDetected?: (providerId: string, model: string) => void;
    onTokensPerSec?: (providerId: string, model: string, tokensPerSec: number) => void;
  }
): LLMProvider {
  if (config.type === 'ollama') {
    return new OllamaProvider({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      localOnly,
      trustedLanHosts: options?.trustedLanHosts,
      onReasoningDetected: options?.onReasoningDetected,
      onTokensPerSec: options?.onTokensPerSec,
    });
  }
  if (config.type === 'anthropic') {
    return new AnthropicProvider({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      apiKey,
      localOnly,
      trustedLanHosts: options?.trustedLanHosts,
    });
  }
  return new OpenAICompatibleProvider({
    id: config.id,
    name: config.name,
    baseUrl: config.baseUrl,
    apiKey,
    localOnly,
    trustedLanHosts: options?.trustedLanHosts,
    promptOnlyModels: options?.promptOnlyModels,
    onStructuredOutputFallback: options?.onStructuredOutputFallback,
    onReasoningDetected: options?.onReasoningDetected,
    onTokensPerSec: options?.onTokensPerSec,
  });
}

export class ModelsConfigStore {
  private readonly filePath: string;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, 'mythos-models.json');
  }

  readConfig(): StoredModelsConfig {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StoredModelsConfig>;
      return {
        localOnly: parsed.localOnly ?? true,
        blockAllNetwork: Boolean(parsed.blockAllNetwork),
        trustedLanHosts: Array.isArray(parsed.trustedLanHosts)
          ? parsed.trustedLanHosts
          : [],
        onboardingCompleted: Boolean(parsed.onboardingCompleted),
        measuredTokensPerSec:
          typeof parsed.measuredTokensPerSec === 'number' &&
          parsed.measuredTokensPerSec > 0
            ? parsed.measuredTokensPerSec
            : undefined,
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        roles: {
          extraction: normalizeRoleAssignment('extraction', parsed.roles?.extraction),
          verification: normalizeRoleAssignment('verification', parsed.roles?.verification),
          askStory: normalizeRoleAssignment('askStory', parsed.roles?.askStory),
          embeddings: normalizeRoleAssignment('embeddings', parsed.roles?.embeddings),
        },
        structuredOutputWarnings: parsed.structuredOutputWarnings || {},
        reasoningWarnings: parsed.reasoningWarnings || {},
      };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_MODELS_CONFIG)) as StoredModelsConfig;
    }
  }

  writeConfig(config: StoredModelsConfig): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  toPublicState(
    config: StoredModelsConfig,
    secretsMap: Record<string, string>,
    keychainAvailable = true
  ): ModelsSettingsState {
    const providers: ProviderConfigPublic[] = config.providers.map((p) => {
      const secret = secretsMap[p.id];
      return {
        id: p.id,
        name: p.name,
        type: p.type,
        baseUrl: p.baseUrl,
        hasApiKey: Boolean(secret),
        maskedApiKey: maskApiKey(secret),
        enabled: p.enabled,
      };
    });
    return {
      localOnly: config.localOnly,
      blockAllNetwork: Boolean(config.blockAllNetwork),
      trustedLanHosts: config.trustedLanHosts || [],
      onboardingCompleted: Boolean(config.onboardingCompleted),
      keychainAvailable,
      providers,
      roles: config.roles,
      structuredOutputWarnings: config.structuredOutputWarnings || {},
      reasoningWarnings: config.reasoningWarnings || {},
      measuredTokensPerSec: config.measuredTokensPerSec,
    };
  }

  setBlockAllNetwork(blockAllNetwork: boolean): StoredModelsConfig {
    const current = this.readConfig();
    current.blockAllNetwork = Boolean(blockAllNetwork);
    this.writeConfig(current);
    return current;
  }

  buildPrivacyReport(config?: StoredModelsConfig): PrivacyStatusReport {
    const cfg = config ?? this.readConfig();
    const blockAllNetwork = Boolean(cfg.blockAllNetwork);

    if (blockAllNetwork) {
      return {
        blockAllNetwork: true,
        localOnly: cfg.localOnly,
        hasCloudProviderAssigned: false,
        allowedHosts: [],
        statement:
          'All network traffic is blocked. Only offline continuity rules, spellcheck, and your local SQLite book files run.',
        telemetryEnabled: false,
      };
    }

    const hostMap = new Map<string, AllowedHostEntry>();
    for (const p of cfg.providers) {
      if (!p.enabled) continue;
      let origin = p.baseUrl;
      try {
        origin = new URL(p.baseUrl).origin;
      } catch {
        origin = p.baseUrl;
      }

      const isLocal = isLocalhostUrl(p.baseUrl);
      const isTrustedLan =
        !isLocal && isTrustedLanHostUrl(p.baseUrl, cfg.trustedLanHosts);
      if (cfg.localOnly && !isLocal && !isTrustedLan) {
        continue;
      }
      const kind: AllowedHostEntry['kind'] = isLocal
        ? 'local'
        : isTrustedLan
          ? 'trusted-lan'
          : 'cloud';

      const existing = hostMap.get(origin);
      if (existing) {
        if (!existing.providerNames.includes(p.name)) {
          existing.providerNames.push(p.name);
        }
      } else {
        hostMap.set(origin, {
          origin,
          kind,
          providerNames: [p.name],
        });
      }
    }

    for (const host of cfg.trustedLanHosts || []) {
      const cleaned = normalizeTrustedHostEntry(host);
      if (!cleaned) continue;
      const origin = `http://${cleaned}`;
      if (!hostMap.has(origin) && !hostMap.has(`https://${cleaned}`)) {
        hostMap.set(origin, {
          origin,
          kind: 'trusted-lan',
          providerNames: ['Trusted LAN allowlist'],
        });
      }
    }

    const assignedProviderIds = new Set(
      (Object.values(cfg.roles) as RoleAssignment[])
        .map((r) => r.providerId)
        .filter(Boolean)
    );
    const hasCloudProviderAssigned = cfg.providers.some((p) => {
      if (!p.enabled || !assignedProviderIds.has(p.id)) return false;
      if (p.type === 'anthropic') return true;
      return (
        !isLocalhostUrl(p.baseUrl) &&
        !isTrustedLanHostUrl(p.baseUrl, cfg.trustedLanHosts)
      );
    });

    return {
      blockAllNetwork: false,
      localOnly: cfg.localOnly,
      hasCloudProviderAssigned,
      allowedHosts: Array.from(hostMap.values()),
      statement:
        'Your writing never leaves your machine unless you assign a cloud provider for a model role. Zero telemetry leaves Mythos.',
      telemetryEnabled: false,
    };
  }

  setTrustedLanHosts(hosts: string[]): StoredModelsConfig {
    const current = this.readConfig();
    const cleaned = Array.from(
      new Set(hosts.map((h) => normalizeTrustedHostEntry(h)).filter(Boolean))
    );
    current.trustedLanHosts = cleaned;
    this.writeConfig(current);
    return current;
  }

  setOnboardingCompleted(completed: boolean): StoredModelsConfig {
    const current = this.readConfig();
    current.onboardingCompleted = completed;
    this.writeConfig(current);
    return current;
  }

  recordMeasuredTokensPerSec(tokPerSec: number): void {
    if (!Number.isFinite(tokPerSec) || tokPerSec <= 0) return;
    const current = this.readConfig();
    const prev = current.measuredTokensPerSec;
    const smoothed =
      typeof prev === 'number' && prev > 0
        ? prev * 0.6 + tokPerSec * 0.4
        : tokPerSec;
    current.measuredTokensPerSec = Number(smoothed.toFixed(1));
    this.writeConfig(current);
  }

  recordReasoningDetected(providerId: string, model: string): void {
    if (!providerId || !model) return;
    const current = this.readConfig();
    const warnings = { ...(current.reasoningWarnings || {}) };
    const key = `${providerId}::${model}`;
    if (warnings[key]) return;
    warnings[key] = true;
    current.reasoningWarnings = warnings;
    this.writeConfig(current);
  }

  getPromptOnlyModelsForProvider(providerId: string): string[] {
    const cfg = this.readConfig();
    const warnings = cfg.structuredOutputWarnings || {};
    const prefix = `${providerId}::`;
    return Object.entries(warnings)
      .filter(([k, val]) => val && k.startsWith(prefix))
      .map(([k]) => k.slice(prefix.length));
  }

  recordStructuredOutputFallback(providerId: string, model: string): void {
    const current = this.readConfig();
    const warnings = { ...(current.structuredOutputWarnings || {}) };
    warnings[`${providerId}::${model}`] = true;
    current.structuredOutputWarnings = warnings;
    this.writeConfig(current);
  }

  upsertProvider(input: ProviderConfigInput): {
    config: StoredModelsConfig;
    savedId: string;
  } {
    const current = this.readConfig();
    const id =
      input.id?.trim() ||
      `prov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const nextEntry: StoredProviderConfig = {
      id,
      name: input.name.trim() || 'Unnamed Provider',
      type: input.type,
      baseUrl: input.baseUrl.trim(),
      enabled: input.enabled ?? true,
    };

    const idx = current.providers.findIndex((p) => p.id === id);
    if (idx >= 0) {
      current.providers[idx] = nextEntry;
    } else {
      current.providers.push(nextEntry);
    }

    this.writeConfig(current);
    return { config: current, savedId: id };
  }

  deleteProvider(providerId: string): StoredModelsConfig {
    const current = this.readConfig();
    current.providers = current.providers.filter((p) => p.id !== providerId);
    const fallbackId = current.providers[0]?.id || '';
    (Object.keys(current.roles) as ModelRole[]).forEach((role) => {
      if (current.roles[role].providerId === providerId) {
        current.roles[role] = {
          providerId: fallbackId,
          model: current.roles[role].model,
        };
      }
    });
    this.writeConfig(current);
    return current;
  }

  setLocalOnly(localOnly: boolean): StoredModelsConfig {
    const current = this.readConfig();
    current.localOnly = localOnly;
    this.writeConfig(current);
    return current;
  }

  assignRole(role: ModelRole, assignment: RoleAssignment): StoredModelsConfig {
    const current = this.readConfig();
    current.roles[role] = normalizeRoleAssignment(role, assignment);
    if (
      assignment.structuredOutputMode === 'strict-schema' &&
      assignment.providerId &&
      assignment.model &&
      current.structuredOutputWarnings
    ) {
      delete current.structuredOutputWarnings[
        `${assignment.providerId}::${assignment.model}`
      ];
    }
    this.writeConfig(current);
    return current;
  }
}
