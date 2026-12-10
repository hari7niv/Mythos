import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  extractEndpointHost,
  isLocalhostEndpoint,
  isTrustedLanEndpoint,
  modelsBridge,
  normalizeTrustedLanHost,
} from '@/services/modelsBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  ModelInfo,
  ModelRole,
  ModelsSettingsState,
  OllamaPullProgress,
  OnboardingExtractionTestResult,
  ProviderConfigPublic,
  ProviderHealth,
  ProviderType,
  RoleAssignment,
  RoleTestResult,
  StructuredOutputMode,
} from '@/types/studio';

function isLikelyThinkingModelUi(model?: string): boolean {
  const m = (model || '').trim().toLowerCase();
  if (!m) return false;
  return /(?:^|[/:-])(qwen3|deepseek[-_]?r1|deepseek[-_]?reasoner|qwq|o1|o3|o4[-_]?mini)(?:$|[/:-])|thinking|reasoner|[-_]r1(?:$|[-:_])/.test(
    m
  );
}

interface ModelsSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onHealthUpdated?: (health: ProviderHealth) => void;
  onOpenWizard?: () => void;
}

const ROLE_LABELS: Array<{ role: ModelRole; label: string; hint: string }> = [
  {
    role: 'extraction',
    label: 'Extraction',
    hint: 'Reads paragraphs to extract character traits and facts',
  },
  {
    role: 'verification',
    label: 'Verification',
    hint: 'Verifies candidate continuity contradictions',
  },
  {
    role: 'askStory',
    label: 'Ask-story',
    hint: 'Answers factual questions about your manuscript',
  },
  {
    role: 'embeddings',
    label: 'Embeddings',
    hint: 'Creates semantic search vectors for paragraphs',
  },
];

const DEFAULT_URLS: Record<ProviderType, string> = {
  ollama: 'http://127.0.0.1:11434',
  'openai-compatible': 'http://127.0.0.1:1234/v1',
  anthropic: 'https://api.anthropic.com',
};

type ProviderPresetId = 'ollama' | 'lmstudio' | 'llamacpp' | 'custom-openai';

const PROVIDER_PRESETS: Array<{
  id: ProviderPresetId;
  label: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
}> = [
  {
    id: 'ollama',
    label: 'Ollama',
    name: 'Ollama (Local)',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    name: 'LM Studio',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp server',
    name: 'llama.cpp server',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:8080/v1',
  },
  {
    id: 'custom-openai',
    label: 'Custom OpenAI-compatible',
    name: 'Custom OpenAI-compatible',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:8000/v1',
  },
];

