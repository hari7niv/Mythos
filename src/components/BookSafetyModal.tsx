import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { bookStorageBridge } from '@/services/bookStorageBridge';
import { jobsBridge } from '@/services/jobsBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  BookBackupInfo,
  BookIntegrityReport,
  RebuildProgressEvent,
} from '@/types/studio';

interface BookSafetyModalProps {
  open: boolean;
  bookId: string | null;
  bookTitle?: string;
  initialIntegrityReport?: BookIntegrityReport | null;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatStamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export const BookSafetyModal: React.FC<BookSafetyModalProps> = ({
  open,
  bookId,
  bookTitle,
  initialIntegrityReport,
  onClose,
}) => {
  const { restoreBookFromBackup } = useStudioStore();

  const [integrity, setIntegrity] = useState<BookIntegrityReport | null>(
    initialIntegrityReport || null
  );
  const [backups, setBackups] = useState<BookBackupInfo[]>(
    initialIntegrityReport?.backups || []
  );
  const [rebuild, setRebuild] = useState<RebuildProgressEvent | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSafetyState = async () => {
    if (!bookId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [rep, bks, rb] = await Promise.all([
        bookStorageBridge.checkBookIntegrity(bookId),
        bookStorageBridge.listBackups(bookId),
        jobsBridge.getRebuildProgress(bookId),
      ]);
      setIntegrity(rep);
      setBackups(bks);
      setRebuild(rb);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !bookId) return;
    setStatusMsg(null);
    if (initialIntegrityReport) {
      setIntegrity(initialIntegrityReport);
      setBackups(initialIntegrityReport.backups);
    }
    void loadSafetyState();
  }, [open, bookId, initialIntegrityReport]);

