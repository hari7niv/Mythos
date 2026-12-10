import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  EyeOff,
  Filter,
  HelpCircle,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  CanonConflict,
  ConfidenceLabel,
  ConflictRuleKind,
  IntentionalReason,
} from '@/types/studio';

function isConflictOpen(c: CanonConflict): boolean {
  if (c.dbStatus) return c.dbStatus === 'open';
  return c.status === 'contradiction';
}

export function getConfidenceLabel(c: CanonConflict): ConfidenceLabel {
  if (c.isMaybe || c.verdict === 'unclear') return 'Maybe';
  const score = c.confidence ?? 0.85;
  if (score >= 0.88) return 'High';
  if (score >= 0.72) return 'Medium';
  return 'Maybe';
}

const RULE_LABELS: Record<ConflictRuleKind, string> = {
  trait_conflict: 'Permanent trait mismatch',
  state_conflict: 'State / attribute overlap',
  terminal_presence: 'Post-death appearance',
  impossible_transition: 'Impossible transition',
};

const CONFIDENCE_STYLES: Record<ConfidenceLabel, string> = {
  High: 'bg-danger/10 text-danger border-danger/25',
  Medium: 'bg-warning/10 text-warning border-warning/25',
  Maybe: 'bg-surface text-text-muted border-border',
};

