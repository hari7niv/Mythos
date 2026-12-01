import React, { useState } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

export const LoreDrawer: React.FC = () => {
  const {
    activeSceneId,
    scenes,
    entities,
    scrubChapter,
    loreHistory,
    streamingAskStory,
    askLore,
    jumpToCitation,
    toggleLoreDrawer,
  } = useStudioStore();

  const [query, setQuery] = useState('');
  const [isQuerying, setIsQuerying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeScene = scenes[activeSceneId];
  const castNames = (activeScene?.castIds || [])
    .map((id) => entities[id]?.name.split(' ')[0])
    .filter(Boolean)
    .join(', ');

  const runQuery = async (text: string) => {
    if (!text.trim() || isQuerying) return;
    setIsQuerying(true);
    setErrorMsg(null);
    try {
      await askLore(text.trim());
    } catch {
      setErrorMsg('Could not search your manuscript right now.');
    } finally {
      setIsQuerying(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    const current = query;
    setQuery('');
    await runQuery(current);
  };

  const quickQueries = [
    'Where did Marcus leave the silver key?',
    'Does Elena know about the ambush yet?',
  ];

  return (
    <aside className="fixed top-11 right-0 bottom-0 w-[360px] max-w-full border-l border-border bg-bg shadow-float z-40 flex flex-col transition-transform duration-ui">
      {/* Sheet Header */}
      <div className="px-4 py-3 border-b border-border flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-text">Ask about your story</h2>
          <p className="text-xs text-text-muted tabular-nums">
            Chapters 1–{scrubChapter}
            {castNames ? ` · ${castNames}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleLoreDrawer}
          aria-label="Close panel"
          className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      {/* Quick Prompts */}
      <div className="px-4 py-3 border-b border-border flex flex-wrap gap-2">
        {quickQueries.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => runQuery(q)}
            disabled={isQuerying}
            className="text-left text-xs px-2.5 py-1.5 rounded-control bg-surface text-text hover:bg-border/60 transition-colors duration-ui disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Results Feed */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {isQuerying && (
          <div className="space-y-1.5 pb-4 border-b border-border">
            <div className="text-xs text-text-muted">
              Searching Chapters 1–{scrubChapter}…
            </div>
            {streamingAskStory && !streamingAskStory.characterId && streamingAskStory.text && (
              <p className="text-sm text-text-muted leading-relaxed whitespace-pre-wrap">
                {streamingAskStory.text}
              </p>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-surface border border-danger/40 text-xs text-danger space-y-2">
            <p>{errorMsg}</p>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-xs font-medium underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {loreHistory.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <p className="text-sm text-text-muted">
              Ask a factual question about characters, objects, or past scenes.
            </p>
            <button
              type="button"
              onClick={() => runQuery(quickQueries[0])}
              className="px-3 py-1.5 rounded-control bg-surface text-xs font-medium text-text hover:bg-border/60 transition-colors duration-ui"
            >
              Try an example question
            </button>
          </div>
        ) : (
          loreHistory.map((entry) => (
            <div key={entry.id} className="space-y-2 pb-4 border-b border-border last:border-b-0">
              <div className="text-sm font-medium text-text">{entry.query}</div>
              <p className="text-sm text-text-muted leading-relaxed">{entry.answer}</p>

              {entry.citations.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {entry.citations.map((cit, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => jumpToCitation(cit.sceneId, cit.paragraphIndex)}
                      className="w-full text-left flex items-start gap-2 p-2 rounded-control bg-surface hover:bg-border/60 transition-colors duration-ui"
                    >
                      <span className="text-xs font-medium text-accent shrink-0 flex items-center gap-0.5 tabular-nums">
                        {cit.label}
                        <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </span>
                      <span className="text-xs text-text-muted line-clamp-2">
                        “{cit.excerpt}”
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Query Input */}
      <form onSubmit={handleSubmit} className="p-3 border-t border-border">
        <div className="flex items-center gap-2 px-3 py-2 rounded-control border border-border bg-surface">
          <Search className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask a question about your story…"
            className="w-full bg-transparent text-sm text-text placeholder:text-text-muted outline-none"
          />
        </div>
      </form>
    </aside>
  );
};