  useEffect(() => {
    if (!open || !bookId) return;
    const unsub = jobsBridge.onRebuildProgress((ev) => {
      if (ev.bookId === bookId) {
        setRebuild(ev);
      }
    });
    return () => unsub();
  }, [open, bookId]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  if (!open || !bookId) return null;

  const isCorrupt = integrity && !integrity.ok;

  const handleCreateBackup = async () => {
    setBusyAction('backup');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const created = await bookStorageBridge.createBackup(bookId);
      if (created) {
        setStatusMsg(`Saved backup ${created.filename}`);
      }
      await loadSafetyState();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestore = async (filename: string) => {
    setBusyAction(filename);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const ok = await restoreBookFromBackup(bookId, filename);
      if (ok) {
        setStatusMsg(`Restored from ${filename}.`);
        onClose();
      } else {
        setErrorMsg('Could not restore the selected backup.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartRebuild = async () => {
    setBusyAction('rebuild');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const ev = await jobsBridge.rebuildAnalysis(bookId);
      setRebuild(ev);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelRebuild = async () => {
    setBusyAction('cancel-rebuild');
    try {
      const ev = await jobsBridge.cancelRebuildAnalysis(bookId);
      setRebuild(ev);
    } finally {
      setBusyAction(null);
    }
  };

  const handleResumeRebuild = async () => {
    setBusyAction('resume-rebuild');
    try {
      const ev = await jobsBridge.resumeRebuildAnalysis(bookId);
      setRebuild(ev);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Backups and data safety"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            {isCorrupt ? (
              <ShieldAlert className="w-4 h-4 text-danger" strokeWidth={1.5} />
            ) : (
              <Archive className="w-4 h-4 text-accent" strokeWidth={1.5} />
            )}
            <div>
              <h2 className="text-base font-semibold text-text">
                {isCorrupt
                  ? 'Book recovery required'
                  : 'Backups & rebuild analysis'}
              </h2>
              <p className="text-xs text-text-muted">
                {bookTitle ? `${bookTitle} · ` : ''}Automatic local SQLite snapshots (keeps last 5)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close backups modal"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {errorMsg && (
            <div className="p-3 rounded-surface border border-danger/40 bg-danger/10 text-xs text-danger">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="p-3 rounded-surface border border-border bg-surface text-xs text-text">
              {statusMsg}
            </div>
          )}

          {/* Integrity banner */}
          {integrity && (
            <div
              className={`flex items-start gap-2.5 p-3.5 rounded-surface border text-xs ${
                integrity.ok
                  ? 'border-border bg-surface/50 text-text'
                  : 'border-danger/40 bg-danger/10 text-text'
              }`}
            >
              {integrity.ok ? (
                <CheckCircle2
                  className="w-4 h-4 text-success shrink-0 mt-0.5"
                  strokeWidth={1.5}
                />
              ) : (
                <AlertTriangle
                  className="w-4 h-4 text-danger shrink-0 mt-0.5"
                  strokeWidth={1.5}
                />
              )}
              <div className="space-y-0.5">
                <div className="font-medium">
                  {integrity.ok
                    ? `Database integrity OK (quick_check: ok · schema v${integrity.schemaVersion})`
                    : 'Database integrity check failed'}
                </div>
                {integrity.error && (
                  <div className="text-danger">{integrity.error}</div>
                )}
                {!integrity.ok && (
                  <div className="text-text-muted">
                    Select a verified backup below to restore this book safely without losing earlier chapters.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Backups & Restore */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-text">
                Snapshots (up to 5 retained)
              </h3>
              {!isCorrupt && (
                <button
                  type="button"
                  disabled={busyAction !== null || loading}
                  onClick={() => void handleCreateBackup()}
                  className="px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                >
                  {busyAction === 'backup' ? 'Backing up…' : 'Create backup now'}
                </button>
              )}
            </div>

            {loading && backups.length === 0 ? (
              <p className="text-xs text-text-muted py-4">
                Checking snapshots…
              </p>
            ) : backups.length === 0 ? (
              <p className="text-xs text-text-muted py-4 border border-border rounded-surface px-4">
                No automatic backups recorded for this book yet. Backups are created automatically when opening and every 5 minutes during editing.
              </p>
            ) : (
              <div className="divide-y divide-border border border-border rounded-surface">
                {backups.map((b) => (
                  <div
                    key={b.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-text truncate">
                        {formatStamp(b.createdAt)}
                      </div>
                      <div className="text-text-muted tabular-nums">
                        {b.filename} · {formatBytes(b.sizeBytes)} ·{' '}
                        {b.integrityOk ? (
                          <span className="text-success">Verified</span>
                        ) : (
                          <span className="text-danger">Corrupt</span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!b.integrityOk || busyAction !== null}
                      onClick={() => void handleRestore(b.filename)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-40 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                      <span>
                        {busyAction === b.filename ? 'Restoring…' : 'Restore'}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Rebuild Analysis */}
          {!isCorrupt && (
            <section className="space-y-3 pt-4 border-t border-border">
              <div>
                <h3 className="text-sm font-semibold text-text">
                  Rebuild continuity analysis
                </h3>
                <p className="text-xs text-text-muted mt-0.5">
                  Wipes derived facts, events, relationships, issues, summaries, and embeddings, then re-analyzes every paragraph from your prose. Your manuscript text and dictionary stay untouched.
                </p>
              </div>

              {rebuild && rebuild.totalParagraphs > 0 && (
                <div className="rounded-surface border border-border bg-surface/40 p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-text font-medium">
                      {rebuild.message}
                    </span>
                    <span className="text-text-muted tabular-nums">
                      {rebuild.completedParagraphs}/{rebuild.totalParagraphs} ({rebuild.percent}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-surface overflow-hidden border border-border">
                    <div
                      className="h-full bg-accent transition-all duration-ui"
                      style={{ width: `${rebuild.percent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={
                    busyAction !== null || rebuild?.state === 'running'
                  }
                  onClick={() => void handleStartRebuild()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      rebuild?.state === 'running' ? 'animate-spin' : ''
                    }`}
                    strokeWidth={1.5}
                  />
                  <span>Rebuild analysis</span>
                </button>

                {rebuild?.state === 'running' && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleCancelRebuild()}
                    className="px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                  >
                    Pause / Cancel
                  </button>
                )}

                {(rebuild?.state === 'cancelled' ||
                  rebuild?.state === 'paused') &&
                  rebuild.remainingParagraphs > 0 && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleResumeRebuild()}
                      className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      Resume rebuild ({rebuild.remainingParagraphs} left)
                    </button>
                  )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
