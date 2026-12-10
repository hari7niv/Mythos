import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  GitMerge,
  Loader2,
  Pause,
  Play,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import { entitiesBridge } from '@/services/entitiesBridge';
import { jobsBridge } from '@/services/jobsBridge';
import type {
  BookScanEstimate,
  BookScanProgress,
  EntityReviewBundle,
  ScanMode,
} from '@/types/studio';

interface ScanBookModalProps {
  open: boolean;
  bookId: string | null;
  bookTitle?: string;
  onClose: () => void;
  onScanComplete?: () => void;
  onOpenModels?: () => void;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '< 1 min';
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))} sec`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `~${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `~${hrs}h ${rem}m` : `~${hrs}h`;
}

export const ScanBookModal: React.FC<ScanBookModalProps> = ({
  open,
  bookId,
  bookTitle,
  onClose,
  onScanComplete,
  onOpenModels,
}) => {
  const [estimate, setEstimate] = useState<BookScanEstimate | null>(null);
  const [progress, setProgress] = useState<BookScanProgress | null>(null);
  const [bundle, setBundle] = useState<EntityReviewBundle | null>(null);
  const [mode, setMode] = useState<ScanMode>('full');
  const [reviewEntitiesBeforeChecks, setReviewEntitiesBeforeChecks] =
    useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadInitialState = async () => {
    if (!bookId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [est, prog] = await Promise.all([
        jobsBridge.getBookScanEstimate(bookId),
        jobsBridge.getBookScanProgress(bookId),
      ]);
      setEstimate(est);
      setProgress(prog);
      if (prog.mode) setMode(prog.mode);
      if (prog.state === 'entity-review') {
        const b = await entitiesBridge.getReviewBundle(bookId);
        setBundle(b);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !bookId) return;
    setSelectedIds(new Set());
    setMergeTargets({});
    void loadInitialState();

    const unsub = jobsBridge.onScanProgress((ev) => {
      if (ev.bookId !== bookId) return;
      setProgress(ev);
      if (ev.state === 'entity-review') {
        void entitiesBridge.getReviewBundle(bookId).then(setBundle);
      }
      if (ev.state === 'done') {
        onScanComplete?.();
      }
    });
    return () => {
      unsub();
    };
  }, [open, bookId]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const mergeOptionsByCategory = useMemo(() => {
    const map = new Map<string, Array<{ id: string; name: string }>>();
    if (!bundle) return map;
    for (const c of bundle.confirmed) {
      const arr = map.get(c.category) ?? [];
      arr.push({ id: c.id, name: c.name });
      map.set(c.category, arr);
    }
    for (const s of bundle.suggested) {
      const arr = map.get(s.category) ?? [];
      arr.push({ id: s.id, name: `${s.name} (detected)` });
      map.set(s.category, arr);
    }
    return map;
  }, [bundle]);

  if (!open || !bookId) return null;

  const currentState = progress?.state ?? 'idle';

  const handleStartScan = async () => {
    setBusy('start');
    setErrorMsg(null);
    try {
      const next = await jobsBridge.startBookScan(bookId, mode, {
        reviewEntitiesBeforeChecks,
      });
      setProgress(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handlePause = async () => {
    setBusy('pause');
    try {
      setProgress(await jobsBridge.pauseBookScan(bookId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleResume = async () => {
    setBusy('resume');
    try {
      setProgress(await jobsBridge.resumeBookScan(bookId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    setBusy('cancel');
    try {
      setProgress(await jobsBridge.cancelBookScan(bookId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const applyBulkEntities = async (
    payload: Parameters<typeof entitiesBridge.bulkResolveSuggested>[1],
    actionKey: string
  ) => {
    setBusy(actionKey);
    setErrorMsg(null);
    try {
      const updated = await entitiesBridge.bulkResolveSuggested(bookId, payload);
      setBundle(updated);
      setSelectedIds(new Set());
      setProgress((prev) =>
        prev
          ? { ...prev, unreviewedEntityCount: updated.suggested.length }
          : prev
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleFinishEntityReview = async () => {
    setBusy('finish-review');
    setErrorMsg(null);
    try {
      const next = await jobsBridge.finishEntityReview(bookId);
      setProgress(next);
      if (next.state === 'done') {
        onScanComplete?.();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (!bundle) return;
    if (selectedIds.size === bundle.suggested.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(bundle.suggested.map((s) => s.id)));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Scan whole book"
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-text">
              {currentState === 'entity-review'
                ? 'Review detected characters & places'
                : currentState === 'checking-continuity'
                  ? 'Running continuity checks'
                  : 'Scan whole book'}
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              {bookTitle ? `${bookTitle} · ` : ''}
              {estimate
                ? `${estimate.totalWords.toLocaleString()} words across ${estimate.chapters.length} chapter${estimate.chapters.length === 1 ? '' : 's'}`
                : 'Background continuity analysis'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scan dialog"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {errorMsg && (
            <div className="px-3.5 py-2.5 rounded-surface border border-danger/30 bg-danger/10 text-xs text-danger flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-text-muted">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Calculating manuscript estimate…</span>
            </div>
          ) : currentState === 'entity-review' ? (
            /* STEP 2: Entity Review */
            <div className="space-y-4">
              <div className="rounded-surface border border-border bg-surface px-3.5 py-2.5 text-xs text-text-muted">
                Confirm real entities and merge nicknames before continuity rules
                run so duplicate names do not create false flags.
              </div>

              {bundle && bundle.mergeSuggestions.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-medium text-text flex items-center gap-1.5">
                      <GitMerge className="w-3.5 h-3.5 text-accent" />
                      Suggested alias merges ({bundle.mergeSuggestions.length})
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void applyBulkEntities(
                          {
                            mergePairs: bundle.mergeSuggestions.map((m) => ({
                              suggestedId: m.suggestedId,
                              targetEntityId: m.targetEntityId,
                            })),
                          },
                          'merge-all'
                        )
                      }
                      className="text-xs font-medium text-accent hover:underline disabled:opacity-50"
                    >
                      Accept all suggestions
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {bundle.mergeSuggestions.map((m) => (
                      <div
                        key={`${m.suggestedId}->${m.targetEntityId}`}
                        className="flex items-center justify-between gap-3 px-3 py-2 rounded-surface border border-border bg-bg text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-text">
                            “{m.suggestedName}”
                          </span>{' '}
                          <span className="text-text-muted">looks like</span>{' '}
                          <span className="font-medium text-text">
                            “{m.targetName}”
                          </span>
                          <div className="text-[11px] text-text-muted mt-0.5">
                            {m.reason} · {Math.round(m.confidence * 100)}% match
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void applyBulkEntities(
                              {
                                mergePairs: [
                                  {
                                    suggestedId: m.suggestedId,
                                    targetEntityId: m.targetEntityId,
                                  },
                                ],
                              },
                              `merge-${m.suggestedId}`
                            )
                          }
                          className="shrink-0 px-2.5 py-1 rounded-control bg-surface border border-border text-text hover:bg-bg font-medium disabled:opacity-50"
                        >
                          Merge
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {bundle && bundle.suggested.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-text cursor-pointer">
                      <input
                        type="checkbox"
                        checked={
                          bundle.suggested.length > 0 &&
                          selectedIds.size === bundle.suggested.length
                        }
                        onChange={toggleSelectAll}
                        className="rounded border-border"
                      />
                      <span>
                        Detected entities ({bundle.suggested.length})
                      </span>
                    </label>
                    {selectedIds.size > 0 && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void applyBulkEntities(
                              { confirmIds: Array.from(selectedIds) },
                              'bulk-confirm'
                            )
                          }
                          className="px-2.5 py-1 rounded-control bg-accent text-bg text-xs font-medium disabled:opacity-50"
                        >
                          Confirm selected ({selectedIds.size})
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void applyBulkEntities(
                              { ignoreIds: Array.from(selectedIds) },
                              'bulk-ignore'
                            )
                          }
                          className="px-2.5 py-1 rounded-control border border-border bg-surface text-text text-xs font-medium disabled:opacity-50"
                        >
                          Ignore selected
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="divide-y divide-border rounded-surface border border-border overflow-hidden">
                    {bundle.suggested.map((s) => {
                      const mergeCandidates = (
                        mergeOptionsByCategory.get(s.category) ?? []
                      ).filter((opt) => opt.id !== s.id);
                      const chosenTarget = mergeTargets[s.id] ?? '';

                      return (
                        <div
                          key={s.id}
                          className="px-3 py-2.5 bg-bg flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <label className="flex items-center gap-2.5 min-w-0 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(s.id)}
                              onChange={() => toggleSelect(s.id)}
                              className="rounded border-border"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-text truncate">
                                  {s.name}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-surface text-[10px] uppercase tracking-wider text-text-muted">
                                  {s.category}
                                </span>
                              </div>
                              {s.aliases.length > 0 && (
                                <div className="text-[11px] text-text-muted truncate">
                                  Aliases: {s.aliases.join(', ')}
                                </div>
                              )}
                            </div>
                          </label>

                          <div className="flex items-center gap-1.5">
                            {mergeCandidates.length > 0 && (
                              <div className="flex items-center gap-1">
                                <select
                                  aria-label={`Merge ${s.name} into`}
                                  value={chosenTarget}
                                  onChange={(e) =>
                                    setMergeTargets((prev) => ({
                                      ...prev,
                                      [s.id]: e.target.value,
                                    }))
                                  }
                                  className="px-2 py-1 rounded-control border border-border bg-surface text-xs text-text max-w-[140px]"
                                >
                                  <option value="">Merge into…</option>
                                  {mergeCandidates.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name}
                                    </option>
                                  ))}
                                </select>
                                {chosenTarget && (
                                  <button
                                    type="button"
                                    disabled={Boolean(busy)}
                                    onClick={() =>
                                      void applyBulkEntities(
                                        {
                                          mergePairs: [
                                            {
                                              suggestedId: s.id,
                                              targetEntityId: chosenTarget,
                                            },
                                          ],
                                        },
                                        `merge-pick-${s.id}`
                                      )
                                    }
                                    className="px-2 py-1 rounded-control bg-surface border border-border text-text hover:bg-bg"
                                  >
                                    Go
                                  </button>
                                )}
                              </div>
                            )}

                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() =>
                                void applyBulkEntities(
                                  { confirmIds: [s.id] },
                                  `confirm-${s.id}`
                                )
                              }
                              className="px-2 py-1 rounded-control bg-surface border border-border text-text hover:text-accent font-medium"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() =>
                                void applyBulkEntities(
                                  { ignoreIds: [s.id] },
                                  `ignore-${s.id}`
                                )
                              }
                              className="px-2 py-1 rounded-control text-text-muted hover:text-text"
                            >
                              Ignore
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="py-6 text-center rounded-surface border border-border bg-surface text-xs text-text-muted">
                  <Users className="w-5 h-5 mx-auto mb-1.5 text-success" />
                  All detected entities reviewed. Ready to check continuity!
                </div>
              )}
            </div>
          ) : currentState === 'scanning' ||
            currentState === 'paused' ||
            currentState === 'checking-continuity' ? (
            /* PROGRESS VIEW */
            <div className="space-y-4">
              <div className="rounded-surface border border-border bg-surface p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-text">
                    {currentState === 'checking-continuity'
                      ? 'Checking continuity rules across manuscript…'
                      : currentState === 'paused'
                        ? progress?.pausedMessage || 'Scan paused'
                        : `Scanning (${progress?.mode === 'quick' ? 'Quick' : 'Full'} mode)…`}
                  </span>
                  <span className="tabular-nums text-text-muted">
                    {progress?.completedParagraphs ?? 0} /{' '}
                    {progress?.totalParagraphs ?? 0} paragraphs (
                    {progress?.percent ?? 0}%)
                  </span>
                </div>
                <div className="h-2 rounded-full bg-bg overflow-hidden border border-border">
                  <div
                    className="h-full bg-accent transition-all duration-300"
                    style={{ width: `${progress?.percent ?? 0}%` }}
                  />
                </div>
                {progress?.pausedReason === 'no-model' && onOpenModels && (
                  <div className="pt-1 flex items-center justify-between text-xs text-warning">
                    <span>No extraction model is configured.</span>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenModels();
                      }}
                      className="font-medium underline"
                    >
                      Configure models
                    </button>
                  </div>
                )}
              </div>

              {progress && progress.chapters.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-text-muted">
                    Progress by chapter
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-border rounded-surface border border-border">
                    {progress.chapters.map((ch) => (
                      <div
                        key={ch.chapterId}
                        className="px-3 py-2 flex items-center justify-between text-xs bg-bg"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {ch.status === 'done' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" />
                          ) : ch.status === 'running' ? (
                            <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" />
                          ) : (
                            <span className="w-3.5 h-3.5 rounded-full border border-border shrink-0" />
                          )}
                          <span className="text-text truncate">
                            Ch. {ch.chapterNumber}: {ch.title}
                          </span>
                        </div>
                        <span className="tabular-nums text-text-muted shrink-0">
                          {ch.completedParagraphs}/{ch.totalParagraphs}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : currentState === 'done' ? (
            /* DONE VIEW */
            <div className="py-6 text-center space-y-2 rounded-surface border border-border bg-surface px-4">
              <CheckCircle2 className="w-7 h-7 text-success mx-auto" />
              <div className="text-sm font-medium text-text">
                Whole-book scan complete
              </div>
              <p className="text-xs text-text-muted">
                {progress?.issuesFound ?? 0} open continuity{' '}
                {(progress?.issuesFound ?? 0) === 1 ? 'issue' : 'issues'} found
                across {progress?.totalParagraphs ?? 0} paragraphs.
              </p>
            </div>
          ) : (
            /* SETUP / ESTIMATE VIEW (idle or cancelled) */
            <div className="space-y-4">
              {currentState === 'cancelled' && progress && (
                <div className="px-3.5 py-2.5 rounded-surface border border-border bg-surface text-xs text-text-muted flex items-center justify-between">
                  <span>
                    Previous scan cancelled at {progress.completedParagraphs}/
                    {progress.totalParagraphs} paragraphs.
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleResume()}
                    className="font-medium text-accent hover:underline"
                  >
                    Resume remaining
                  </button>
                </div>
              )}

              {estimate && estimate.totalParagraphs === 0 ? (
                <div className="py-8 text-center rounded-surface border border-border bg-surface text-xs text-text-muted">
                  This book has no paragraphs to scan yet. Write or import text
                  first.
                </div>
              ) : (
                <>
                  <div className="rounded-surface border border-border bg-surface p-3.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-medium text-text">
                        Manuscript scope
                      </div>
                      <div className="text-text-muted mt-0.5">
                        {estimate?.totalParagraphs.toLocaleString() ?? 0}{' '}
                        paragraphs ·{' '}
                        {estimate?.totalWords.toLocaleString() ?? 0} words
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-medium text-text tabular-nums">
                        {estimate?.measuredTokensPerSec
                          ? `${estimate.measuredTokensPerSec.toFixed(1)} tok/s`
                          : 'Baseline estimate'}
                      </div>
                      <div className="text-text-muted mt-0.5">
                        {estimate?.measuredTokensPerSec
                          ? 'Measured model speed'
                          : 'Run model test to calibrate'}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setMode('quick')}
                      className={`text-left p-3.5 rounded-surface border transition-colors duration-ui ${
                        mode === 'quick'
                          ? 'border-accent bg-surface'
                          : 'border-border bg-bg hover:bg-surface/60'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-text">
                          Quick scan
                        </span>
                        <span className="text-xs font-medium text-accent tabular-nums">
                          {formatDuration(estimate?.quickEstimatedSeconds ?? 0)}
                        </span>
                      </div>
                      <p className="text-xs text-text-muted mt-1">
                        Extracts character traits, status &amp; locations only.
                        Best for fast eye-color, life-status &amp; location checks.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setMode('full')}
                      className={`text-left p-3.5 rounded-surface border transition-colors duration-ui ${
                        mode === 'full'
                          ? 'border-accent bg-surface'
                          : 'border-border bg-bg hover:bg-surface/60'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-text">
                          Full scan
                        </span>
                        <span className="text-xs font-medium text-accent tabular-nums">
                          {formatDuration(estimate?.fullEstimatedSeconds ?? 0)}
                        </span>
                      </div>
                      <p className="text-xs text-text-muted mt-1">
                        Extracts traits, states, timeline events, relationships &amp;
                        search embeddings.
                      </p>
                    </button>
                  </div>

                  <label className="flex items-start gap-2.5 text-xs text-text cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={reviewEntitiesBeforeChecks}
                      onChange={(e) =>
                        setReviewEntitiesBeforeChecks(e.target.checked)
                      }
                      className="mt-0.5 rounded border-border"
                    />
                    <span>
                      Pause for character &amp; place review before running
                      continuity checks (recommended so nicknames merge first)
                    </span>
                  </label>
                </>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-border bg-surface/50 flex items-center justify-between gap-3">
          {currentState === 'entity-review' ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text"
              >
                Finish later
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handleFinishEntityReview()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                Run continuity checks
              </button>
            </>
          ) : currentState === 'scanning' || currentState === 'paused' ? (
            <>
              <div className="flex items-center gap-2">
                {currentState === 'scanning' ? (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handlePause()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleResume()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95 disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleCancel()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-danger hover:bg-surface disabled:opacity-50"
                >
                  <Square className="w-3 h-3" />
                  Cancel
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text hover:bg-bg border border-border"
              >
                Continue writing in background
              </button>
            </>
          ) : currentState === 'checking-continuity' ? (
            <div className="w-full flex items-center justify-end text-xs text-text-muted">
              <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
              Finalizing continuity report…
            </div>
          ) : currentState === 'done' ? (
            <>
              <button
                type="button"
                onClick={() => void handleStartScan()}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text"
              >
                Scan again
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95"
              >
                Done
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text"
              >
                Not now
              </button>
              <button
                type="button"
                disabled={
                  loading ||
                  Boolean(busy) ||
                  !estimate ||
                  estimate.totalParagraphs === 0
                }
                onClick={() => void handleStartScan()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Start {mode === 'quick' ? 'quick' : 'full'} scan
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
