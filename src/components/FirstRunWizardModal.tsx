import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  ExternalLink,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { modelsBridge } from '@/services/modelsBridge';
import type {
  DetectedLocalProvider,
  OnboardingExtractionTestResult,
} from '@/types/studio';

interface FirstRunWizardModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted: () => void;
  onOpenModels?: () => void;
}

export const FirstRunWizardModal: React.FC<FirstRunWizardModalProps> = ({
  open,
  onClose,
  onCompleted,
  onOpenModels,
}) => {
  const [scanning, setScanning] = useState(false);
  const [detected, setDetected] = useState<DetectedLocalProvider[]>([]);
  const [selectedKind, setSelectedKind] = useState<'ollama' | 'lmstudio' | null>(
    null
  );
  const [extractionModel, setExtractionModel] = useState('');
  const [embeddingsModel, setEmbeddingsModel] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] =
    useState<OnboardingExtractionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const runDetection = async () => {
    setScanning(true);
    setTestResult(null);
    setSaveError(null);
    try {
      const found = await modelsBridge.detectLocalProviders();
      setDetected(found);
      if (found.length > 0) {
        const first = found[0];
        setSelectedKind(first.kind);
        setExtractionModel(
          first.recommendedExtractionModel || first.models[0]?.id || ''
        );
        setEmbeddingsModel(first.recommendedEmbeddingsModel || '');
      } else {
        setSelectedKind(null);
        setExtractionModel('');
        setEmbeddingsModel('');
      }
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void runDetection();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  if (!open) return null;

  const activeDetected =
    detected.find((d) => d.kind === selectedKind) || detected[0] || null;

  const ensureProviderSaved = async (
    target: DetectedLocalProvider
  ): Promise<string> => {
    const current = await modelsBridge.getSettings();
    const existing = current.providers.find(
      (p) =>
        p.baseUrl.replace(/\/+$/, '').toLowerCase() ===
        target.baseUrl.replace(/\/+$/, '').toLowerCase()
    );
    const nextState = await modelsBridge.saveProvider({
      id: existing?.id,
      name: target.name,
      type: target.kind === 'ollama' ? 'ollama' : 'openai-compatible',
      baseUrl: target.baseUrl,
      enabled: true,
    });
    const saved =
      nextState.providers.find(
        (p) =>
          p.baseUrl.replace(/\/+$/, '').toLowerCase() ===
          target.baseUrl.replace(/\/+$/, '').toLowerCase()
      ) || nextState.providers[nextState.providers.length - 1];
    if (!saved) {
      throw new Error('Could not save detected provider.');
    }
    return saved.id;
  };

  const handleSelectProvider = (item: DetectedLocalProvider) => {
    setSelectedKind(item.kind);
    setExtractionModel(
      item.recommendedExtractionModel || item.models[0]?.id || ''
    );
    setEmbeddingsModel(item.recommendedEmbeddingsModel || '');
    setTestResult(null);
  };

  const handleTestExtraction = async () => {
    if (!activeDetected || !extractionModel.trim()) return;
    setTesting(true);
    setSaveError(null);
    try {
      const providerId = await ensureProviderSaved(activeDetected);
      const res = await modelsBridge.testSampleExtraction(
        providerId,
        extractionModel.trim()
      );
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        sampleParagraph: '',
        facts: [],
        entities: [],
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndFinish = async () => {
    if (!activeDetected || !extractionModel.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const providerId = await ensureProviderSaved(activeDetected);
      const current = await modelsBridge.getSettings();

      await modelsBridge.assignRole('extraction', {
        ...current.roles.extraction,
        providerId,
        model: extractionModel.trim(),
      });
      await modelsBridge.assignRole('verification', {
        ...current.roles.verification,
        providerId,
        model: extractionModel.trim(),
      });
      await modelsBridge.assignRole('askStory', {
        ...current.roles.askStory,
        providerId,
        model: extractionModel.trim(),
      });
      if (embeddingsModel.trim()) {
        await modelsBridge.assignRole('embeddings', {
          ...current.roles.embeddings,
          providerId,
          model: embeddingsModel.trim(),
        });
      }

      await modelsBridge.setOnboardingCompleted(true);
      onCompleted();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    try {
      await modelsBridge.setOnboardingCompleted(true);
    } catch {
      // Non-fatal
    }
    onClose();
  };

  const nonEmbeddingModels =
    activeDetected?.models.filter((m) => m.type !== 'embeddings') || [];
  const embeddingModels =
    activeDetected?.models.filter(
      (m) =>
        m.type === 'embeddings' ||
        /embed|bge|minilm|e5/i.test(`${m.id} ${m.name}`)
    ) || [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Set up local AI"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-4 h-4 text-accent" strokeWidth={1.5} />
            <div>
              <h2 className="text-base font-semibold text-text">
                Set up AI continuity engine
              </h2>
              <p className="text-xs text-text-muted">
                Connect a local model so Mythos can track facts and spot contradictions. AI never edits your prose.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup wizard"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Detect Header */}
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs text-text-muted">
              Checks local loopback ports only (Ollama on 127.0.0.1:11434 and LM Studio on 127.0.0.1:1234).
            </div>
            <button
              type="button"
              onClick={() => void runDetection()}
              disabled={scanning}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-surface text-xs font-medium text-text hover:bg-border/40 transition-colors duration-ui disabled:opacity-50 shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
              <span>{scanning ? 'Detecting…' : 'Detect local AI'}</span>
            </button>
          </div>

          {scanning ? (
            <div className="py-10 text-center text-sm text-text-muted border border-border rounded-surface bg-surface/40">
              Scanning 127.0.0.1:11434 and 127.0.0.1:1234…
            </div>
          ) : detected.length === 0 ? (
            <div className="space-y-4 rounded-surface border border-border bg-surface/40 p-5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="w-4 h-4 text-warning shrink-0 mt-0.5"
                  strokeWidth={1.5}
                />
                <div className="space-y-1">
                  <div className="text-sm font-medium text-text">
                    No local AI runtime detected
                  </div>
                  <p className="text-xs text-text-muted">
                    You can still write normally right away. To enable continuity tracking locally, install and start one of the runtimes below, then click Detect local AI.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-surface border border-border bg-bg p-3.5 space-y-2">
                  <div className="font-semibold text-text">Ollama</div>
                  <p className="text-text-muted">
                    Install Ollama, then pull a chat/extraction model such as{' '}
                    <code className="text-text">qwen2.5:7b-instruct</code> and optionally{' '}
                    <code className="text-text">nomic-embed-text</code>.
                  </p>
                  <a
                    href="https://ollama.com/download"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                  >
                    <span>ollama.com/download</span>
                    <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                  </a>
                </div>

                <div className="rounded-surface border border-border bg-bg p-3.5 space-y-2">
                  <div className="font-semibold text-text">LM Studio</div>
                  <p className="text-text-muted">
                    Install LM Studio, download an instruct model, and start the Local Server on port 1234.
                  </p>
                  <a
                    href="https://lmstudio.ai"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                  >
                    <span>lmstudio.ai</span>
                    <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                  </a>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Detected Runtimes */}
              <div className="space-y-2">
                <span className="text-xs font-medium text-text-muted">
                  Detected local runtimes
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {detected.map((item) => {
                    const selected = activeDetected?.kind === item.kind;
                    return (
                      <button
                        key={item.kind}
                        type="button"
                        onClick={() => handleSelectProvider(item)}
                        className={`text-left p-3 rounded-surface border transition-colors duration-ui ${
                          selected
                            ? 'border-accent bg-surface'
                            : 'border-border bg-bg hover:bg-surface/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-text">
                            {item.name}
                          </span>
                          <span className="text-xs text-success tabular-nums">
                            {item.latencyMs}ms
                          </span>
                        </div>
                        <div className="text-xs text-text-muted mt-0.5 truncate">
                          {item.baseUrl} · {item.models.length}{' '}
                          {item.models.length === 1 ? 'model' : 'models'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Model Recommendations */}
              {activeDetected && (
                <div className="space-y-3 rounded-surface border border-border bg-surface/40 p-4">
                  {activeDetected.models.length === 0 ? (
                    <p className="text-xs text-warning">
                      {activeDetected.name} is running, but no models are installed yet. Pull a model in Ollama or load one in LM Studio, then click Detect local AI.
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="text-xs font-medium text-text block">
                            Extraction &amp; reasoning model
                            {activeDetected.recommendedExtractionModel && (
                              <span className="text-text-muted font-normal">
                                {' '}
                                (recommended: {activeDetected.recommendedExtractionModel})
                              </span>
                            )}
                          </span>
                          <select
                            value={extractionModel}
                            onChange={(e) => {
                              setExtractionModel(e.target.value);
                              setTestResult(null);
                            }}
                            aria-label="Wizard extraction model"
                            className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-xs text-text outline-none"
                          >
                            <option value="">Choose a model…</option>
                            {(nonEmbeddingModels.length > 0
                              ? nonEmbeddingModels
                              : activeDetected.models
                            ).map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                                {m.state === 'loaded' ? ' · loaded' : ''}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="space-y-1">
                          <span className="text-xs font-medium text-text block">
                            Embeddings model (optional)
                          </span>
                          <select
                            value={embeddingsModel}
                            onChange={(e) => setEmbeddingsModel(e.target.value)}
                            aria-label="Wizard embeddings model"
                            className="w-full px-2.5 py-1.5 rounded-control border border-border bg-bg text-xs text-text outline-none"
                          >
                            <option value="">Unassigned</option>
                            {embeddingModels.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <span className="text-xs text-text-muted">
                          Run a quick test on a built-in paragraph before saving.
                        </span>
                        <button
                          type="button"
                          disabled={testing || !extractionModel.trim()}
                          onClick={() => void handleTestExtraction()}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                        >
                          <Sparkles className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>{testing ? 'Testing…' : 'Test extraction'}</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Sample Extraction Output */}
              {testResult && (
                <div className="rounded-surface border border-border bg-bg p-4 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      {testResult.ok ? (
                        <>
                          <CheckCircle2
                            className="w-4 h-4 text-success"
                            strokeWidth={1.5}
                          />
                          <span className="text-success">
                            Sample extraction succeeded
                          </span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle
                            className="w-4 h-4 text-danger"
                            strokeWidth={1.5}
                          />
                          <span className="text-danger">
                            Sample extraction failed
                          </span>
                        </>
                      )}
                    </div>
                    <div className="text-text-muted tabular-nums">
                      {testResult.latencyMs}ms
                      {typeof testResult.tokensPerSec === 'number'
                        ? ` · ${testResult.tokensPerSec} tok/s`
                        : ''}
                    </div>
                  </div>

                  {testResult.error ? (
                    <p className="text-danger">{testResult.error}</p>
                  ) : (
                    <>
                      {testResult.entities.length > 0 && (
                        <div className="text-text-muted">
                          Entities:{' '}
                          <span className="text-text">
                            {testResult.entities
                              .map((e) => `${e.surface} (${e.category})`)
                              .join(', ')}
                          </span>
                        </div>
                      )}
                      {testResult.facts.length > 0 ? (
                        <div className="space-y-1">
                          <div className="text-text-muted">
                            Grounded facts ({testResult.facts.length}):
                          </div>
                          <ul className="space-y-1 pl-3 border-l border-border">
                            {testResult.facts.slice(0, 6).map((f, idx) => (
                              <li key={idx} className="text-text">
                                <span className="font-medium">{f.entity}</span>{' '}
                                · {f.attribute}:{' '}
                                <span className="font-medium">{f.value}</span>{' '}
                                <span className="text-text-muted">
                                  (“{f.evidence}”)
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <p className="text-text-muted">
                          JSON validated with {testResult.entities.length} entities detected.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {saveError && <p className="text-xs text-danger">{saveError}</p>}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-border flex items-center justify-between gap-3 shrink-0 bg-surface/30">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSkip()}
              className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text"
            >
              Skip for now
            </button>
            {onOpenModels && (
              <button
                type="button"
                onClick={onOpenModels}
                className="px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface"
              >
                Advanced model settings
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={saving || !activeDetected || !extractionModel.trim()}
            onClick={() => void handleSaveAndFinish()}
            className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save & finish'}
          </button>
        </div>
      </div>
    </div>
  );
};
