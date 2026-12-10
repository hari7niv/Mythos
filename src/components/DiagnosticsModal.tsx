import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Loader2,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import type { DiagnosticsReport, ModelRole } from '@/types/studio';

interface DiagnosticsModalProps {
  open: boolean;
  bookId: string | null;
  onClose: () => void;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DiagnosticsModal: React.FC<DiagnosticsModalProps> = ({
  open,
  bookId,
  onClose,
}) => {
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (!window.electronAPI?.diagnostics?.getReport) {
        throw new Error('Diagnostics API requires Electron desktop runtime.');
      }
      const data = await window.electronAPI.diagnostics.getReport(bookId);
      setReport(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    void loadReport();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loadReport, onClose]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setErrorMsg('Could not access system clipboard.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Diagnostics"
    >
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden">
        <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-accent" />
            <div>
              <h2 className="text-base font-semibold text-text">
                System diagnostics
              </h2>
              <p className="text-xs text-text-muted">
                Provider health, queue, SQLite integrity, worker restarts, and
                sanitized logs (zero manuscript text)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadReport()}
              aria-label="Refresh diagnostics"
              className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close diagnostics"
              className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {errorMsg && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-surface border border-danger/30 bg-danger/10 text-danger flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading && !report ? (
            <div className="py-12 flex items-center justify-center gap-2 text-text-muted">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Collecting diagnostics…</span>
            </div>
          ) : report ? (
            <>
              {/* Worker + Queue + Database summary cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-surface border border-border bg-surface/50 p-3.5 space-y-1.5">
                  <div className="font-semibold text-text">Background worker</div>
                  <div className="text-text-muted">
                    Status:{' '}
                    <span
                      className={
                        report.workerState.alive
                          ? 'text-success font-medium'
                          : 'text-danger font-medium'
                      }
                    >
                      {report.workerState.alive ? 'Running' : 'Stopped'}
                    </span>
                  </div>
                  <div className="text-text-muted tabular-nums">
                    Restarts: <strong className="text-text">{report.workerState.totalRestarts}</strong>
                  </div>
                  {report.workerState.lastRestartReason && (
                    <div className="text-[11px] text-warning truncate" title={report.workerState.lastRestartReason}>
                      Last: {report.workerState.lastRestartReason}
                    </div>
                  )}
                </div>

                <div className="rounded-surface border border-border bg-surface/50 p-3.5 space-y-1.5">
                  <div className="font-semibold text-text">Analysis queue</div>
                  <div className="text-text-muted tabular-nums">
                    Pending: <strong className="text-text">{report.queueState.pendingCount}</strong> ·
                    Running: <strong className="text-text">{report.queueState.runningCount}</strong> ·
                    Failed: <strong className="text-text">{report.queueState.failedCount}</strong>
                  </div>
                  <div className="text-text-muted">
                    State:{' '}
                    <strong className="text-text">
                      {report.queueState.pausedMessage ||
                        (report.queueState.pausedReason
                          ? report.queueState.pausedReason
                          : 'Ready')}
                    </strong>
                  </div>
                </div>

                <div className="rounded-surface border border-border bg-surface/50 p-3.5 space-y-1.5">
                  <div className="font-semibold text-text flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-accent" />
                    SQLite database
                  </div>
                  <div className="text-text-muted tabular-nums">
                    Book size: <strong className="text-text">{formatBytes(report.database.sizeBytes)}</strong>{' '}
                    ({report.database.bookCount} books /{' '}
                    {formatBytes(report.database.totalLibraryBytes)})
                  </div>
                  <div className="text-text-muted">
                    Integrity:{' '}
                    <span
                      className={
                        report.database.integrityOk === false
                          ? 'text-danger font-medium'
                          : 'text-success font-medium'
                      }
                    >
                      {report.database.quickCheckResult || 'n/a'} (v
                      {report.database.schemaVersion ?? '?'}/v
                      {report.database.expectedVersion})
                    </span>
                  </div>
                </div>
              </div>

              {/* Providers health */}
              <div className="space-y-2">
                <div className="font-semibold uppercase tracking-wider text-[11px] text-text-muted flex items-center justify-between">
                  <span>Provider health</span>
                  <span>
                    Network:{' '}
                    {report.privacy.blockAllNetwork
                      ? 'Blocked (offline)'
                      : report.privacy.localOnly
                        ? 'Local-only'
                        : 'Cloud allowed'}
                  </span>
                </div>
                {report.providers.length === 0 ? (
                  <div className="rounded-surface border border-border bg-surface/40 px-3.5 py-2.5 text-text-muted">
                    No AI providers configured.
                  </div>
                ) : (
                  <div className="divide-y divide-border rounded-surface border border-border overflow-hidden">
                    {report.providers.map((p) => (
                      <div
                        key={p.id}
                        className="px-3.5 py-2.5 bg-bg flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-text flex items-center gap-2">
                            <Server className="w-3.5 h-3.5 text-text-muted shrink-0" />
                            <span>{p.name}</span>
                            <span className="text-[11px] font-mono text-text-muted truncate">
                              {p.baseUrl}
                            </span>
                          </div>
                          {!p.health.ok && (p.health.errorInfo?.message || p.health.error) && (
                            <div className="text-[11px] text-danger mt-0.5">
                              {p.health.errorInfo?.message || p.health.error}
                            </div>
                          )}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium shrink-0 ${
                            p.health.ok
                              ? 'bg-success/10 text-success border-success/25'
                              : 'bg-danger/10 text-danger border-danger/25'
                          }`}
                        >
                          {p.health.ok ? (
                            <>
                              <CheckCircle2 className="w-3 h-3" />
                              OK ({p.health.latencyMs}ms)
                            </>
                          ) : (
                            'Unreachable'
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Active models & settings */}
              <div className="space-y-2">
                <div className="font-semibold uppercase tracking-wider text-[11px] text-text-muted">
                  Active model roles &amp; settings
                </div>
                <div className="divide-y divide-border rounded-surface border border-border overflow-hidden">
                  {(['extraction', 'verification', 'askStory', 'embeddings'] as ModelRole[]).map(
                    (role) => {
                      const r = report.roles[role];
                      const warnKey = r?.providerId && r?.model ? `${r.providerId}::${r.model}` : '';
                      const promptOnlyWarn = Boolean(
                        warnKey && report.structuredOutputWarnings[warnKey]
                      );
                      return (
                        <div
                          key={role}
                          className="px-3.5 py-2 bg-bg flex flex-wrap items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-medium text-text capitalize">
                              {role}
                            </span>
                            <span className="text-text-muted ml-2 font-mono">
                              {r?.model || '(unassigned)'}
                            </span>
                            {promptOnlyWarn && (
                              <span className="ml-2 text-[11px] text-warning">
                                prompt-only JSON fallback active
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-text-muted tabular-nums">
                            ctx {r?.contextLength ?? 8192} · out {r?.maxOutputTokens ?? 1500} ·
                            temp {r?.temperature ?? 0.1} · mode {r?.structuredOutputMode ?? 'auto'}
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
              </div>

              {/* Last 50 sanitized errors */}
              <div className="space-y-2">
                <div className="flex items-center justify-between font-semibold uppercase tracking-wider text-[11px] text-text-muted">
                  <span>Last {report.recentErrors.length} errors (max 50)</span>
                  <span className="font-mono normal-case truncate max-w-xs" title={report.logFilePath}>
                    {report.logFilePath}
                  </span>
                </div>
                {report.recentErrors.length === 0 ? (
                  <div className="rounded-surface border border-border bg-surface/40 px-3.5 py-3 text-text-muted">
                    No errors or warnings logged.
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto divide-y divide-border rounded-surface border border-border">
                    {report.recentErrors.map((err) => (
                      <div key={err.id} className="px-3 py-2 bg-bg space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-danger">
                            [{err.scope}] {err.event}
                          </span>
                          <span className="text-[11px] text-text-muted tabular-nums">
                            {new Date(err.timestamp).toLocaleString()}
                          </span>
                        </div>
                        <div className="text-text-muted break-words">
                          {err.message}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="px-5 py-3 border-t border-border bg-surface/50 flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={!report}
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-success" />
                Copied diagnostics
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy diagnostics
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
