import React, { useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Lock,
  Package,
  Search,
  User,
  X,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

export const EntityDossierDrawer: React.FC = () => {
  const {
    selectedDossierEntityId,
    closeEntityDossier,
    dossierSubTab,
    setDossierSubTab,
    entities,
    scrubChapter,
    jumpToCitation,
    selectScene,
    setActiveTab,
    loreHistory,
    askLore,
  } = useStudioStore();

  const [charQuery, setCharQuery] = useState('');
  const [isAsking, setIsAsking] = useState(false);

  if (!selectedDossierEntityId) return null;
  const entity = entities[selectedDossierEntityId];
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

  // Compute active attributes at scrubbed chapter + diffs
  const activeAttributes = { ...entity.baseAttributes };
  const changesUpToScrub = entity.traitChanges.filter(
    (tc) => tc.chapterNumber <= scrubChapter
  );
  changesUpToScrub.forEach((tc) => {
    if (tc.verified || tc.chapterNumber === scrubChapter) {
      activeAttributes[tc.attribute] = tc.newValue;
    }
  });

  const appearancesUpToScrub = entity.appearances.filter(
    (a) => a.chapterNumber <= scrubChapter
  );

  const charLoreEntries = loreHistory.filter(
    (e) => e.characterScopeId === entity.id
  );

  const quickCharQueries = [
    'Summarize arc so far',
    'List promises & debts',
    'Check trait consistency',
    `What does ${entity.name.split(' ')[0]} NOT know yet?`,
  ];

  const handleAskChar = async (qText: string) => {
    if (!qText.trim() || isAsking) return;
    setIsAsking(true);
    await askLore(qText.trim(), entity.id);
    setIsAsking(false);
  };

  return (
    <aside
      className="fixed top-[40px] right-0 bottom-0 w-[420px] max-w-full border-l shadow-xl z-40 flex flex-col"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Dossier Header */}
      <div
        className="px-4 py-3 border-b flex items-start justify-between gap-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center text-white text-[13px] font-semibold shrink-0"
            style={{ backgroundColor: entity.color }}
          >
            {entity.initials}
          </div>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold truncate" style={{ color: 'var(--ink-primary)' }}>
              {entity.name}
            </h2>
            <div className="text-[11.5px] truncate" style={{ color: 'var(--ink-muted)' }}>
              {entity.role}
            </div>
            <div className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10.5px] font-mono" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}>
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  currentStatus === 'deceased'
                    ? 'bg-canon-crimson'
                    : currentStatus === 'missing'
                      ? 'bg-canon-amber'
                      : 'bg-canon-sage'
                }`}
              />
              <span className="capitalize">{currentStatus}</span>
              <span>·</span>
              <span>{currentLocation}</span>
            </div>
          </div>
        </div>

        <button
          onClick={closeEntityDossier}
          className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/5"
          style={{ color: 'var(--ink-muted)' }}
          aria-label="Close Dossier"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Sub-Tabs */}
      <div
        className="px-4 pt-2 border-b flex items-center gap-4 text-[12px]"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <button
          onClick={() => setDossierSubTab('profile')}
          className={`pb-2 font-medium border-b-2 transition-colors ${
            dossierSubTab === 'profile'
              ? 'border-neutral-800 dark:border-neutral-200'
              : 'border-transparent opacity-60 hover:opacity-100'
          }`}
        >
          Living Profile (Ch. {scrubChapter})
        </button>
        <button
          onClick={() => setDossierSubTab('ask-ai')}
          className={`pb-2 font-medium border-b-2 transition-colors ${
            dossierSubTab === 'ask-ai'
              ? 'border-neutral-800 dark:border-neutral-200'
              : 'border-transparent opacity-60 hover:opacity-100'
          }`}
        >
          Ask AI About {entity.name.split(' ')[0]}
        </button>
      </div>

      {/* Sub-Tab 1: Living Profile */}
      {dossierSubTab === 'profile' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Temporal Attributes Table */}
          <section>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--ink-muted)' }}>
              <User className="w-3.5 h-3.5" />
              <span>Temporal Attributes (at Ch. {scrubChapter})</span>
            </div>
            <div
              className="rounded border divide-y text-[12px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {Object.entries(activeAttributes).map(([attr, val]) => {
                const diff = changesUpToScrub.find((c) => c.attribute === attr && c.previousValue !== '—');
                return (
                  <div key={attr} className="px-3 py-2 flex items-start justify-between gap-3">
                    <span style={{ color: 'var(--ink-muted)' }}>{attr}</span>
                    <div className="text-right">
                      <span className="font-medium">{val}</span>
                      {diff && (
                        <div
                          className={`text-[10.5px] font-mono ${
                            diff.verified ? 'text-canon-sage' : 'text-canon-crimson'
                          }`}
                        >
                          updated from {diff.previousValue} in Ch. {diff.chapterNumber}
                          {!diff.verified ? ' (Unverified)' : ''}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Active Goal & Inventory */}
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
              <Package className="w-3.5 h-3.5" />
              <span>Goal & Inventory</span>
            </div>
            <div
              className="rounded border p-3 text-[12px] space-y-2"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div>
                <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>Active Goal: </span>
                <span>{currentGoal}</span>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {currentInventory.length > 0 ? (
                  currentInventory.map((item) => (
                    <span
                      key={item}
                      className="px-2 py-0.5 rounded border text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-sidebar)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      {item}
                    </span>
                  ))
                ) : (
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    No held items recorded.
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* Secrets Known vs Unknown */}
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
              <Lock className="w-3.5 h-3.5" />
              <span>Epistemic State (Secrets & Knowledge)</span>
            </div>
            <div
              className="rounded border p-3 text-[11.5px] space-y-2.5"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div>
                <div className="font-semibold text-canon-sage mb-1 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> Knows at Ch. {scrubChapter}
                </div>
                <ul className="list-disc pl-4 space-y-0.5" style={{ color: 'var(--ink-primary)' }}>
                  {secretsKnown.length > 0 ? (
                    Array.from(new Set(secretsKnown)).map((s) => <li key={s}>{s}</li>)
                  ) : (
                    <li style={{ color: 'var(--ink-muted)' }}>No secrets logged yet.</li>
                  )}
                </ul>
              </div>
              <div className="pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold text-canon-amber mb-1">
                  Does NOT Know Yet
                </div>
                <ul className="list-disc pl-4 space-y-0.5" style={{ color: 'var(--ink-muted)' }}>
                  {secretsUnknown.length > 0 ? (
                    secretsUnknown.map((s) => <li key={s}>{s}</li>)
                  ) : (
                    <li>No blind spots logged.</li>
                  )}
                </ul>
              </div>
            </div>
          </section>

          {/* Chronological Appearance Log */}
          <section>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--ink-muted)' }}>
              <Clock className="w-3.5 h-3.5" />
              <span>Chronological Appearance Log</span>
            </div>
            <div className="space-y-1.5">
              {appearancesUpToScrub.map((app) => (
                <button
                  key={app.sceneId}
                  onClick={() => {
                    selectScene(app.sceneId);
                    setActiveTab('write');
                    closeEntityDossier();
                  }}
                  className="w-full text-left p-2.5 rounded border hover:border-neutral-400 transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono mb-0.5">
                    <span>
                      Ch. {app.chapterNumber} · {app.sceneTitle}
                    </span>
                    <ArrowUpRight className="w-3 h-3" style={{ color: 'var(--ink-muted)' }} />
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {app.actionSummary}
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Sub-Tab 2: Ask AI About [Character Name] */}
      {dossierSubTab === 'ask-ai' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div
            className="px-4 py-2.5 border-b flex flex-wrap gap-1.5"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {quickCharQueries.map((q) => (
              <button
                key={q}
                onClick={() => handleAskChar(q)}
                className="text-left text-[11px] px-2 py-1 rounded border hover:bg-black/5 dark:hover:bg-white/5"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                {q}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {charLoreEntries.length === 0 ? (
              <div className="text-[12px] py-8 text-center" style={{ color: 'var(--ink-muted)' }}>
                Select a forensic query above or ask a question strictly scoped to {entity.name}’s
                canon history (Ch. 1–{scrubChapter}).
              </div>
            ) : (
              charLoreEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded border p-3 space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="text-[12px] font-semibold">{entry.query}</div>
                  <div className="text-[10px] font-mono" style={{ color: 'var(--ink-muted)' }}>
                    {entry.scopeLabel}
                  </div>
                  <p className="text-[12px] leading-relaxed">{entry.answer}</p>
                  {entry.citations.map((cit, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        jumpToCitation(cit.sceneId, cit.paragraphIndex);
                        closeEntityDossier();
                      }}
                      className="w-full text-left flex items-center gap-2 p-1.5 rounded border text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-sidebar)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <span className="font-mono font-semibold">[{cit.label}]</span>
                      <span className="italic truncate" style={{ color: 'var(--ink-muted)' }}>
                        {cit.excerpt}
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
            className="p-3 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div
              className="flex items-center gap-2 px-2.5 py-1.5 rounded border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <Search className="w-3.5 h-3.5" style={{ color: 'var(--ink-muted)' }} />
              <input
                type="text"
                value={charQuery}
                onChange={(e) => setCharQuery(e.target.value)}
                placeholder={`Ask forensic question about ${entity.name}…`}
                className="w-full bg-transparent text-[12px] outline-none"
              />
            </div>
          </form>
        </div>
      )}
    </aside>
  );
};
