import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { factsBridge } from '@/services/factsBridge';
import { jobsBridge } from '@/services/jobsBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type { EntityDossier, SceneItem } from '@/types/studio';

function computeUpToStoryTime(
  scenes: Record<string, SceneItem>,
  scrubChapter: number
): number {
  const times = Object.values(scenes)
    .filter(
      (s) => s.chapterNumber <= scrubChapter && s.timeMode !== 'flashforward'
    )
    .map((s) => s.storyTime ?? s.chapterNumber * 1000 + s.sequenceIndex);
  return Math.max(scrubChapter * 1000 + 999, ...times);
}

export const EntityDossierDrawer: React.FC = () => {
  const {
    currentBookId,
    selectedDossierEntityId,
    closeEntityDossier,
    openEntityDossier,
    dossierSubTab,
    setDossierSubTab,
    entities,
    relationships,
    scenes,
    scrubChapter,
    jumpToCitation,
    selectScene,
    setActiveTab,
    loreHistory,
    streamingAskStory,
    askLore,
  } = useStudioStore();

  const [charQuery, setCharQuery] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [dossier, setDossier] = useState<EntityDossier | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const entity = selectedDossierEntityId
    ? entities[selectedDossierEntityId]
    : undefined;

  const upToStoryTime = useMemo(
    () => computeUpToStoryTime(scenes, scrubChapter),
    [scenes, scrubChapter]
  );

  useEffect(() => {
    if (!currentBookId || !selectedDossierEntityId) {
      setDossier(null);
      return;
    }

    let cancelled = false;
    factsBridge
      .getEntityDossier(currentBookId, selectedDossierEntityId, upToStoryTime)
      .then((res) => {
        if (!cancelled) setDossier(res);
      })
      .catch(() => {
        if (!cancelled) setDossier(null);
      });

    return () => {
      cancelled = true;
    };
  }, [currentBookId, selectedDossierEntityId, upToStoryTime, refreshNonce]);

  useEffect(() => {
    if (!currentBookId || !selectedDossierEntityId) return;
    return jobsBridge.onStatusChanged((snap) => {
      if (snap.bookId === currentBookId && snap.runningCount === 0) {
        setRefreshNonce((n) => n + 1);
      }
    });
  }, [currentBookId, selectedDossierEntityId]);

  const legacyRelationships = useMemo(() => {
    if (!entity) return [];
    return relationships
      .filter(
        (r) =>
          r.activeFromChapter <= scrubChapter &&
          (r.source === entity.id || r.target === entity.id)
      )
      .map((r) => {
        const otherId = r.source === entity.id ? r.target : r.source;
        const other = entities[otherId];
        const isBroken =
          r.brokenAtChapter !== undefined && scrubChapter >= r.brokenAtChapter;
        return {
          id: r.id,
          otherId,
          otherName: other?.name || otherId,
          label: isBroken ? `${r.label} (broken)` : r.label,
          isBroken,
          evidence: '',
          sceneId: null as string | null,
          chapterNumber: r.activeFromChapter as number | null,
          paragraphIndex: null as number | null,
        };
      });
  }, [entity, relationships, entities, scrubChapter]);

  if (!entity) return null;

  const getLatestAtChapter = <T,>(record: Record<number, T>, fallback: T): T => {
    const keys = Object.keys(record)
      .map(Number)
      .filter((k) => k <= scrubChapter)
      .sort((a, b) => b - a);
    return keys.length > 0 ? record[keys[0]] : fallback;
  };

  const dossierStatus = dossier?.states.find((s) => s.attribute === 'status')?.value;
  const dossierLocation = dossier?.states.find((s) => s.attribute === 'location')?.value;

  const currentStatus =
    dossierStatus || getLatestAtChapter(entity.statusByChapter, 'alive');
  const currentLocation =
    dossierLocation || getLatestAtChapter(entity.locationByChapter, 'Unknown');
  const currentInventory = getLatestAtChapter(entity.inventoryByChapter, []);
  const currentGoal = getLatestAtChapter(entity.activeGoalByChapter, 'None recorded');

  const secretsKnown = Object.entries(entity.secretsKnownByChapter)
    .filter(([ch]) => Number(ch) <= scrubChapter)
    .flatMap(([, items]) => items);

  const secretsUnknown = getLatestAtChapter(entity.secretsUnknownByChapter, []);

  // Real SQLite traits/states/relationships/appearances when dossier is loaded; fallback cleanly for non-IPC mode
  const traitEntries = dossier
    ? dossier.traits
    : Object.entries(entity.baseAttributes).map(([attr, baseVal], idx) => {
        const relevantChanges = entity.traitChanges
          .filter((tc) => tc.attribute === attr && tc.chapterNumber <= scrubChapter)
          .sort((a, b) => b.chapterNumber - a.chapterNumber);
        const latest = relevantChanges[0];
        return {
          id: `legacy-trait-${idx}`,
          attribute: attr,
          attributeLabel: attr,
          kind: 'trait' as const,
          cardinality: 'single' as const,
          value: latest
            ? latest.verified || latest.chapterNumber === scrubChapter
              ? latest.newValue
              : baseVal
            : baseVal,
          valueNorm: baseVal.toLowerCase(),
          certainty: 'stated' as const,
          claimedById: null,
          claimedByName: null,
          scope: 'permanent' as const,
          status: 'active' as const,
          storyTime: 1000,
          evidence: '',
          sceneId: latest?.sceneId ?? null,
          chapterNumber:
            latest?.chapterNumber ?? entity.appearances[0]?.chapterNumber ?? 1,
          sceneTitle: null,
          paragraphId: null,
          paragraphIndex: latest?.paragraphIndex ?? null,
        };
      });

  const stateEntries = dossier ? dossier.states : [];
  const claimEntries = dossier ? dossier.claims : [];

  const displayRelationships = dossier
    ? dossier.relationships.map((r) => ({
        id: r.id,
        otherId: r.otherId,
        otherName: r.otherName,
        label: r.isBroken ? `${r.label} (broken)` : r.label,
        isBroken: r.isBroken,
        evidence: r.evidence,
        sceneId: r.sceneId,
        chapterNumber: r.chapterNumber,
        paragraphIndex: r.paragraphIndex,
      }))
    : legacyRelationships;

  const appearancesUpToScrub = dossier
    ? dossier.appearances.map((a) => ({
        sceneId: a.sceneId,
        chapterNumber: a.chapterNumber,
        sceneTitle: a.sceneTitle,
        actionSummary: a.summary || a.evidence || '',
        locationName: a.locationName || '',
        evidence: a.evidence,
        paragraphIndex: a.paragraphIndex,
      }))
    : entity.appearances
        .filter((a) => a.chapterNumber <= scrubChapter)
        .map((a) => ({
          sceneId: a.sceneId,
          chapterNumber: a.chapterNumber,
          sceneTitle: a.sceneTitle,
          actionSummary: a.actionSummary,
          locationName: a.locationName,
          evidence: null as string | null,
          paragraphIndex: null as number | null,
        }));

  const charLoreEntries = loreHistory.filter(
    (e) => e.characterScopeId === entity.id
  );

  const firstName = entity.name.split(' ')[0];
  const quickCharQueries = [
    'Summarize arc so far',
    'List promises & debts',
    'Check trait consistency',
    `What does ${firstName} not know yet?`,
  ];

  const handleAskChar = async (qText: string) => {
    if (!qText.trim() || isAsking) return;
    setIsAsking(true);
    await askLore(qText.trim(), entity.id);
    setIsAsking(false);
  };

  const handleChapterJump = (
    sceneId: string | null,
    paragraphIndex: number | null
  ) => {
    if (!sceneId) return;
    if (paragraphIndex !== null && paragraphIndex !== undefined) {
      jumpToCitation(sceneId, paragraphIndex);
    } else {
      selectScene(sceneId);
      setActiveTab('write');
    }
    closeEntityDossier();
  };

  return (
    <aside className="fixed top-11 right-0 bottom-0 w-[420px] max-w-full border-l border-border bg-bg shadow-float z-40 flex flex-col transition-transform duration-ui">
      {/* Header */}
      <div className="px-5 py-4 border-b border-border flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-full bg-surface border border-border flex items-center justify-center text-sm font-semibold text-text shrink-0">
            {entity.initials}
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-text truncate">
              {entity.name}
            </h2>
            <p className="text-xs text-text-muted truncate">{entity.role}</p>
            <p className="text-xs text-text-muted mt-0.5 capitalize">
              {currentStatus} · {currentLocation}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={closeEntityDossier}
          className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          aria-label="Close character sheet"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      {/* Sub-Tabs */}
      <div className="px-5 pt-2 border-b border-border flex items-center gap-5 text-sm">
        <button
          type="button"
          onClick={() => setDossierSubTab('profile')}
          className={`pb-2.5 font-medium border-b-2 transition-colors duration-ui ${
            dossierSubTab === 'profile'
              ? 'border-accent text-text'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Profile
        </button>
        <button
          type="button"
          onClick={() => setDossierSubTab('ask-ai')}
          className={`pb-2.5 font-medium border-b-2 transition-colors duration-ui ${
            dossierSubTab === 'ask-ai'
              ? 'border-accent text-text'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Ask about {firstName}
        </button>
      </div>

      {/* Tab 1: Character Wiki Profile */}
      {dossierSubTab === 'profile' && (
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Key Traits */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-text">Key traits</h3>
            {traitEntries.length === 0 ? (
              <p className="text-xs text-text-muted">
                No permanent traits recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {traitEntries.map((trait) => (
                  <div key={trait.id} className="py-2 space-y-1 text-sm">
                    <div className="flex items-baseline justify-between gap-4">
                      <span className="text-text-muted">
                        {trait.attributeLabel}
                      </span>
                      <div className="text-right">
                        <span className="font-medium text-text">
                          {trait.value}
                        </span>
                        {trait.chapterNumber !== null && (
                          <button
                            type="button"
                            onClick={() =>
                              handleChapterJump(
                                trait.sceneId,
                                trait.paragraphIndex
                              )
                            }
                            disabled={!trait.sceneId}
                            className="ml-2 text-xs text-accent hover:underline disabled:text-text-muted disabled:no-underline tabular-nums"
                          >
                            Ch. {trait.chapterNumber}
                            {trait.paragraphIndex ? ` · ¶${trait.paragraphIndex}` : ''}
                          </button>
                        )}
                      </div>
                    </div>
                    {trait.evidence && (
                      <p className="text-xs text-text-muted italic truncate">
                        “{trait.evidence}”
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* States & Mutable Facts at Scrub Chapter */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-text">
              Status at Chapter {scrubChapter}
            </h3>

            {stateEntries.length > 0 ? (
              <div className="divide-y divide-border">
                {stateEntries.map((st) => (
                  <div key={st.id} className="py-2 space-y-1 text-sm">
                    <div className="flex items-baseline justify-between gap-4">
                      <span className="text-text-muted">{st.attributeLabel}</span>
                      <div className="text-right">
                        <span
                          className={`font-medium ${
                            st.isTerminal ? 'text-danger' : 'text-text'
                          }`}
                        >
                          {st.value}
                        </span>
                        {st.chapterNumber !== null && (
                          <button
                            type="button"
                            onClick={() =>
                              handleChapterJump(st.sceneId, st.paragraphIndex)
                            }
                            disabled={!st.sceneId}
                            className="ml-2 text-xs text-accent hover:underline disabled:text-text-muted disabled:no-underline tabular-nums"
                          >
                            Ch. {st.chapterNumber}
                            {st.paragraphIndex ? ` · ¶${st.paragraphIndex}` : ''}
                          </button>
                        )}
                      </div>
                    </div>
                    {st.evidence && (
                      <p className="text-xs text-text-muted italic truncate">
                        “{st.evidence}”
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2 text-sm">
                <div>
                  <span className="text-text-muted">Current goal: </span>
                  <span className="text-text">{currentGoal}</span>
                </div>
                <div>
                  <span className="text-text-muted">Carrying: </span>
                  <span className="text-text">
                    {currentInventory.length > 0
                      ? currentInventory.join(', ')
                      : 'Nothing noted'}
                  </span>
                </div>
              </div>
            )}

            {secretsKnown.length > 0 && (
              <div className="text-sm pt-1">
                <span className="text-text-muted">Knows: </span>
                <span className="text-text">
                  {Array.from(new Set(secretsKnown)).join('; ')}
                </span>
              </div>
            )}
            {secretsUnknown.length > 0 && (
              <div className="text-sm">
                <span className="text-text-muted">Does not know yet: </span>
                <span className="text-text">{secretsUnknown.join('; ')}</span>
              </div>
            )}
          </section>

          {/* Claims & Beliefs ("What X says" — non-canon, excluded from contradiction checks) */}
          {claimEntries.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-text">
                What others say
              </h3>
              <div className="divide-y divide-border">
                {claimEntries.map((claim) => (
                  <div key={claim.id} className="py-2 space-y-1 text-sm">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-text-muted">
                        {claim.claimedByName}: {claim.attributeLabel}
                      </span>
                      <div className="text-right">
                        <span className="font-medium text-text">
                          {claim.value}
                        </span>
                        {claim.chapterNumber !== null && (
                          <button
                            type="button"
                            onClick={() =>
                              handleChapterJump(
                                claim.sceneId,
                                claim.paragraphIndex
                              )
                            }
                            disabled={!claim.sceneId}
                            className="ml-2 text-xs text-accent hover:underline disabled:text-text-muted disabled:no-underline tabular-nums"
                          >
                            Ch. {claim.chapterNumber}
                            {claim.paragraphIndex ? ` · ¶${claim.paragraphIndex}` : ''}
                          </button>
                        )}
                      </div>
                    </div>
                    {claim.evidence && (
                      <p className="text-xs text-text-muted italic truncate">
                        “{claim.evidence}”
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Relationships */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-text">Relationships</h3>
            {displayRelationships.length === 0 ? (
              <p className="text-xs text-text-muted">
                No relationships recorded up to Chapter {scrubChapter}.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {displayRelationships.map((rel) => (
                  <div
                    key={rel.id}
                    className="py-2 space-y-1 px-1 hover:bg-surface/60 rounded-control transition-colors duration-ui"
                  >
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <button
                        type="button"
                        onClick={() => openEntityDossier(rel.otherId)}
                        className="text-text font-medium hover:underline text-left"
                      >
                        {rel.otherName}
                      </button>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-xs ${
                            rel.isBroken ? 'text-danger' : 'text-text-muted'
                          }`}
                        >
                          {rel.label}
                        </span>
                        {rel.chapterNumber !== null && rel.sceneId && (
                          <button
                            type="button"
                            onClick={() =>
                              handleChapterJump(
                                rel.sceneId,
                                rel.paragraphIndex
                              )
                            }
                            className="text-xs text-accent hover:underline tabular-nums"
                          >
                            Ch. {rel.chapterNumber}
                            {rel.paragraphIndex ? ` · ¶${rel.paragraphIndex}` : ''}
                          </button>
                        )}
                      </div>
                    </div>
                    {rel.evidence && (
                      <p className="text-xs text-text-muted italic truncate">
                        “{rel.evidence}”
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Appearances List */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-text">Appearances</h3>
            {appearancesUpToScrub.length === 0 ? (
              <p className="text-xs text-text-muted">
                No appearances up to Chapter {scrubChapter}.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {appearancesUpToScrub.map((app) => (
                  <button
                    key={app.sceneId}
                    type="button"
                    onClick={() =>
                      handleChapterJump(app.sceneId, app.paragraphIndex)
                    }
                    className="w-full text-left py-2.5 px-1 hover:bg-surface/60 rounded-control transition-colors duration-ui"
                  >
                    <div className="flex items-center justify-between text-sm font-medium text-text tabular-nums">
                      <span>
                        Chapter {app.chapterNumber}: {app.sceneTitle}
                      </span>
                      <ArrowUpRight className="w-4 h-4 text-text-muted" strokeWidth={1.5} />
                    </div>
                    {app.actionSummary && (
                      <p className="text-xs text-text-muted mt-0.5">
                        {app.actionSummary}
                      </p>
                    )}
                    {app.evidence && (
                      <p className="text-xs text-text-muted italic truncate mt-0.5">
                        “{app.evidence}”
                      </p>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Tab 2: Ask about [Name] */}
      {dossierSubTab === 'ask-ai' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="px-5 py-3 border-b border-border flex flex-wrap gap-2">
            {quickCharQueries.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => handleAskChar(q)}
                disabled={isAsking}
                className="text-left text-xs px-2.5 py-1.5 rounded-control bg-surface text-text hover:bg-border/60 transition-colors duration-ui disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {isAsking && (
              <div className="space-y-1.5 pb-4 border-b border-border">
                <p className="text-xs text-text-muted">
                  Checking {firstName}’s history…
                </p>
                {streamingAskStory &&
                  streamingAskStory.characterId === entity.id &&
                  streamingAskStory.text && (
                    <p className="text-sm text-text-muted leading-relaxed whitespace-pre-wrap">
                      {streamingAskStory.text}
                    </p>
                  )}
              </div>
            )}

            {charLoreEntries.length === 0 ? (
              <p className="text-sm text-text-muted py-8 text-center">
                Ask a question about {entity.name} across Chapters 1–{scrubChapter}.
              </p>
            ) : (
              charLoreEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="space-y-2 pb-4 border-b border-border last:border-b-0"
                >
                  <div className="text-sm font-medium text-text">{entry.query}</div>
                  <p className="text-sm text-text-muted leading-relaxed">
                    {entry.answer}
                  </p>
                  {entry.citations.map((cit, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        jumpToCitation(cit.sceneId, cit.paragraphIndex);
                        closeEntityDossier();
                      }}
                      className="w-full text-left flex items-center gap-2 p-2 rounded-control bg-surface hover:bg-border/60 text-xs transition-colors duration-ui"
                    >
                      <span className="font-medium text-accent shrink-0 tabular-nums">
                        {cit.label}
                      </span>
                      <span className="text-text-muted truncate">
                        “{cit.excerpt}”
                      </span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const q = charQuery;
              setCharQuery('');
              handleAskChar(q);
            }}
            className="p-3 border-t border-border"
          >
            <div className="flex items-center gap-2 px-3 py-2 rounded-control border border-border bg-surface">
              <Search className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
              <input
                type="text"
                value={charQuery}
                onChange={(e) => setCharQuery(e.target.value)}
                placeholder={`Ask about ${firstName}…`}
                className="w-full bg-transparent text-sm text-text placeholder:text-text-muted outline-none"
              />
            </div>
          </form>
        </div>
      )}
    </aside>
  );
};
