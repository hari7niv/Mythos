import type {
  ModelInfo,
  ModelRole,
  ModelsSettingsState,
  OllamaPullProgress,
  ProviderConfigInput,
  ProviderConfigPublic,
  ProviderHealth,
  RoleAssignment,
} from '@/types/studio';

function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function maskKey(key: string): string {
  const t = key.trim();
  if (t.length <= 8) return '••••••••';
  return `${t.slice(0, 3)}••••${t.slice(-4)}`;
}

// In-memory browser fallback when running without Electron preload
class MemoryModelsService {
  private state: ModelsSettingsState = {
    localOnly: true,
    providers: [
      {
        id: 'ollama-local',
        name: 'Ollama (Local)',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        hasApiKey: false,
        maskedApiKey: null,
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

  getSettings(): ModelsSettingsState {
    return JSON.parse(JSON.stringify(this.state));
  }

  saveProvider(input: ProviderConfigInput): ModelsSettingsState {
    const id = input.id || `prov-${Date.now()}`;
    const existing = this.state.providers.find((p) => p.id === id);
    const hasNewKey = Boolean(input.apiKey && input.apiKey.trim().length > 0);
    const next: ProviderConfigPublic = {
      id,
      name: input.name.trim() || 'Unnamed Provider',
      type: input.type,
      baseUrl: input.baseUrl.trim(),
      hasApiKey: input.clearApiKey
        ? false
        : hasNewKey
          ? true
          : existing?.hasApiKey ?? false,
      maskedApiKey: input.clearApiKey
        ? null
        : hasNewKey
          ? maskKey(input.apiKey!)
          : existing?.maskedApiKey ?? null,
      enabled: input.enabled ?? true,
    };

    const idx = this.state.providers.findIndex((p) => p.id === id);
    if (idx >= 0) this.state.providers[idx] = next;
    else this.state.providers.push(next);
    return this.getSettings();
  }

  deleteProvider(providerId: string): ModelsSettingsState {
    this.state.providers = this.state.providers.filter((p) => p.id !== providerId);
    const fallback = this.state.providers[0]?.id || '';
    (Object.keys(this.state.roles) as ModelRole[]).forEach((r) => {
      if (this.state.roles[r].providerId === providerId) {
        this.state.roles[r] = { ...this.state.roles[r], providerId: fallback };
      }
    });
    return this.getSettings();
  }

  setLocalOnly(localOnly: boolean): ModelsSettingsState {
    this.state.localOnly = localOnly;
    return this.getSettings();
  }

  assignRole(role: ModelRole, assignment: RoleAssignment): ModelsSettingsState {
    this.state.roles[role] = assignment;
    return this.getSettings();
  }

  async testConnection(providerId: string): Promise<ProviderHealth> {
    const prov = this.state.providers.find((p) => p.id === providerId);
    if (!prov) {
      return {
        ok: false,
        providerId,
        latencyMs: 0,
        error: 'Provider not found.',
        checkedAt: new Date().toISOString(),
      };
    }
    if (this.state.localOnly && !isLocalUrl(prov.baseUrl)) {
      return {
        ok: false,
        providerId,
        latencyMs: 0,
        error: 'Blocked by Local-only mode.',
        checkedAt: new Date().toISOString(),
      };
    }
    return {
      ok: false,
      providerId,
      latencyMs: 0,
      error: 'Electron backend unavailable in browser preview.',
      checkedAt: new Date().toISOString(),
    };
  }
}

const memoryModels = new MemoryModelsService();

export const modelsBridge = {
  async getSettings(): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.getSettings) {
      return window.electronAPI.models.getSettings();
    }
    return memoryModels.getSettings();
  },

  async saveProvider(input: ProviderConfigInput): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.saveProvider) {
      return window.electronAPI.models.saveProvider(input);
    }
    return memoryModels.saveProvider(input);
  },

  async deleteProvider(providerId: string): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.deleteProvider) {
      return window.electronAPI.models.deleteProvider(providerId);
    }
    return memoryModels.deleteProvider(providerId);
  },

  async setLocalOnly(localOnly: boolean): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.setLocalOnly) {
      return window.electronAPI.models.setLocalOnly(localOnly);
    }
    return memoryModels.setLocalOnly(localOnly);
  },

  async assignRole(
    role: ModelRole,
    assignment: RoleAssignment
  ): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.assignRole) {
      return window.electronAPI.models.assignRole(role, assignment);
    }
    return memoryModels.assignRole(role, assignment);
  },

  async listModels(providerId: string): Promise<ModelInfo[]> {
    if (window.electronAPI?.models?.listModels) {
      return window.electronAPI.models.listModels(providerId);
    }
    return [];
  },

  async testConnection(providerId: string): Promise<ProviderHealth> {
    if (window.electronAPI?.models?.testConnection) {
      return window.electronAPI.models.testConnection(providerId);
    }
    return memoryModels.testConnection(providerId);
  },

  async checkActiveHealth(): Promise<ProviderHealth> {
    if (window.electronAPI?.models?.checkActiveHealth) {
      return window.electronAPI.models.checkActiveHealth();
    }
    const s = memoryModels.getSettings();
    return memoryModels.testConnection(s.roles.extraction.providerId);
  },

  async pullOllamaModel(
    providerId: string,
    model: string
  ): Promise<{ ok: boolean; error?: string }> {
    if (window.electronAPI?.models?.pullOllamaModel) {
      return window.electronAPI.models.pullOllamaModel(providerId, model);
    }
    return { ok: false, error: 'Model downloads require the desktop Electron app.' };
  },

  onPullProgress(cb: (progress: OllamaPullProgress) => void): () => void {
    if (window.electronAPI?.models?.onPullProgress) {
      return window.electronAPI.models.onPullProgress(cb);
    }
    return () => {};
  },
};

export function isLocalhostEndpoint(url: string): boolean {
  return isLocalUrl(url);
}

export function extractEndpointHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
