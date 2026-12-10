import type {
  DetectedLocalProvider,
  ModelInfo,
  ModelRole,
  ModelsSettingsState,
  OllamaPullProgress,
  OnboardingExtractionTestResult,
  PrivacyStatusReport,
  ProviderConfigInput,
  ProviderConfigPublic,
  ProviderHealth,
  RoleAssignment,
  RoleTestResult,
  WarmupStatus,
} from '@/types/studio';

function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

export function normalizeTrustedLanHost(entry: string): string {
  return entry
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

export function isTrustedLanEndpoint(
  url: string,
  trustedLanHosts: string[] = []
): boolean {
  if (!trustedLanHosts || trustedLanHosts.length === 0) return false;
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    const hostWithPort = parsed.host.toLowerCase();
    return trustedLanHosts.some((raw) => {
      const normalized = normalizeTrustedLanHost(raw);
      return Boolean(normalized) && (normalized === hostname || normalized === hostWithPort);
    });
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
    blockAllNetwork: false,
    trustedLanHosts: [],
    onboardingCompleted: false,
    keychainAvailable: true,
    providers: [],
    roles: {
      extraction: {
        providerId: '',
        model: '',
        contextLength: 8192,
        maxOutputTokens: 800,
        temperature: 0.1,
        requestTimeoutMs: 45000,
        coldStartTimeoutMs: 180000,
        minTimeoutMs: 15000,
        maxTimeoutMs: 180000,
        structuredOutputMode: 'auto',
        keepAlive: '30m',
      },
      verification: {
        providerId: '',
        model: '',
        contextLength: 8192,
        maxOutputTokens: 800,
        temperature: 0.1,
        requestTimeoutMs: 45000,
        coldStartTimeoutMs: 180000,
        minTimeoutMs: 15000,
        maxTimeoutMs: 180000,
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
        coldStartTimeoutMs: 180000,
        minTimeoutMs: 15000,
        maxTimeoutMs: 180000,
        structuredOutputMode: 'auto',
        keepAlive: '30m',
      },
      embeddings: {
        providerId: '',
        model: '',
        contextLength: 8192,
        requestTimeoutMs: 30000,
        coldStartTimeoutMs: 180000,
        minTimeoutMs: 15000,
        maxTimeoutMs: 180000,
      },
    },
    structuredOutputWarnings: {},
    reasoningWarnings: {},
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
    (Object.keys(this.state.roles) as ModelRole[]).forEach((r) => {
      if (this.state.roles[r].providerId === providerId) {
        this.state.roles[r] = { ...this.state.roles[r], providerId: '', model: '' };
      }
    });
    return this.getSettings();
  }

  setLocalOnly(localOnly: boolean): ModelsSettingsState {
    this.state.localOnly = localOnly;
    return this.getSettings();
  }

  setBlockAllNetwork(blockAllNetwork: boolean): ModelsSettingsState {
    this.state.blockAllNetwork = Boolean(blockAllNetwork);
    return this.getSettings();
  }

  getPrivacyReport(): PrivacyStatusReport {
    if (this.state.blockAllNetwork) {
      return {
        blockAllNetwork: true,
        localOnly: this.state.localOnly,
        hasCloudProviderAssigned: false,
        allowedHosts: [],
        statement:
          'All network traffic is blocked. Only offline continuity rules, spellcheck, and your local SQLite book files run.',
        telemetryEnabled: false,
      };
    }
    return {
      blockAllNetwork: false,
      localOnly: this.state.localOnly,
      hasCloudProviderAssigned: false,
      allowedHosts: [],
      statement:
        'Your writing never leaves your machine unless you assign a cloud provider for a model role. Zero telemetry leaves Mythos.',
      telemetryEnabled: false,
    };
  }

  setTrustedLanHosts(hosts: string[]): ModelsSettingsState {
    this.state.trustedLanHosts = Array.from(
      new Set(hosts.map((h) => normalizeTrustedLanHost(h)).filter(Boolean))
    );
    return this.getSettings();
  }

  setOnboardingCompleted(completed: boolean): ModelsSettingsState {
    this.state.onboardingCompleted = completed;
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
    if (
      this.state.localOnly &&
      !isLocalUrl(prov.baseUrl) &&
      !isTrustedLanEndpoint(prov.baseUrl, this.state.trustedLanHosts)
    ) {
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

  async setBlockAllNetwork(
    blockAllNetwork: boolean
  ): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.setBlockAllNetwork) {
      return window.electronAPI.models.setBlockAllNetwork(blockAllNetwork);
    }
    return memoryModels.setBlockAllNetwork(blockAllNetwork);
  },

  async getPrivacyReport(): Promise<PrivacyStatusReport> {
    if (window.electronAPI?.models?.getPrivacyReport) {
      return window.electronAPI.models.getPrivacyReport();
    }
    return memoryModels.getPrivacyReport();
  },

  async setTrustedLanHosts(hosts: string[]): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.setTrustedLanHosts) {
      return window.electronAPI.models.setTrustedLanHosts(hosts);
    }
    return memoryModels.setTrustedLanHosts(hosts);
  },

  async setOnboardingCompleted(completed: boolean): Promise<ModelsSettingsState> {
    if (window.electronAPI?.models?.setOnboardingCompleted) {
      return window.electronAPI.models.setOnboardingCompleted(completed);
    }
    return memoryModels.setOnboardingCompleted(completed);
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

  async testRole(role: ModelRole): Promise<RoleTestResult> {
    if (window.electronAPI?.models?.testRole) {
      return window.electronAPI.models.testRole(role);
    }
    return {
      role,
      ok: false,
      latencyMs: 0,
      message: 'Electron backend unavailable in browser preview.',
    };
  },

  async detectLocalProviders(): Promise<DetectedLocalProvider[]> {
    if (window.electronAPI?.models?.detectLocalProviders) {
      return window.electronAPI.models.detectLocalProviders();
    }
    return [];
  },

  async testSampleExtraction(
    providerId: string,
    model: string
  ): Promise<OnboardingExtractionTestResult> {
    if (window.electronAPI?.models?.testSampleExtraction) {
      return window.electronAPI.models.testSampleExtraction(providerId, model);
    }
    return {
      ok: false,
      latencyMs: 0,
      sampleParagraph: '',
      facts: [],
      entities: [],
      error: 'Electron backend unavailable in browser preview.',
    };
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

  async warmupExtraction(opts?: { force?: boolean }): Promise<WarmupStatus> {
    if (window.electronAPI?.models?.warmupExtraction) {
      return window.electronAPI.models.warmupExtraction(opts);
    }
    return {
      status: 'ready',
      providerId: '',
      model: '',
      message: 'Model ready',
      updatedAt: new Date().toISOString(),
    };
  },

  async bypassWarmup(): Promise<WarmupStatus> {
    if (window.electronAPI?.models?.bypassWarmup) {
      return window.electronAPI.models.bypassWarmup();
    }
    return {
      status: 'bypassed',
      providerId: '',
      model: '',
      message: 'Continuing without warm-up',
      updatedAt: new Date().toISOString(),
    };
  },

  async getWarmupStatus(): Promise<WarmupStatus> {
    if (window.electronAPI?.models?.getWarmupStatus) {
      return window.electronAPI.models.getWarmupStatus();
    }
    return {
      status: 'idle',
      providerId: '',
      model: '',
      message: 'No model configured',
      updatedAt: new Date().toISOString(),
    };
  },

  onWarmupStatus(cb: (status: WarmupStatus) => void): () => void {
    if (window.electronAPI?.models?.onWarmupStatus) {
      return window.electronAPI.models.onWarmupStatus(cb);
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
