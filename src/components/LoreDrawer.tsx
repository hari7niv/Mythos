import React, { useState } from 'react';
import { ArrowUpRight, Search, ShieldCheck } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

export const LoreDrawer: React.FC = () => {
  const {
    activeSceneId,
    scenes,
    entities,
    scrubChapter,
    loreHistory,
    askLore,
    jumpToCitation,
  } = useStudioStore();

  const [query, setQuery] = useState('');
  const [isQuerying, setIsQuerying] = useState(false);

  const activeScene = scenes[activeSceneId];
  const castNames = (activeScene?.castIds || [])
    .map((id) => entities[id]?.name.split(' ')[0])
    .filter(Boolean)
    .join(', ');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || isQuerying) return;
    setIsQuerying(true);
    const q = query.trim();
    setQuery('');
    await askLore(q);
    setIsQuerying(false);
  };

  const quickQueries = [
    'Where did Marcus leave the silver key?',
    'Does Elena know about the ambush yet?',
    'Audit Elena eye color consistency',
  ];

  return (
    <aside
      className="h-full flex flex-col border-l shrink-0 overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Context Scope Header */}
      <div
        className="px-3.5 py-2.5 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between mb-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
            Ask Lore AI · Read-Only
          </span>
          <span className="flex items-center gap-1 text-[10px] font-mono text-canon-sage">
            <ShieldCheck className="w-3 h-3" />
            Citation-Backed
          </span>
        </div>
        <div
          className="text-[11px] font-mono px-2 py-1 rounded border truncate"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--ink-muted)',
          }}
        >
          Scope: Ch. 1–{scrubChapter}
          {castNames ? ` · Scene Cast: ${castNames}` : ''}
        </div>
      </div>

      {/* Quick Forensic Queries */}
      <div
        className="px-3.5 py-2 border-b flex flex-wrap gap-1.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        {quickQueries.map((q) => (
          <button
            key={q}
            onClick={() => askLore(q)}
            className="text-left text-[10.5px] px-2 py-1 rounded border hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-primary)',
            }}
          >
            {q}
          </button>
        ))}
      </div>

      {/* Forensic Q&A Feed (Structured Monospace/Sans Cards, Zero Chat Bubbles) */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {loreHistory.map((entry) => (
          <div
            key={entry.id}
            className="rounded border p-3 space-y-2"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="text-[12px] font-semibold leading-snug" style={{ color: 'var(--ink-primary)' }}>
                {entry.query}
              </div>
            </div>

            <div className="text-[10px] font-mono" style={{ color: 'var(--ink-muted)' }}>
              {entry.scopeLabel} · {entry.timestamp}
            </div>

            <p className="text-[12px] leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
              {entry.answer}
            </p>

            {entry.citations.length > 0 && (
              <div className="pt-1.5 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                {entry.citations.map((cit, idx) => (
                  <button
                    key={idx}
                    onClick={() => jumpToCitation(cit.sceneId, cit.paragraphIndex)}
                    className="w-full text-left group flex items-start gap-2 p-1.5 rounded border hover:border-neutral-400 transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-sidebar)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <span className="font-mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 shrink-0 flex items-center gap-0.5">
                      [{cit.label}]
                      <ArrowUpRight className="w-2.5 h-2.5 opacity-60 group-hover:opacity-100" />
                    </span>
                    <span className="text-[11px] italic line-clamp-2" style={{ color: 'var(--ink-muted)' }}>
                      “{cit.excerpt}”
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Forensic Query Input */}
      <form
        onSubmit={handleSubmit}
        className="p-3 border-t"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-sidebar)' }}
      >
        <div
          className="flex items-center gap-2 px-2.5 py-1.5 rounded border"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Query manuscript canon & lore…"
            className="w-full bg-transparent text-[12px] outline-none"
            style={{ color: 'var(--ink-primary)' }}
          />
        </div>
        <div className="mt-1.5 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
          Read-only retrieval over Ch. 1–{scrubChapter}. Never writes prose.
        </div>
      </form>
    </aside>
  );
};