export const ModelsSettingsModal: React.FC<ModelsSettingsModalProps> = ({
  open,
  onClose,
  onHealthUpdated,
  onOpenWizard,
}) => {
  const [settings, setSettings] = useState<ModelsSettingsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { globalSettings, setAnalysisMode } = useStudioStore();
  const analysisMode = globalSettings.analysisMode ?? 'live';

  // Per-provider test results & fetched models
  const [healthByProvider, setHealthByProvider] = useState<
    Record<string, ProviderHealth>
  >({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [roleTests, setRoleTests] = useState<
    Partial<Record<ModelRole, RoleTestResult>>
  >({});
  const [testingRole, setTestingRole] = useState<ModelRole | null>(null);
  const [sampleResult, setSampleResult] =
    useState<OnboardingExtractionTestResult | null>(null);
  const [testingSample, setTestingSample] = useState(false);
  const [lanHostInput, setLanHostInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [modelsByProvider, setModelsByProvider] = useState<
    Record<string, ModelInfo[]>
  >({});

  // Add / Edit Provider Form
  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<string | undefined>(undefined);
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState<ProviderType>('ollama');
  const [formUrl, setFormUrl] = useState(DEFAULT_URLS.ollama);
  const [formApiKey, setFormApiKey] = useState('');
  const [formClearKey, setFormClearKey] = useState(false);
  const [editingExistingMask, setEditingExistingMask] = useState<string | null>(
    null
  );
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Ollama model pull state
  const [pullModelName, setPullModelName] = useState('');
  const [pullProgress, setPullProgress] = useState<OllamaPullProgress | null>(
    null
  );
  const [pulling, setPulling] = useState(false);
  const [expandedRoleOptions, setExpandedRoleOptions] = useState<
    Record<string, boolean>
  >({});

  const loadAll = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const s = await modelsBridge.getSettings();
      setSettings(s);
      // Fetch models silently for enabled providers
      const entries = await Promise.all(
        s.providers.map(async (p) => {
          try {
            const list = await modelsBridge.listModels(p.id);
            return [p.id, list] as const;
          } catch {
            return [p.id, [] as ModelInfo[]] as const;
          }
        })
      );
      const map: Record<string, ModelInfo[]> = {};
      entries.forEach(([id, list]) => {
        map[id] = list;
      });
      setModelsByProvider(map);
    } catch {
      setErrorMsg('Could not load model settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    loadAll();
    const unsub = modelsBridge.onPullProgress((progress) => {
      setPullProgress(progress);
      if (progress.done || progress.error) {
        setPulling(false);
        if (!progress.error) {
          modelsBridge
            .listModels(progress.providerId)
            .then((list) =>
              setModelsByProvider((prev) => ({
                ...prev,
                [progress.providerId]: list,
              }))
            )
            .catch(() => {});
        }
      }
    });
    return () => unsub();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (formOpen) setFormOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, formOpen, onClose]);

  const cloudHostsAssigned = useMemo(() => {
    if (!settings) return [];
    const hosts = new Set<string>();
    (Object.keys(settings.roles) as ModelRole[]).forEach((role) => {
      const p = settings.providers.find(
        (pr) => pr.id === settings.roles[role]?.providerId
      );
      if (
        p &&
        !isLocalhostEndpoint(p.baseUrl) &&
        !isTrustedLanEndpoint(p.baseUrl, settings.trustedLanHosts)
      ) {
        hosts.add(extractEndpointHost(p.baseUrl));
      }
    });
    return Array.from(hosts);
  }, [settings]);

  if (!open) return null;

  const openAddForm = () => {
    setEditId(undefined);
    setFormName('Ollama (Local)');
    setFormType('ollama');
    setFormUrl(DEFAULT_URLS.ollama);
    setFormApiKey('');
    setFormClearKey(false);
    setEditingExistingMask(null);
    setFormError(null);
    setFormOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 20);
  };

  const applyPreset = (presetId: ProviderPresetId) => {
    const p = PROVIDER_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setFormName(p.name);
    setFormType(p.type);
    setFormUrl(p.baseUrl);
  };

  const updateRolePatch = async (
    role: ModelRole,
    patch: Partial<RoleAssignment>
  ) => {
    if (!settings) return;
    const base = settings.roles[role];
    const next = await modelsBridge.assignRole(role, {
      ...base,
      ...patch,
    });
    setSettings(next);
    setRoleTests((prev) => {
      const copy = { ...prev };
      delete copy[role];
      return copy;
    });
  };

  const handleTestRole = async (role: ModelRole) => {
    setTestingRole(role);
    try {
      const res = await modelsBridge.testRole(role);
      setRoleTests((prev) => ({ ...prev, [role]: res }));
      if (role === 'extraction') {
        const refreshed = await modelsBridge.getSettings();
        setSettings(refreshed);
      }
    } finally {
      setTestingRole(null);
    }
  };

  const handleTestExtractionSample = async () => {
    const ext = settings?.roles.extraction;
    if (!ext?.providerId || !ext?.model?.trim()) return;
    setTestingSample(true);
    try {
      const res = await modelsBridge.testSampleExtraction(
        ext.providerId,
        ext.model.trim()
      );
      setSampleResult(res);
      const refreshed = await modelsBridge.getSettings();
      setSettings(refreshed);
      if (res.ok && res.speedVerdict === 'too-slow') {
        await setAnalysisMode('on-chapter-save');
      }
    } finally {
      setTestingSample(false);
    }
  };

  const handleAddLanHost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    const normalized = normalizeTrustedLanHost(lanHostInput);
    if (!normalized) return;
    const next = await modelsBridge.setTrustedLanHosts([
      ...(settings.trustedLanHosts || []),
      normalized,
    ]);
    setSettings(next);
    setLanHostInput('');
  };

  const handleRemoveLanHost = async (host: string) => {
    if (!settings) return;
    const next = await modelsBridge.setTrustedLanHosts(
      (settings.trustedLanHosts || []).filter((h) => h !== host)
    );
    setSettings(next);
  };

  const openEditForm = (p: ProviderConfigPublic) => {
    setEditId(p.id);
    setFormName(p.name);
    setFormType(p.type);
    setFormUrl(p.baseUrl);
    setFormApiKey('');
    setFormClearKey(false);
    setEditingExistingMask(p.maskedApiKey);
    setFormError(null);
    setFormOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 20);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formUrl.trim()) return;
    setFormError(null);
    try {
      const next = await modelsBridge.saveProvider({
        id: editId,
        name: formName.trim(),
        type: formType,
        baseUrl: formUrl.trim(),
        apiKey: formApiKey.trim() || undefined,
        clearApiKey: formClearKey,
      });
      setSettings(next);
      setFormOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestConnection = async (providerId: string) => {
    setTestingId(providerId);
    const res = await modelsBridge.testConnection(providerId);
    setHealthByProvider((prev) => ({ ...prev, [providerId]: res }));
    if (res.ok) {
      try {
        const list = await modelsBridge.listModels(providerId);
        setModelsByProvider((prev) => ({ ...prev, [providerId]: list }));
      } catch {
        // Ignore model list refresh error
      }
    }
    if (
      settings &&
      settings.roles.extraction.providerId === providerId &&
      onHealthUpdated
    ) {
      onHealthUpdated(res);
    }
    setTestingId(null);
  };

  const handlePullOllama = async (providerId: string, modelOverride?: string) => {
    const model = (modelOverride ?? pullModelName).trim();
    if (!model || pulling) return;
    if (modelOverride) setPullModelName(modelOverride);
    setPulling(true);
    setPullProgress({
      providerId,
      model,
      status: 'starting',
      percent: 0,
    });
    await modelsBridge.pullOllamaModel(providerId, model);
    setPulling(false);
  };

  const ollamaProviders =
    settings?.providers.filter((p) => p.type === 'ollama') || [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Models settings"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-text">Models</h2>
            <p className="text-xs text-text-muted">
              Configure local or external endpoints for analysis. AI never writes story prose.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenWizard && (
              <button
                type="button"
                onClick={onOpenWizard}
                className="px-3 py-1.5 rounded-control border border-border bg-surface text-xs font-medium text-text hover:bg-border/40 transition-colors duration-ui"
              >
                Run setup wizard
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close models settings"
              className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-8">
          {loading ? (
            <p className="text-sm text-text-muted py-12 text-center">
              Loading model settings…
            </p>
          ) : errorMsg || !settings ? (
            <div className="py-12 text-center space-y-3">
              <p className="text-sm text-danger">
                {errorMsg || 'Could not load model settings.'}
              </p>
              <button
                type="button"
                onClick={loadAll}
                className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium"
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              {/* OS Keychain Unavailable Banner */}
              {!settings.keychainAvailable && (
                <div className="flex items-start gap-2.5 p-3 rounded-surface border border-danger/40 bg-danger/10 text-xs text-text">
                  <AlertTriangle
                    className="w-4 h-4 text-danger shrink-0 mt-0.5"
                    strokeWidth={1.5}
                  />
                  <div>
                    <div className="font-medium text-text">
                      OS keychain encryption unavailable
                    </div>
                    <p className="text-text-muted mt-0.5">
                      Mythos never stores API keys in plaintext, so saving new cloud API keys is disabled on this system. Local and Trusted LAN endpoints that do not require an API key still work normally.
                    </p>
                  </div>
                </div>
              )}

              {/* Local-Only Switch & Trusted LAN Hosts */}
              <section className="space-y-4 pb-6 border-b border-border">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-text">
                      Local only
                    </div>
                    <p className="text-xs text-text-muted">
                      Blocks all requests outside localhost (and optional Trusted LAN hosts) so your manuscript never leaves your network.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.localOnly}
                    onClick={async () => {
                      const next = await modelsBridge.setLocalOnly(
                        !settings.localOnly
                      );
                      setSettings(next);
                    }}
                    className={`px-3 py-1.5 rounded-control border text-xs font-medium transition-colors duration-ui shrink-0 ${
                      settings.localOnly
                        ? 'bg-accent text-bg border-accent'
                        : 'bg-surface text-text border-border'
                    }`}
                  >
                    {settings.localOnly ? 'On' : 'Off'}
                  </button>
                </div>

                <div className="rounded-surface border border-border bg-surface/40 p-3.5 space-y-2.5">
                  <div>
                    <div className="text-xs font-medium text-text">
                      Trusted LAN hosts (optional)
                    </div>
                    <p className="text-xs text-text-muted mt-0.5">
                      Permitted even when Local only is On. Warning: LAN traffic uses unencrypted HTTP—only add devices on a network you trust.
                    </p>
                  </div>
                  <form onSubmit={handleAddLanHost} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={lanHostInput}
                      onChange={(e) => setLanHostInput(e.target.value)}
                      placeholder="e.g. 192.168.1.50:11434 or studio-mac.local"
                      aria-label="Trusted LAN host"
                      className="flex-1 px-2.5 py-1 rounded-control border border-border bg-bg text-xs text-text placeholder:text-text-muted outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!lanHostInput.trim()}
                      className="px-3 py-1 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                    >
                      Add host
                    </button>
                  </form>
                  {(settings.trustedLanHosts?.length || 0) > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {settings.trustedLanHosts.map((host) => (
                        <span
                          key={host}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-control border border-border bg-bg text-xs text-text"
                        >
                          <span>{host}</span>
                          <button
                            type="button"
                            onClick={() => void handleRemoveLanHost(host)}
                            aria-label={`Remove trusted host ${host}`}
                            className="text-text-muted hover:text-danger"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* Cloud Warning Banner when non-localhost provider is assigned */}
              {cloudHostsAssigned.length > 0 && (
                <div className="flex items-start gap-2.5 p-3 rounded-surface border border-warning/40 bg-warning/10 text-xs text-text">
                  <AlertTriangle
                    className="w-4 h-4 text-warning shrink-0 mt-0.5"
                    strokeWidth={1.5}
                  />
                  <div>
                    {cloudHostsAssigned.map((host) => (
                      <div key={host}>
                        Your text will be sent to <strong>{host}</strong>
                        {settings.localOnly
                          ? ' (currently blocked while Local only is On).'
                          : '.'}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Role Assignments */}
              <section className="space-y-3">
                <h3 className="text-sm font-semibold text-text">Role assignments</h3>
                <div className="divide-y divide-border border-y border-border">
                  {ROLE_LABELS.map(({ role, label, hint }) => {
                    const current = settings.roles[role];
                    const allProviderModels =
                      modelsByProvider[current?.providerId] || [];
                    const filteredModels =
                      role === 'embeddings'
                        ? allProviderModels.filter(
                            (m) => m.type === 'embeddings'
                          )
                        : allProviderModels.filter(
                            (m) => m.type !== 'embeddings'
                          );
                    const providerModels =
                      filteredModels.length > 0
                        ? filteredModels
                        : allProviderModels;
                    const selectedProvider = settings.providers.find(
                      (p) => p.id === current?.providerId
                    );
                    const selectedModelInfo = allProviderModels.find(
                      (m) => m.id === current?.model
                    );
                    const isCloud =
                      selectedProvider &&
                      !isLocalhostEndpoint(selectedProvider.baseUrl) &&
                      !isTrustedLanEndpoint(
                        selectedProvider.baseUrl,
                        settings.trustedLanHosts
                      );
                    const roleCtx = current?.contextLength ?? 8192;
                    const loadedCtx = selectedModelInfo?.loadedContextLength;
                    const maxCtx = selectedModelInfo?.maxContextLength;
                    const hasContextWarning =
                      typeof loadedCtx === 'number' &&
                      loadedCtx > 0 &&
                      loadedCtx < roleCtx;
                    const hasStructuredWarning = Boolean(
                      current?.providerId &&
                        current?.model &&
                        settings.structuredOutputWarnings?.[
                          `${current.providerId}::${current.model}`
                        ]
                    );
                    const hasReasoningWarning =
                      role === 'extraction' &&
                      Boolean(current?.providerId && current?.model?.trim()) &&
                      (Boolean(
                        settings.reasoningWarnings?.[
                          `${current.providerId}::${current.model}`
                        ]
                      ) ||
                        (isLikelyThinkingModelUi(current.model) &&
                          selectedProvider?.type !== 'ollama'));
                    const roleTest = roleTests[role];
                    const optionsOpen = Boolean(expandedRoleOptions[role]);

                    return (
                      <div key={role} className="py-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-text">
                                {label}
                              </span>
                              {(loadedCtx || maxCtx) && (
                                <span className="text-[11px] text-text-muted tabular-nums">
                                  ctx {loadedCtx ?? maxCtx}
                                </span>
                              )}
                              {role !== 'embeddings' &&
                                current?.providerId &&
                                current?.model && (
                                  <span
                                    className={`text-[11px] ${
                                      hasStructuredWarning ||
                                      current.structuredOutputMode === 'prompt-only'
                                        ? 'text-warning'
                                        : 'text-text-muted'
                                    }`}
                                  >
                                    {hasStructuredWarning ||
                                    current.structuredOutputMode === 'prompt-only'
                                      ? 'Prompt-only JSON'
                                      : 'Structured JSON'}
                                  </span>
                                )}
                            </div>
                            <div className="text-xs text-text-muted">{hint}</div>
                            {(!current?.providerId || !current?.model?.trim()) && (
                              <div className="text-xs text-warning mt-0.5">
                                {role === 'extraction'
                                  ? 'No model assigned — continuity extraction is paused'
                                  : 'Unassigned'}
                              </div>
                            )}
                            {hasStructuredWarning && (
                              <div className="text-xs text-warning mt-0.5">
                                This model isn&apos;t enforcing structured output; accuracy may be lower
                              </div>
                            )}
                            {hasReasoningWarning && (
                              <div className="text-xs text-warning mt-0.5">
                                This looks like a reasoning model; it will be slow for extraction
                              </div>
                            )}
                            {hasContextWarning && (
                              <div className="text-xs text-warning mt-0.5">
                                Loaded context ({loadedCtx}) is smaller than role context ({roleCtx})
                              </div>
                            )}
                            {isCloud && (
                              <div className="text-xs text-warning mt-0.5">
                                Cloud provider: your text will be sent to{' '}
                                {extractEndpointHost(selectedProvider.baseUrl)}
                              </div>
                            )}
                            {roleTest && (
                              <div
                                className={`text-xs mt-1 tabular-nums ${
                                  roleTest.ok ? 'text-success' : 'text-danger'
                                }`}
                              >
                                {roleTest.ok
                                  ? `✓ ${roleTest.message} · ${roleTest.latencyMs}ms${
                                      roleTest.loadedContextLength ||
                                      roleTest.contextLength
                                        ? ` · ctx ${
                                            roleTest.loadedContextLength ??
                                            roleTest.contextLength
                                          }`
                                        : ''
                                    }`
                                  : `✕ ${roleTest.message}`}
                              </div>
                            )}
                            {role === 'extraction' && sampleResult && (
                              <div
                                className={`text-xs mt-1.5 p-2 rounded-control border tabular-nums ${
                                  !sampleResult.ok
                                    ? 'border-danger/40 bg-danger/10 text-danger'
                                    : sampleResult.speedVerdict === 'too-slow'
                                      ? 'border-warning/40 bg-warning/10 text-text'
                                      : 'border-border bg-surface text-text'
                                }`}
                              >
                                {sampleResult.ok ? (
                                  <div className="space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-2 font-medium">
                                      <span
                                        className={
                                          sampleResult.speedVerdict === 'fast'
                                            ? 'text-success'
                                            : sampleResult.speedVerdict === 'background'
                                              ? 'text-warning'
                                              : 'text-danger'
                                        }
                                      >
                                        {sampleResult.speedMessage ||
                                          'Extraction test passed'}
                                      </span>
                                      <span className="text-text-muted font-normal">
                                        {sampleResult.latencyMs}ms
                                        {typeof sampleResult.tokensPerSec === 'number'
                                          ? ` · ${sampleResult.tokensPerSec} tok/s`
                                          : ''}{' '}
                                        · {sampleResult.facts.length} facts
                                      </span>
                                    </div>
                                    {sampleResult.speedVerdict === 'too-slow' && (
                                      <div className="text-[11px] text-text-muted">
                                        Switched analysis timing to &ldquo;Analyze on chapter save&rdquo;. You can change this below.
                                      </div>
                                    )}
                                    {sampleResult.reasoningWarning && (
                                      <div className="text-[11px] text-warning">
                                        {sampleResult.reasoningWarning}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <span>✕ {sampleResult.error}</span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <select
                              value={current?.providerId || ''}
                              onChange={async (e) => {
                                const pid = e.target.value;
                                if (!pid) {
                                  await updateRolePatch(role, {
                                    providerId: '',
                                    model: '',
                                  });
                                  return;
                                }
                                const list = modelsByProvider[pid] || [];
                                const preferred =
                                  role === 'embeddings'
                                    ? list.find((m) => m.type === 'embeddings')
                                    : list.find((m) => m.type !== 'embeddings');
                                const nextModel = preferred?.id || list[0]?.id || '';
                                await updateRolePatch(role, {
                                  providerId: pid,
                                  model: nextModel,
                                });
                              }}
                              aria-label={`${label} provider`}
                              className="px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                            >
                              <option value="">Unassigned</option>
                              {settings.providers.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>

                            {providerModels.length > 0 ? (
                              <select
                                value={current?.model || ''}
                                onChange={async (e) => {
                                  await updateRolePatch(role, {
                                    model: e.target.value,
                                  });
                                }}
                                aria-label={`${label} model`}
                                className="w-56 px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                              >
                                <option value="">Choose a model…</option>
                                {!providerModels.some(
                                  (m) => m.id === current?.model
                                ) &&
                                  current?.model && (
                                    <option value={current.model}>
                                      {current.model}
                                    </option>
                                  )}
                                {providerModels.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name}
                                    {m.state === 'loaded'
                                      ? ' · loaded'
                                      : m.state === 'not-loaded'
                                        ? ' · not loaded'
                                        : ''}
                                    {m.loadedContextLength
                                      ? ` (${m.loadedContextLength})`
                                      : m.maxContextLength
                                        ? ` (${m.maxContextLength})`
                                        : ''}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={current?.model || ''}
                                onChange={async (e) => {
                                  await updateRolePatch(role, {
                                    model: e.target.value,
                                  });
                                }}
                                aria-label={`${label} model name`}
                                placeholder="Choose a model"
                                className="w-56 px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                              />
                            )}

                            <button
                              type="button"
                              disabled={
                                testingRole === role ||
                                !current?.providerId ||
                                !current?.model?.trim()
                              }
                              onClick={() => void handleTestRole(role)}
                              aria-label={`Test ${label}`}
                              className="px-2.5 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                            >
                              {testingRole === role ? 'Testing…' : 'Test'}
                            </button>

                            {role === 'extraction' && (
                              <button
                                type="button"
                                disabled={
                                  testingSample ||
                                  !current?.providerId ||
                                  !current?.model?.trim()
                                }
                                onClick={() => void handleTestExtractionSample()}
                                className="px-2.5 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                              >
                                {testingSample ? 'Benchmarking…' : 'Test extraction'}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedRoleOptions((prev) => ({
                                  ...prev,
                                  [role]: !prev[role],
                                }))
                              }
                              className="px-2 py-1.5 rounded-control border border-border text-xs text-text-muted hover:text-text hover:bg-surface"
                            >
                              {optionsOpen ? 'Hide' : 'Options'}
                            </button>
                          </div>
                        </div>

                        {optionsOpen && (
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 p-2.5 rounded-surface bg-surface border border-border text-xs">
                            <label className="space-y-1">
                              <span className="text-text-muted block">Context length</span>
                              <input
                                type="number"
                                min={1024}
                                step={512}
                                value={current?.contextLength ?? 8192}
                                onChange={(e) =>
                                  void updateRolePatch(role, {
                                    contextLength: Math.max(
                                      1024,
                                      Number(e.target.value) || 8192
                                    ),
                                  })
                                }
                                className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                              />
                            </label>
                            {role !== 'embeddings' && (
                              <>
                                <label className="space-y-1">
                                  <span className="text-text-muted block">Max output</span>
                                  <input
                                    type="number"
                                    min={128}
                                    step={100}
                                    value={
                                      current?.maxOutputTokens ??
                                      (role === 'askStory' ? 1500 : 800)
                                    }
                                    onChange={(e) =>
                                      void updateRolePatch(role, {
                                        maxOutputTokens: Math.max(
                                          128,
                                          Number(e.target.value) ||
                                            (role === 'askStory' ? 1500 : 800)
                                        ),
                                      })
                                    }
                                    className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="text-text-muted block">Temperature</span>
                                  <input
                                    type="number"
                                    min={0}
                                    max={2}
                                    step={0.05}
                                    value={
                                      current?.temperature ??
                                      (role === 'askStory' ? 0.2 : 0.1)
                                    }
                                    onChange={(e) =>
                                      void updateRolePatch(role, {
                                        temperature: Number(e.target.value) || 0,
                                      })
                                    }
                                    className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                                  />
                                </label>
                                <label className="space-y-1">
                                  <span className="text-text-muted block">Structured output</span>
                                  <select
                                    value={current?.structuredOutputMode ?? 'auto'}
                                    onChange={(e) =>
                                      void updateRolePatch(role, {
                                        structuredOutputMode: e.target
                                          .value as StructuredOutputMode,
                                      })
                                    }
                                    className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text outline-none"
                                  >
                                    <option value="auto">Auto</option>
                                    <option value="strict-schema">Strict schema</option>
                                    <option value="prompt-only">Prompt-only</option>
                                  </select>
                                </label>
                              </>
                            )}
                            <label className="space-y-1">
                              <span className="text-text-muted block">Cold-start (ms)</span>
                              <input
                                type="number"
                                min={10000}
                                step={10000}
                                value={current?.coldStartTimeoutMs ?? 180000}
                                onChange={(e) =>
                                  void updateRolePatch(role, {
                                    coldStartTimeoutMs: Math.max(
                                      10000,
                                      Number(e.target.value) || 180000
                                    ),
                                  })
                                }
                                className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="text-text-muted block">Min timeout (ms)</span>
                              <input
                                type="number"
                                min={2000}
                                step={5000}
                                value={current?.minTimeoutMs ?? 15000}
                                onChange={(e) =>
                                  void updateRolePatch(role, {
                                    minTimeoutMs: Math.max(
                                      2000,
                                      Number(e.target.value) || 15000
                                    ),
                                  })
                                }
                                className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="text-text-muted block">Max timeout (ms)</span>
                              <input
                                type="number"
                                min={5000}
                                step={10000}
                                value={current?.maxTimeoutMs ?? 180000}
                                onChange={(e) =>
                                  void updateRolePatch(role, {
                                    maxTimeoutMs: Math.max(
                                      5000,
                                      Number(e.target.value) || 180000
                                    ),
                                  })
                                }
                                className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="text-text-muted block">Idle / base (ms)</span>
                              <input
                                type="number"
                                min={5000}
                                step={5000}
                                value={
                                  current?.requestTimeoutMs ??
                                  (role === 'askStory' ? 60000 : 45000)
                                }
                                onChange={(e) =>
                                  void updateRolePatch(role, {
                                    requestTimeoutMs: Math.max(
                                      5000,
                                      Number(e.target.value) || 45000
                                    ),
                                  })
                                }
                                className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text tabular-nums outline-none"
                              />
                            </label>
                            {selectedProvider?.type === 'ollama' &&
                              role !== 'embeddings' && (
                                <label className="space-y-1">
                                  <span className="text-text-muted block">Keep alive</span>
                                  <input
                                    type="text"
                                    value={current?.keepAlive ?? '30m'}
                                    onChange={(e) =>
                                      void updateRolePatch(role, {
                                        keepAlive: e.target.value || '30m',
                                      })
                                    }
                                    className="w-full px-2 py-1 rounded-control border border-border bg-bg text-text outline-none"
                                  />
                                </label>
                              )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Analysis Timing Setting */}
                <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-border">
                  <div>
                    <div className="text-xs font-medium text-text">
                      Analysis timing
                    </div>
                    <p className="text-xs text-text-muted">
                      Choose live paragraph analysis while writing or analyze when saving/leaving a chapter (recommended for slower local models).
                    </p>
                  </div>
                  <select
                    aria-label="Analysis timing"
                    value={analysisMode}
                    onChange={(e) =>
                      void setAnalysisMode(
                        e.target.value as 'live' | 'on-chapter-save'
                      )
                    }
                    className="px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                  >
                    <option value="live">Live while writing</option>
                    <option value="on-chapter-save">Analyze on chapter save</option>
                  </select>
                </div>
              </section>

              {/* Providers List */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-text">Providers</h3>
                  <button
                    type="button"
                    onClick={openAddForm}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
                  >
                    <Plus className="w-4 h-4" strokeWidth={1.5} />
                    <span>Add provider</span>
                  </button>
                </div>

                {settings.providers.length === 0 ? (
                  <div className="py-8 text-center space-y-2 border border-border rounded-surface">
                    <p className="text-sm text-text-muted">
                      No model providers configured.
                    </p>
                    <button
                      type="button"
                      onClick={openAddForm}
                      className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium"
                    >
                      Add provider
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {settings.providers.map((p) => {
                      const health = healthByProvider[p.id];
                      const isLocal = isLocalhostEndpoint(p.baseUrl);
                      const isLan =
                        !isLocal &&
                        isTrustedLanEndpoint(
                          p.baseUrl,
                          settings.trustedLanHosts
                        );
                      const isCloudProvider = !isLocal && !isLan;
                      const blocked = settings.localOnly && isCloudProvider;

                      return (
                        <div
                          key={p.id}
                          className="rounded-surface border border-border bg-surface/50 p-4 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium text-text">
                                  {p.name}
                                </span>
                                <span className="text-xs text-text-muted">
                                  {p.type}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded-control border text-[11px] ${
                                    isCloudProvider
                                      ? 'border-warning/40 text-warning'
                                      : isLan
                                        ? 'border-border text-text-muted'
                                        : 'border-border text-text-muted'
                                  }`}
                                >
                                  {isLocal
                                    ? 'Local'
                                    : isLan
                                      ? 'Trusted LAN (HTTP)'
                                      : 'Cloud'}
                                </span>
                                {blocked && (
                                  <span className="text-xs text-warning">
                                    Blocked (Local only)
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-text-muted truncate">
                                {p.baseUrl}
                                {p.hasApiKey && p.maskedApiKey
                                  ? ` · Key ${p.maskedApiKey}`
                                  : ''}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleTestConnection(p.id)}
                                disabled={testingId === p.id}
                                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui disabled:opacity-50"
                              >
                                <RefreshCw
                                  className={`w-3.5 h-3.5 ${
                                    testingId === p.id ? 'animate-spin' : ''
                                  }`}
                                  strokeWidth={1.5}
                                />
                                <span>Test connection</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditForm(p)}
                                aria-label={`Edit ${p.name}`}
                                className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-bg transition-colors duration-ui"
                              >
                                <Pencil className="w-4 h-4" strokeWidth={1.5} />
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const next = await modelsBridge.deleteProvider(
                                    p.id
                                  );
                                  setSettings(next);
                                }}
                                aria-label={`Delete ${p.name}`}
                                className="p-1.5 rounded-control text-text-muted hover:text-danger hover:bg-bg transition-colors duration-ui"
                              >
                                <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                              </button>
                            </div>
                          </div>

                          {health && (
                            <div
                              className={`text-xs tabular-nums space-y-0.5 ${
                                health.ok ? 'text-success' : 'text-danger'
                              }`}
                            >
                              <div>
                                {health.ok
                                  ? `Connected · ${health.modelsCount ?? 0} models · ${health.latencyMs}ms`
                                  : health.errorInfo?.message ||
                                    health.error ||
                                    'Connection failed'}
                              </div>
                              {!health.ok && health.errorInfo?.fixSuggestion && (
                                <div className="text-text-muted flex flex-wrap items-center gap-2">
                                  <span>{health.errorInfo.fixSuggestion}</span>
                                  {p.type === 'ollama' &&
                                    health.errorInfo.kind === 'model-not-found' &&
                                    health.errorInfo.model && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handlePullOllama(
                                            p.id,
                                            health.errorInfo?.model
                                          )
                                        }
                                        className="px-2 py-0.5 rounded-control bg-accent text-bg text-xs font-medium"
                                      >
                                        Download model
                                      </button>
                                    )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Ollama Download Model */}
              {ollamaProviders.length > 0 && (
                <section className="space-y-3 pt-4 border-t border-border">
                  <div>
                    <h3 className="text-sm font-semibold text-text">
                      Download Ollama model
                    </h3>
                    <p className="text-xs text-text-muted">
                      Pull a local model directly into {ollamaProviders[0].name}.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={pullModelName}
                      onChange={(e) => setPullModelName(e.target.value)}
                      placeholder="e.g. qwen2.5:7b-instruct or nomic-embed-text"
                      className="flex-1 px-3 py-1.5 rounded-control border border-border bg-surface text-sm text-text placeholder:text-text-muted outline-none"
                    />
                    <button
                      type="button"
                      disabled={pulling || !pullModelName.trim()}
                      onClick={() => handlePullOllama(ollamaProviders[0].id)}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      <Download className="w-4 h-4" strokeWidth={1.5} />
                      <span>{pulling ? 'Downloading…' : 'Download'}</span>
                    </button>
                  </div>

                  {pullProgress && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-text-muted tabular-nums">
                        <span>
                          {pullProgress.model}: {pullProgress.error || pullProgress.status}
                        </span>
                        {pullProgress.percent !== undefined && (
                          <span>{pullProgress.percent}%</span>
                        )}
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-surface overflow-hidden">
                        <div
                          className={`h-full transition-all duration-ui ${
                            pullProgress.error ? 'bg-danger' : 'bg-accent'
                          }`}
                          style={{
                            width: `${pullProgress.percent ?? (pullProgress.done ? 100 : 12)}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Add / Edit Provider Sub-Form */}
              {formOpen && (
                <form
                  onSubmit={handleSaveProvider}
                  className="rounded-surface border border-border bg-surface p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-text">
                      {editId ? 'Edit provider' : 'Add provider'}
                    </h4>
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="text-xs text-text-muted hover:text-text"
                    >
                      Cancel
                    </button>
                  </div>

                  {!editId && (
                    <div className="space-y-1">
                      <span className="text-xs text-text-muted block">Presets</span>
                      <div className="flex flex-wrap gap-1.5">
                        {PROVIDER_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyPreset(preset.id)}
                            className="px-2.5 py-1 rounded-control border border-border bg-bg text-xs text-text hover:bg-border/60 transition-colors duration-ui"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs text-text-muted">Name</span>
                      <input
                        ref={nameInputRef}
                        type="text"
                        required
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        placeholder="e.g. LM Studio Local"
                        className="w-full px-3 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs text-text-muted">Type</span>
                      <select
                        value={formType}
                        onChange={(e) => {
                          const nextType = e.target.value as ProviderType;
                          setFormType(nextType);
                          if (!editId) setFormUrl(DEFAULT_URLS[nextType]);
                        }}
                        className="w-full px-3 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                      >
                        <option value="ollama">Ollama</option>
                        <option value="openai-compatible">
                          OpenAI-compatible (LM Studio, llama.cpp, vLLM, OpenRouter, OpenAI)
                        </option>
                        <option value="anthropic">Anthropic</option>
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-xs text-text-muted">Base URL</span>
                    <input
                      type="url"
                      required
                      value={formUrl}
                      onChange={(e) => setFormUrl(e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                      className="w-full px-3 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                    />
                  </label>

                  {!isLocalhostEndpoint(formUrl) && (
                    <p className="text-xs text-warning">
                      Your text will be sent to {extractEndpointHost(formUrl)}.
                    </p>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-text-muted">
                        API key (stored encrypted in OS keychain)
                      </span>
                      {editingExistingMask && !formClearKey && (
                        <button
                          type="button"
                          onClick={() => setFormClearKey(true)}
                          className="text-xs text-danger hover:underline"
                        >
                          Remove saved key
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      disabled={!settings.keychainAvailable}
                      value={formApiKey}
                      onChange={(e) => {
                        setFormApiKey(e.target.value);
                        setFormClearKey(false);
                      }}
                      placeholder={
                        !settings.keychainAvailable
                          ? 'OS keychain unavailable — key storage disabled'
                          : editingExistingMask && !formClearKey
                            ? `Saved (${editingExistingMask}) — leave blank to keep`
                            : 'Optional for local servers'
                      }
                      className="w-full px-3 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none disabled:opacity-50"
                    />
                  </div>

                  {formError && (
                    <p className="text-xs text-danger">{formError}</p>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
                    >
                      Save provider
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
