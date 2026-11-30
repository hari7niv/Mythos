import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

export const EntityDossierDrawer: React.FC = () => {
  const {
    selectedDossierEntityId,
    closeEntityDossier,
    openEntityDossier,
    dossierSubTab,
    setDossierSubTab,
    entities,
    relationships,
    scrubChapter,
    jumpToCitation,
    selectScene,
    setActiveTab,
    loreHistory,
    askLore,
  } = useStudioStore();

  const [charQuery, setCharQuery] = useState('');
  const [isAsking, setIsAsking] = useState(false);

  const entity = selectedDossierEntityId
    ? entities[selectedDossierEntityId]
    : undefined;

  const entityRelationships = useMemo(() => {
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

  const currentStatus = getLatestAtChapter(entity.statusByChapter, 'alive');
  const currentLocation = getLatestAtChapter(entity.locationByChapter, 'Unknown');
  const currentInventory = getLatestAtChapter(entity.inventoryByChapter, []);
  const currentGoal = getLatestAtChapter(entity.activeGoalByChapter, 'None recorded');

  const secretsKnown = Object.entries(entity.secretsKnownByChapter)
    .filter(([ch]) => Number(ch) <= scrubChapter)
    .flatMap(([, items]) => items);

  const secretsUnknown = getLatestAtChapter(entity.secretsUnknownByChapter, []);

  // Build key traits with the chapter where each was established or updated
  const traitEntries = Object.entries(entity.baseAttributes).map(([attr, baseVal]) => {
    const relevantChanges = entity.traitChanges
      .filter((tc) => tc.attribute === attr && tc.chapterNumber <= scrubChapter)
      .sort((a, b) => b.chapterNumber - a.chapterNumber);
    const latest = relevantChanges[0];
    if (latest) {
      return {
        attribute: attr,
        value: latest.verified || latest.chapterNumber === scrubChapter ? latest.newValue : baseVal,
        establishedChapter: latest.chapterNumber,
        previousValue: latest.previousValue !== '—' ? latest.previousValue : undefined,
        unverified: !latest.verified,
      };
    }
    const firstChapter = entity.appearances[0]?.chapterNumber ?? 1;
    return {
      attribute: attr,
      value: baseVal,
      establishedChapter: firstChapter,
      previousValue: undefined,
      unverified: false,
    };
  });

  const appearancesUpToScrub = entity.appearances.filter(
    (a) => a.chapterNumber <= scrubChapter
  );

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
            <div className="divide-y divide-border">
              {traitEntries.map((trait) => (
                <div
                  key={trait.attribute}
                  className="py-2 flex items-baseline justify-between gap-4 text-sm"
                >
                  <span className="text-text-muted">{trait.attribute}</span>
                  <div className="text-right">
                    <span className="font-medium text-text">{trait.value}</span>
                    <span className="ml-2 text-xs text-text-muted tabular-nums">
                      Ch. {trait.establishedChapter}
                      {trait.unverified ? ' (unverified)' : ''}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Relationships */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-text">Relationships</h3>
            {entityRelationships.length === 0 ? (
              <p className="text-xs text-text-muted">
                No relationships recorded up to Chapter {scrubChapter}.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {entityRelationships.map((rel) => (
                  <button
                    key={rel.id}
                    type="button"
                    onClick={() => openEntityDossier(rel.otherId)}
                    className="w-full py-2 flex items-center justify-between gap-3 text-left text-sm hover:bg-surface/60 rounded-control px-1 transition-colors duration-ui"
                  >
                    <span className="text-text font-medium">{rel.otherName}</span>
                    <span
                      className={`text-xs ${
                        rel.isBroken ? 'text-danger' : 'text-text-muted'
                      }`}
                    >
                      {rel.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Goal, Inventory & Secrets */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-text">
              Status at Chapter {scrubChapter}
            </h3>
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
              {secretsKnown.length > 0 && (
                <div>
                  <span className="text-text-muted">Knows: </span>
                  <span className="text-text">
                    {Array.from(new Set(secretsKnown)).join('; ')}
                  </span>
                </div>
              )}
              {secretsUnknown.length > 0 && (
                <div>
                  <span className="text-text-muted">Does not know yet: </span>
                  <span className="text-text">{secretsUnknown.join('; ')}</span>
                </div>
              )}
            </div>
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
                    onClick={() => {
                      selectScene(app.sceneId);
                      setActiveTab('write');
                      closeEntityDossier();
                    }}
                    className="w-full text-left py-2.5 px-1 hover:bg-surface/60 rounded-control transition-colors duration-ui"
                  >
                    <div className="flex items-center justify-between text-sm font-medium text-text tabular-nums">
                      <span>
                        Chapter {app.chapterNumber}: {app.sceneTitle}
                      </span>
                      <ArrowUpRight className="w-4 h-4 text-text-muted" strokeWidth={1.5} />
                    </div>
                    <p className="text-xs text-text-muted mt-0.5">
                      {app.actionSummary}
                    </p>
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
              <p className="text-xs text-text-muted">
                Checking {firstName}’s history…
              </p>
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
