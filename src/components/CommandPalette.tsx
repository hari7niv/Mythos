import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, BookOpen, Search, SlidersHorizontal, User } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';

type GroupName = 'Continuity issues' | 'Chapters' | 'Characters' | 'Actions';

interface PaletteItem {
  id: string;
  group: GroupName;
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
    theme,
    focusMode,
    selectScene,
    setActiveTab,
    jumpToCitation,
    openEntityDossier,
    toggleTheme,
    toggleFocusMode,
    toggleLoreDrawer,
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
          group: 'Continuity issues',
          title: `${c.entityName}: ${c.attribute} in Chapter ${c.chapterNumber}`,
          subtitle: `${c.establishedValue} previously, written as "${c.conflictingText}"`,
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
          group: 'Chapters',
          title: s.chapterNumber > 0 ? `Chapter ${s.chapterNumber}: ${s.title}` : s.title,
          subtitle: `${s.wordCount} words`,
          action: () => {
            selectScene(s.id);
            setActiveTab('write');
            setCommandPaletteOpen(false);
          },
        });
      });

    Object.values(entities)
      .filter((e) => e.category === 'character')
      .forEach((e) => {
        list.push({
          id: `ent-${e.id}`,
          group: 'Characters',
          title: e.name,
          subtitle: e.role,
          action: () => {
            openEntityDossier(e.id);
            setCommandPaletteOpen(false);
          },
        });
      });

    list.push(
      {
        id: 'act-ask',
        group: 'Actions',
        title: 'Ask about your story',
        subtitle: 'Open story search panel',
        action: () => {
          toggleLoreDrawer();
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'act-theme',
        group: 'Actions',
        title: `Switch to ${theme === 'paper' ? 'Dark' : 'Light'} appearance`,
        subtitle: 'Change editor theme',
        action: () => {
          toggleTheme();
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'act-focus',
        group: 'Actions',
        title: focusMode ? 'Exit focus mode' : 'Enter focus mode',
        subtitle: 'Hide sidebars while writing',
        action: () => {
          toggleFocusMode();
          setCommandPaletteOpen(false);
        },
      }
    );

    const q = query.trim().toLowerCase();
    if (!q) return list;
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
    theme,
    focusMode,
    query,
    jumpToCitation,
    selectScene,
    setActiveTab,
    openEntityDossier,
    toggleLoreDrawer,
    toggleTheme,
    toggleFocusMode,
    setCommandPaletteOpen,
  ]);

  const grouped = useMemo(() => {
    const order: GroupName[] = [
      'Continuity issues',
      'Chapters',
      'Characters',
      'Actions',
    ];
    return order
      .map((group) => ({
        group,
        items: items.filter((item) => item.group === group),
      }))
      .filter((g) => g.items.length > 0);
  }, [items]);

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

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-text/20"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        role="dialog"
        aria-label="Command palette"
        className="w-[560px] max-w-[calc(100vw-2rem)] rounded-surface border border-border bg-bg shadow-float overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
          <Search className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Jump to a chapter, character, or action…"
            className="w-full bg-transparent text-sm text-text placeholder:text-text-muted outline-none"
          />
          <span className="text-xs text-text-muted shrink-0">Esc</span>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2 space-y-3">
          {grouped.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm text-text-muted">No matching results.</p>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="px-3 py-1 rounded-control bg-surface text-xs font-medium text-text hover:bg-border/60 transition-colors duration-ui"
              >
                Clear search
              </button>
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="space-y-0.5">
                <div className="px-3 py-1 text-xs font-medium text-text-muted">
                  {section.group}
                </div>
                {section.items.map((item) => {
                  runningIndex += 1;
                  const currentIdx = runningIndex;
                  const isSelected = currentIdx === selectedIndex;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={item.action}
                      onMouseEnter={() => setSelectedIndex(currentIdx)}
                      className={`w-full text-left flex items-center gap-3 px-3 py-2 rounded-control transition-colors duration-ui ${
                        isSelected ? 'bg-surface' : 'hover:bg-surface/60'
                      }`}
                    >
                      {item.group === 'Continuity issues' ? (
                        <AlertCircle className="w-4 h-4 text-danger shrink-0" strokeWidth={1.5} />
                      ) : item.group === 'Chapters' ? (
                        <BookOpen className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
                      ) : item.group === 'Characters' ? (
                        <User className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
                      ) : (
                        <SlidersHorizontal className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
                      )}
                      <div className="min-w-0 flex-1 flex items-baseline justify-between gap-3">
                        <span className="text-sm font-medium text-text truncate">
                          {item.title}
                        </span>
                        <span className="text-xs text-text-muted truncate tabular-nums shrink-0">
                          {item.subtitle}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
