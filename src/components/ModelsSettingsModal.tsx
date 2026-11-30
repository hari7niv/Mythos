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
  modelsBridge,
} from '@/services/modelsBridge';
import type {
  ModelInfo,
  ModelRole,
  ModelsSettingsState,
  OllamaPullProgress,
  ProviderConfigPublic,
  ProviderHealth,
  ProviderType,
} from '@/types/studio';

interface ModelsSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onHealthUpdated?: (health: ProviderHealth) => void;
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

export const ModelsSettingsModal: React.FC<ModelsSettingsModalProps> = ({
  open,
  onClose,
  onHealthUpdated,
}) => {
  const [settings, setSettings] = useState<ModelsSettingsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Per-provider test results & fetched models
  const [healthByProvider, setHealthByProvider] = useState<
    Record<string, ProviderHealth>
  >({});
  const [testingId, setTestingId] = useState<string | null>(null);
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
      if (p && !isLocalhostEndpoint(p.baseUrl)) {
        hosts.add(extractEndpointHost(p.baseUrl));
      }
    });
    return Array.from(hosts);
  }, [settings]);

  if (!open) return null;

  const openAddForm = () => {
    setEditId(undefined);
    setFormName('');
    setFormType('ollama');
    setFormUrl(DEFAULT_URLS.ollama);
    setFormApiKey('');
    setFormClearKey(false);
    setEditingExistingMask(null);
    setFormOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 20);
  };

  const openEditForm = (p: ProviderConfigPublic) => {
    setEditId(p.id);
    setFormName(p.name);
    setFormType(p.type);
    setFormUrl(p.baseUrl);
    setFormApiKey('');
    setFormClearKey(false);
    setEditingExistingMask(p.maskedApiKey);
    setFormOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 20);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formUrl.trim()) return;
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

  const handlePullOllama = async (providerId: string) => {
    const model = pullModelName.trim();
    if (!model || pulling) return;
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
        <div className="px-6 py-4 border-b border-border flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-text">Models</h2>
            <p className="text-xs text-text-muted">
              Configure local or external endpoints for analysis. AI never writes story prose.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close models settings"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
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
              {/* Local-Only Switch */}
              <section className="flex items-start justify-between gap-4 pb-6 border-b border-border">
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-text">
                    Local only
                  </div>
                  <p className="text-xs text-text-muted">
                    Blocks all requests to non-localhost endpoints so your manuscript never leaves this device.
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
                    const providerModels =
                      modelsByProvider[current?.providerId] || [];
                    const selectedProvider = settings.providers.find(
                      (p) => p.id === current?.providerId
                    );
                    const isCloud =
                      selectedProvider &&
                      !isLocalhostEndpoint(selectedProvider.baseUrl);

                    return (
                      <div
                        key={role}
                        className="py-3 flex flex-wrap items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-text">
                            {label}
                          </div>
                          <div className="text-xs text-text-muted">{hint}</div>
                          {isCloud && (
                            <div className="text-xs text-warning mt-0.5">
                              Your text will be sent to{' '}
                              {extractEndpointHost(selectedProvider.baseUrl)}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            value={current?.providerId || ''}
                            onChange={async (e) => {
                              const pid = e.target.value;
                              const list = modelsByProvider[pid] || [];
                              const nextModel = list[0]?.id || current?.model || '';
                              const next = await modelsBridge.assignRole(role, {
                                providerId: pid,
                                model: nextModel,
                              });
                              setSettings(next);
                            }}
                            aria-label={`${label} provider`}
                            className="px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                          >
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
                                const next = await modelsBridge.assignRole(role, {
                                  providerId: current.providerId,
                                  model: e.target.value,
                                });
                                setSettings(next);
                              }}
                              aria-label={`${label} model`}
                              className="w-48 px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                            >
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
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={current?.model || ''}
                              onChange={async (e) => {
                                const next = await modelsBridge.assignRole(role, {
                                  providerId: current.providerId,
                                  model: e.target.value,
                                });
                                setSettings(next);
                              }}
                              aria-label={`${label} model name`}
                              placeholder="Model name"
                              className="w-48 px-2.5 py-1.5 rounded-control border border-border bg-surface text-xs text-text outline-none"
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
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
                      const blocked = settings.localOnly && !isLocal;

                      return (
                        <div
                          key={p.id}
                          className="rounded-surface border border-border bg-surface/50 p-4 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-medium text-text">
                                  {p.name}
                                </span>
                                <span className="text-xs text-text-muted">
                                  {p.type}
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
                              className={`text-xs tabular-nums ${
                                health.ok ? 'text-success' : 'text-danger'
                              }`}
                            >
                              {health.ok
                                ? `Connected · ${health.modelsCount ?? 0} models · ${health.latencyMs}ms`
                                : health.error || 'Connection failed'}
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
                      value={formApiKey}
                      onChange={(e) => {
                        setFormApiKey(e.target.value);
                        setFormClearKey(false);
                      }}
                      placeholder={
                        editingExistingMask && !formClearKey
                          ? `Saved (${editingExistingMask}) — leave blank to keep`
                          : 'Optional for local servers'
                      }
                      className="w-full px-3 py-1.5 rounded-control border border-border bg-bg text-sm text-text outline-none"
                    />
                  </div>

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
