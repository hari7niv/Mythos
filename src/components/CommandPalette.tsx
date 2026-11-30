import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FileText, Search, User } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

interface PaletteItem {
  id: string;
  group: 'Unresolved Contradictions' | 'Scenes & Chapters' | 'Character & Lore Dossiers';
  title: string;
  subtitle: string;
  action: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    scenes,
    entities,
    conflicts,
    selectScene,
    setActiveTab,
    jumpToCitation,
    openEntityDossier,
  } = useStudioStore();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [commandPaletteOpen]);

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];

    conflicts
      .filter((c) => c.status === 'contradiction')
      .forEach((c) => {
        list.push({
          id: `conf-${c.id}`,
          group: 'Unresolved Contradictions',
          title: `Conflict: ${c.entityName} (${c.attribute}) — Ch. ${c.chapterNumber}`,
          subtitle: `Established "${c.establishedValue}" vs "${c.conflictingText}" at ¶${c.paragraphIndex}`,
          action: () => {
            jumpToCitation(c.sceneId, c.paragraphIndex);
            setCommandPaletteOpen(false);
          },
        });
      });

    Object.values(scenes)
      .sort((a, b) => a.sequenceIndex - b.sequenceIndex)
      .forEach((s) => {
        list.push({
          id: `scene-${s.id}`,
          group: 'Scenes & Chapters',
          title: s.chapterNumber > 0 ? `Ch. ${s.chapterNumber}: ${s.title}` : s.title,
          subtitle: `${s.dateline} · ${s.wordCount} words`,
          action: () => {
            selectScene(s.id);
            setActiveTab('write');
            setCommandPaletteOpen(false);
          },
        });
      });

    Object.values(entities).forEach((e) => {
      list.push({
        id: `ent-${e.id}`,
        group: 'Character & Lore Dossiers',
        title: e.name,
        subtitle: `${e.category.toUpperCase()} · ${e.role}`,
        action: () => {
          openEntityDossier(e.id);
          setCommandPaletteOpen(false);
        },
      });
    });

    if (!query.trim()) return list;
    const q = query.toLowerCase();
    return list.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.subtitle.toLowerCase().includes(q) ||
        i.group.toLowerCase().includes(q)
    );
  }, [
    conflicts,
    scenes,
    entities,
    query,
    jumpToCitation,
    selectScene,
    setActiveTab,
    openEntityDossier,
    setCommandPaletteOpen,
  ]);

  if (!commandPaletteOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setCommandPaletteOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && items[selectedIndex]) {
      e.preventDefault();
      items[selectedIndex].action();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-black/35"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-md border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div
          className="flex items-center gap-2.5 px-3.5 py-2.5 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Jump to chapter, character dossier, or unresolved contradiction…"
            className="w-full bg-transparent text-[13px] outline-none"
            style={{ color: 'var(--ink-primary)' }}
          />
          <kbd
            className="px-1.5 py-0.5 text-[10px] font-mono rounded border"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
          >
            ESC
          </kbd>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              No matching chapters, dossiers, or contradictions.
            </div>
          ) : (
            items.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  onClick={item.action}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className="w-full text-left flex items-center gap-3 px-3 py-2 rounded transition-colors"
                  style={{
                    backgroundColor: isSelected ? 'var(--bg-sidebar)' : 'transparent',
                  }}
                >
                  {item.group === 'Unresolved Contradictions' ? (
                    <AlertTriangle className="w-4 h-4 text-canon-crimson shrink-0" />
                  ) : item.group === 'Scenes & Chapters' ? (
                    <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                  ) : (
                    <User className="w-4 h-4 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium truncate">{item.title}</div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--ink-muted)' }}>
                      {item.subtitle}
                    </div>
                  </div>
                  <span
                    className="text-[10px] font-mono uppercase shrink-0"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {item.group.split(' ')[0]}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