export const ReviewInboxView: React.FC = () => {
  const {
    conflicts,
    precisionFeedback,
    refreshPrecisionFeedback,
    setActiveTab,
    jumpToCitation,
    resolveConflictUpdateCanon,
    resolveConflictIgnore,
    resolveConflictIntentional,
    openEntityDossier,
  } = useStudioStore();

  const [groupBy, setGroupBy] = useState<'character' | 'severity'>('character');
  const [filterRule, setFilterRule] = useState<'all' | ConflictRuleKind>('all');
  const [filterChapter, setFilterChapter] = useState<string>('all');
  const [filterConfidence, setFilterConfidence] = useState<'all' | ConfidenceLabel>('all');
  const [showReviewed, setShowReviewed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [intentionalMenuId, setIntentionalMenuId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    void refreshPrecisionFeedback();
  }, [refreshPrecisionFeedback]);

  const totalCount = conflicts.length;
  const reviewedCount = useMemo(
    () => conflicts.filter((c) => !isConflictOpen(c)).length,
    [conflicts]
  );

  const chapterOptions = useMemo(() => {
    const nums = new Set<number>();
    for (const c of conflicts) {
      if (c.chapterNumber) nums.add(c.chapterNumber);
      if (c.establishedFromChapter) nums.add(c.establishedFromChapter);
    }
    return Array.from(nums).sort((a, b) => a - b);
  }, [conflicts]);

  const filteredIssues = useMemo(() => {
    return conflicts.filter((c) => {
      if (!showReviewed && !isConflictOpen(c)) return false;
      if (filterRule !== 'all' && c.ruleTriggered !== filterRule) return false;
      if (filterConfidence !== 'all' && getConfidenceLabel(c) !== filterConfidence) {
        return false;
      }
      if (filterChapter !== 'all') {
        const ch = Number(filterChapter);
        if (c.chapterNumber !== ch && c.establishedFromChapter !== ch) {
          return false;
        }
      }
      return true;
    });
  }, [conflicts, showReviewed, filterRule, filterConfidence, filterChapter]);

  const groupedSections = useMemo(() => {
    if (groupBy === 'severity') {
      const buckets: Record<ConfidenceLabel, CanonConflict[]> = {
        High: [],
        Medium: [],
        Maybe: [],
      };
      for (const c of filteredIssues) {
        buckets[getConfidenceLabel(c)].push(c);
      }
      return (['High', 'Medium', 'Maybe'] as ConfidenceLabel[])
        .filter((k) => buckets[k].length > 0)
        .map((k) => ({
          key: `sev-${k}`,
          title: `${k} confidence`,
          subtitle:
            k === 'High'
              ? 'Strong deterministic conflict match'
              : k === 'Medium'
                ? 'Likely contradiction worth checking'
                : 'Ambiguous or unclear context',
          items: buckets[k],
        }));
    }

    const byChar = new Map<string, { name: string; items: CanonConflict[] }>();
    for (const c of filteredIssues) {
      const key = c.entityId || c.entityName || 'unknown';
      const bucket = byChar.get(key) || {
        name: c.entityName || 'Unassigned entity',
        items: [],
      };
      bucket.items.push(c);
      byChar.set(key, bucket);
    }
    return Array.from(byChar.entries())
      .sort((a, b) => b[1].items.length - a[1].items.length)
      .map(([key, bucket]) => ({
        key: `char-${key}`,
        title: bucket.name,
        subtitle: `${bucket.items.length} ${bucket.items.length === 1 ? 'issue' : 'issues'}`,
        items: bucket.items,
      }));
  }, [filteredIssues, groupBy]);

  const flatOrdered = useMemo(
    () => groupedSections.flatMap((s) => s.items),
    [groupedSections]
  );

  useEffect(() => {
    if (flatOrdered.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !flatOrdered.some((c) => c.id === selectedId)) {
      setSelectedId(flatOrdered[0].id);
    }
  }, [flatOrdered, selectedId]);

  const jumpToConflict = (conflict: CanonConflict) => {
    if (conflict.sceneId) {
      useStudioStore.setState({
        highlightConflictWord: {
          sceneId: conflict.sceneId,
          word: conflict.conflictingText,
          nonce: Date.now(),
        },
      });
      jumpToCitation(conflict.sceneId, conflict.paragraphIndex || 1);
      setActiveTab('write');
    }
  };

  const jumpToEstablished = (conflict: CanonConflict) => {
    if (conflict.sceneAId && !conflict.sourceBookId) {
      jumpToCitation(conflict.sceneAId, conflict.paragraphAIndex || 1);
      setActiveTab('write');
    }
  };

  const runAction = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    setErrorMsg(null);
    try {
      await fn();
      setIntentionalMenuId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  // Keyboard navigation: J / K / A / I / Enter
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (flatOrdered.length === 0) return;

      const idx = Math.max(
        0,
        flatOrdered.findIndex((c) => c.id === selectedId)
      );
      const current = flatOrdered[idx];

      if (e.key === 'j' || e.key === 'J' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = flatOrdered[Math.min(flatOrdered.length - 1, idx + 1)];
        if (next) setSelectedId(next.id);
      } else if (e.key === 'k' || e.key === 'K' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = flatOrdered[Math.max(0, idx - 1)];
        if (prev) setSelectedId(prev.id);
      } else if (e.key === 'Enter' && current) {
        e.preventDefault();
        jumpToConflict(current);
      } else if ((e.key === 'a' || e.key === 'A') && current && isConflictOpen(current)) {
        e.preventDefault();
        void runAction(current.id, () => resolveConflictUpdateCanon(current.id));
      } else if ((e.key === 'i' || e.key === 'I') && current && isConflictOpen(current)) {
        e.preventDefault();
        void runAction(current.id, () => resolveConflictIgnore(current.id));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [flatOrdered, selectedId, resolveConflictUpdateCanon, resolveConflictIgnore]);

  const progressPct =
    totalCount > 0 ? Math.round((reviewedCount / totalCount) * 100) : 100;

  return (
    <div className="flex-1 h-full overflow-y-auto bg-bg px-6 py-6">
      <div className="max-w-5xl mx-auto space-y-5">
        {/* Header + Progress */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
          <div className="space-y-1">
            <h1 className="font-serif text-xl font-semibold text-text">
              Review Inbox
            </h1>
            <p className="text-xs text-text-muted">
              Every flag shows the deterministic rule and quotes that triggered
              it. You stay in control—Mythos never edits your prose.
            </p>
          </div>

          <div className="flex items-center gap-4">
            <div className="rounded-surface border border-border bg-surface px-3.5 py-2 min-w-[200px] space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-text">
                  Reviewed {reviewedCount} / {totalCount}
                </span>
                <span className="tabular-nums text-text-muted">{progressPct}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-bg overflow-hidden border border-border">
                <div
                  className="h-full bg-accent transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              {precisionFeedback && (
                <div className="text-[11px] text-text-muted tabular-nums">
                  Accepted: {precisionFeedback.acceptedCount} · Ignored:{' '}
                  {precisionFeedback.ignoredCount + precisionFeedback.intentionalCount} ·
                  Threshold: {Math.round(precisionFeedback.tunedThreshold * 100)}%
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Filter & Grouping Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-surface border border-border bg-surface/60 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-text-muted font-medium">
              <Filter className="w-3.5 h-3.5" />
              Filters:
            </span>

            <select
              aria-label="Filter by rule type"
              value={filterRule}
              onChange={(e) => setFilterRule(e.target.value as any)}
              className="px-2 py-1 rounded-control border border-border bg-bg text-text"
            >
              <option value="all">All rule types</option>
              <option value="trait_conflict">Trait conflicts</option>
              <option value="state_conflict">State overlaps</option>
              <option value="terminal_presence">Post-death presence</option>
              <option value="impossible_transition">Impossible transitions</option>
            </select>

            <select
              aria-label="Filter by chapter"
              value={filterChapter}
              onChange={(e) => setFilterChapter(e.target.value)}
              className="px-2 py-1 rounded-control border border-border bg-bg text-text"
            >
              <option value="all">All chapters</option>
              {chapterOptions.map((ch) => (
                <option key={ch} value={String(ch)}>
                  Chapter {ch}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by confidence"
              value={filterConfidence}
              onChange={(e) => setFilterConfidence(e.target.value as any)}
              className="px-2 py-1 rounded-control border border-border bg-bg text-text"
            >
              <option value="all">All confidence</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
              <option value="Maybe">Maybe</option>
            </select>

            <label className="inline-flex items-center gap-1.5 px-2 py-1 text-text cursor-pointer">
              <input
                type="checkbox"
                checked={showReviewed}
                onChange={(e) => setShowReviewed(e.target.checked)}
                className="rounded border-border"
              />
              <span>Show reviewed</span>
            </label>
          </div>

          <div className="flex items-center gap-3">
            <div className="inline-flex items-center gap-1 rounded-surface bg-bg p-0.5 border border-border">
              <button
                type="button"
                onClick={() => setGroupBy('character')}
                className={`px-2 py-0.5 rounded-control font-medium transition-colors ${
                  groupBy === 'character'
                    ? 'bg-surface text-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                By character
              </button>
              <button
                type="button"
                onClick={() => setGroupBy('severity')}
                className={`px-2 py-0.5 rounded-control font-medium transition-colors ${
                  groupBy === 'severity'
                    ? 'bg-surface text-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                By confidence
              </button>
            </div>
            <span className="hidden md:inline text-[11px] text-text-muted">
              J/K navigate · Enter jump · A update canon · I ignore
            </span>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-surface border border-danger/30 bg-danger/10 text-xs text-danger flex items-center gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Empty / All Reviewed States */}
        {conflicts.length === 0 ? (
          <div className="py-16 text-center rounded-surface border border-border bg-surface/40 space-y-2">
            <ShieldCheck className="w-7 h-7 mx-auto text-success" />
            <div className="text-sm font-medium text-text">
              No continuity issues flagged in this book
            </div>
            <p className="text-xs text-text-muted max-w-md mx-auto">
              Run a whole-book scan or keep writing in your chapters. Detected
              contradictions appear here with side-by-side quotes.
            </p>
          </div>
        ) : filteredIssues.length === 0 ? (
          <div className="py-16 text-center rounded-surface border border-border bg-surface/40 space-y-2.5">
            <CheckCircle2 className="w-7 h-7 mx-auto text-success" />
            <div className="text-sm font-medium text-text">
              {reviewedCount === totalCount
                ? `All ${totalCount} issues reviewed`
                : 'No issues match your current filters'}
            </div>
            <div className="flex items-center justify-center gap-2">
              {reviewedCount > 0 && !showReviewed && (
                <button
                  type="button"
                  onClick={() => setShowReviewed(true)}
                  className="px-3 py-1.5 rounded-control border border-border bg-bg text-xs text-text hover:bg-surface"
                >
                  Show reviewed ({reviewedCount})
                </button>
              )}
              {(filterRule !== 'all' ||
                filterChapter !== 'all' ||
                filterConfidence !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterRule('all');
                    setFilterChapter('all');
                    setFilterConfidence('all');
                  }}
                  className="px-3 py-1.5 rounded-control border border-border bg-bg text-xs text-text hover:bg-surface"
                >
                  Reset filters
                </button>
              )}
            </div>
          </div>
        ) : (
          /* Grouped Issue List */
          <div className="space-y-6">
            {groupedSections.map((section) => (
              <section key={section.key} className="space-y-2.5">
                <div className="flex items-baseline justify-between px-1">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                    {section.title}
                  </h2>
                  <span className="text-xs text-text-muted">
                    {section.subtitle}
                  </span>
                </div>

                <div className="space-y-3">
                  {section.items.map((conflict) => {
                    const confLabel = getConfidenceLabel(conflict);
                    const isSelected = selectedId === conflict.id;
                    const open = isConflictOpen(conflict);
                    const ruleText = conflict.ruleTriggered
                      ? RULE_LABELS[conflict.ruleTriggered]
                      : 'Continuity mismatch';

                    return (
                      <article
                        key={conflict.id}
                        tabIndex={0}
                        onClick={() => setSelectedId(conflict.id)}
                        onFocus={() => setSelectedId(conflict.id)}
                        className={`rounded-surface border p-4 space-y-3 transition-colors duration-ui outline-none ${
                          isSelected
                            ? 'border-accent bg-surface/50 ring-1 ring-accent/30'
                            : 'border-border bg-bg hover:bg-surface/30'
                        }`}
                      >
                        {/* Top metadata */}
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (conflict.entityId) {
                                    openEntityDossier(conflict.entityId);
                                  }
                                }}
                                className="text-sm font-semibold text-text hover:text-accent hover:underline"
                              >
                                {conflict.entityName || 'Unknown character'}
                              </button>
                              <span className="text-xs text-text-muted">·</span>
                              <span className="text-xs font-medium text-text">
                                {conflict.attribute}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${CONFIDENCE_STYLES[confLabel]}`}
                                title="AI verification confidence (advisory only)"
                              >
                                Confidence: {confLabel}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-surface border border-border text-[11px] text-text-muted">
                                Rule: {ruleText}
                              </span>
                              {conflict.sourceBookTitle && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-accent/10 border border-accent/25 text-[11px] text-accent font-medium">
                                  <Layers className="w-3 h-3" />
                                  Series · Book {conflict.sourceBookOrder ?? 1}:{' '}
                                  {conflict.sourceBookTitle}
                                </span>
                              )}
                            </div>
                            {conflict.ruleExplanation && (
                              <p className="text-xs text-text-muted">
                                Why flagged: {conflict.ruleExplanation}
                              </p>
                            )}
                          </div>

                          {!open && (
                            <span className="px-2 py-0.5 rounded bg-surface border border-border text-[11px] text-text-muted">
                              {conflict.intentionalKind
                                ? `Intentional (${conflict.intentionalKind.replace('_', ' ')})`
                                : conflict.dbStatus === 'accepted_as_canon'
                                  ? 'Canon updated'
                                  : conflict.dbStatus === 'ignored'
                                    ? 'Ignored'
                                    : 'Resolved'}
                            </span>
                          )}
                        </div>

                        {/* Side-by-side evidence quotes */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="rounded-control border border-border bg-bg p-3 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-text-muted">
                              <span>
                                Established:{' '}
                                <strong className="text-text font-medium">
                                  {conflict.establishedValue || '—'}
                                </strong>
                              </span>
                              {conflict.sceneAId && !conflict.sourceBookId ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    jumpToEstablished(conflict);
                                  }}
                                  className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                                >
                                  <BookOpen className="w-3 h-3" />
                                  Ch. {conflict.establishedFromChapter}
                                  {conflict.paragraphAIndex
                                    ? `, ¶${conflict.paragraphAIndex}`
                                    : ''}
                                </button>
                              ) : (
                                <span>
                                  {conflict.sourceBookTitle
                                    ? `Book ${conflict.sourceBookOrder ?? 1} · `
                                    : ''}
                                  Ch. {conflict.establishedFromChapter}
                                </span>
                              )}
                            </div>
                            <blockquote className="text-xs font-serif text-text leading-relaxed border-l-2 border-border pl-2.5">
                              “{conflict.evidenceA || conflict.establishedValue}”
                            </blockquote>
                          </div>

                          <div className="rounded-control border border-border bg-bg p-3 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-text-muted">
                              <span>
                                New text:{' '}
                                <strong className="text-text font-medium">
                                  {conflict.proposedValue || '—'}
                                </strong>
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  jumpToConflict(conflict);
                                }}
                                className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                              >
                                <BookOpen className="w-3 h-3" />
                                Ch. {conflict.chapterNumber}, ¶
                                {conflict.paragraphIndex}
                              </button>
                            </div>
                            <blockquote className="text-xs font-serif text-text leading-relaxed border-l-2 border-warning/60 pl-2.5">
                              “{conflict.conflictingText || conflict.proposedValue}”
                            </blockquote>
                          </div>
                        </div>

                        {/* Model note (explicitly advisory) */}
                        {(conflict.note || conflict.suggestedFix) && (
                          <div className="text-xs text-text-muted bg-surface/60 rounded-control px-3 py-2 space-y-1">
                            {conflict.note && (
                              <div>
                                <span className="font-medium text-text">
                                  Suggested check:
                                </span>{' '}
                                {conflict.note}
                              </div>
                            )}
                            {conflict.suggestedFix && (
                              <div className="text-[11px]">
                                <span className="font-medium text-text">
                                  Optional edit idea:
                                </span>{' '}
                                {conflict.suggestedFix}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Actions */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                jumpToConflict(conflict);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface"
                            >
                              <ArrowRight className="w-3.5 h-3.5" />
                              Fix in text
                            </button>

                            {open && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyId === conflict.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void runAction(conflict.id, () =>
                                      resolveConflictUpdateCanon(conflict.id)
                                    );
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-95 disabled:opacity-50"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  Update canon
                                </button>

                                <div className="relative">
                                  <button
                                    type="button"
                                    disabled={busyId === conflict.id}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setIntentionalMenuId((cur) =>
                                        cur === conflict.id ? null : conflict.id
                                      );
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface disabled:opacity-50"
                                  >
                                    <HelpCircle className="w-3.5 h-3.5" />
                                    It’s intentional
                                  </button>

                                  {intentionalMenuId === conflict.id && (
                                    <div
                                      role="menu"
                                      onClick={(e) => e.stopPropagation()}
                                      className="absolute left-0 mt-1 w-48 rounded-surface border border-border bg-bg shadow-float p-1 z-30 text-xs"
                                    >
                                      {(
                                        [
                                          ['disguise', 'Disguise / alias'],
                                          ['flashback', 'Flashback / time shift'],
                                          [
                                            'unreliable_narrator',
                                            'Unreliable narrator',
                                          ],
                                        ] as Array<[IntentionalReason, string]>
                                      ).map(([reason, label]) => (
                                        <button
                                          key={reason}
                                          type="button"
                                          onClick={() =>
                                            void runAction(conflict.id, () =>
                                              resolveConflictIntentional(
                                                conflict.id,
                                                reason
                                              )
                                            )
                                          }
                                          className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
                                        >
                                          {label}
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  disabled={busyId === conflict.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void runAction(conflict.id, () =>
                                      resolveConflictIgnore(conflict.id)
                                    );
                                  }}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface disabled:opacity-50"
                                >
                                  <EyeOff className="w-3.5 h-3.5" />
                                  Ignore
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
