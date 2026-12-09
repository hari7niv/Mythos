import fs from 'fs';
import path from 'path';
import type {
  ModelRole,
  ModelsSettingsState,
  ProviderConfigInput,
  ProviderConfigPublic,
  ProviderType,
  RoleAssignment,
} from '../../../src/types/studio';
import { maskApiKey } from '../secrets';
import { AnthropicProvider } from './anthropic';
import { OllamaProvider } from './ollama';
import { OpenAICompatibleProvider } from './openaiCompatible';
import { normalizeTrustedHostEntry, type LLMProvider } from './types';

export interface StoredProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  enabled: boolean;
}

export interface StoredModelsConfig {
  localOnly: boolean;
  trustedLanHosts: string[];
  onboardingCompleted: boolean;
  providers: StoredProviderConfig[];
  roles: Record<ModelRole, RoleAssignment>;
  structuredOutputWarnings?: Record<string, boolean>;
}

const DEFAULT_MODELS_CONFIG: StoredModelsConfig = {
  localOnly: true,
  trustedLanHosts: [],
  onboardingCompleted: false,
  providers: [],
  roles: {
    extraction: {
      providerId: '',
      model: '',
      contextLength: 8192,
      maxOutputTokens: 1500,
      temperature: 0.1,
      requestTimeoutMs: 45000,
      structuredOutputMode: 'auto',
      keepAlive: '30m',
    },
    verification: {
      providerId: '',
      model: '',
      contextLength: 8192,
      maxOutputTokens: 1500,
      temperature: 0.1,
      requestTimeoutMs: 45000,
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
      structuredOutputMode: 'auto',
      keepAlive: '30m',
    },
    embeddings: {
      providerId: '',
      model: '',
      contextLength: 8192,
      requestTimeoutMs: 30000,
    },
  },
  structuredOutputWarnings: {},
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
    maxOutputTokens: raw?.maxOutputTokens ?? def.maxOutputTokens ?? 1500,
    temperature: raw?.temperature ?? def.temperature ?? (role === 'askStory' ? 0.2 : 0.1),
    requestTimeoutMs:
      raw?.requestTimeoutMs ??
      def.requestTimeoutMs ??
      (role === 'askStory' ? 60000 : 45000),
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
  }
): LLMProvider {
  if (config.type === 'ollama') {
    return new OllamaProvider({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      localOnly,
      trustedLanHosts: options?.trustedLanHosts,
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
        trustedLanHosts: Array.isArray(parsed.trustedLanHosts)
          ? parsed.trustedLanHosts
          : [],
        onboardingCompleted: Boolean(parsed.onboardingCompleted),
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        roles: {
          extraction: normalizeRoleAssignment('extraction', parsed.roles?.extraction),
          verification: normalizeRoleAssignment('verification', parsed.roles?.verification),
          askStory: normalizeRoleAssignment('askStory', parsed.roles?.askStory),
          embeddings: normalizeRoleAssignment('embeddings', parsed.roles?.embeddings),
        },
        structuredOutputWarnings: parsed.structuredOutputWarnings || {},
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
      trustedLanHosts: config.trustedLanHosts || [],
      onboardingCompleted: Boolean(config.onboardingCompleted),
      keychainAvailable,
      providers,
      roles: config.roles,
      structuredOutputWarnings: config.structuredOutputWarnings || {},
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
