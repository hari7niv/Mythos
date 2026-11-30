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
import type { LLMProvider } from './types';

export interface StoredProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  enabled: boolean;
}

export interface StoredModelsConfig {
  localOnly: boolean;
  providers: StoredProviderConfig[];
  roles: Record<ModelRole, RoleAssignment>;
}

const DEFAULT_MODELS_CONFIG: StoredModelsConfig = {
  localOnly: true,
  providers: [
    {
      id: 'ollama-local',
      name: 'Ollama (Local)',
      type: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      enabled: true,
    },
  ],
  roles: {
    extraction: { providerId: 'ollama-local', model: 'qwen2.5:7b-instruct' },
    verification: { providerId: 'ollama-local', model: 'qwen2.5:7b-instruct' },
    askStory: { providerId: 'ollama-local', model: 'qwen2.5:7b-instruct' },
    embeddings: { providerId: 'ollama-local', model: 'nomic-embed-text' },
  },
};

export function createProviderInstance(
  config: StoredProviderConfig,
  apiKey: string | null | undefined,
  localOnly: boolean
): LLMProvider {
  if (config.type === 'ollama') {
    return new OllamaProvider({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      localOnly,
    });
  }
  if (config.type === 'anthropic') {
    return new AnthropicProvider({
      id: config.id,
      name: config.name,
      baseUrl: config.baseUrl,
      apiKey,
      localOnly,
    });
  }
  return new OpenAICompatibleProvider({
    id: config.id,
    name: config.name,
    baseUrl: config.baseUrl,
    apiKey,
    localOnly,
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
        providers:
          parsed.providers && parsed.providers.length > 0
            ? parsed.providers
            : DEFAULT_MODELS_CONFIG.providers,
        roles: {
          ...DEFAULT_MODELS_CONFIG.roles,
          ...(parsed.roles || {}),
        },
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
    secretsMap: Record<string, string>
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
      providers,
      roles: config.roles,
    };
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
    current.roles[role] = assignment;
    this.writeConfig(current);
    return current;
  }
}
