import React, { useEffect, useRef } from 'react';
import { TopBar } from '@/components/TopBar';
import { ManuscriptBinder } from '@/components/ManuscriptBinder';
import { BookEditor } from '@/components/BookEditor';
import { LoreDrawer } from '@/components/LoreDrawer';
import { TimelineView } from '@/components/TimelineView';
import { CharacterGraphView } from '@/components/CharacterGraphView';
import { EntityDossierDrawer } from '@/components/EntityDossierDrawer';
import { CommandPalette } from '@/components/CommandPalette';
import { useStudioStore } from '@/store/useStudioStore';

export const App: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    theme,
    focusMode,
    toggleFocusMode,
    binderOpen,
    loreDrawerOpen,
    toggleLoreDrawer,
    binderWidth,
    setBinderWidth,
    loreDrawerWidth,
    setLoreDrawerWidth,
    setCommandPaletteOpen,
  } = useStudioStore();

  const draggingLeft = useRef(false);
  const draggingRight = useRef(false);

  // Apply theme class to document root
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'matte') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      if (e.key === '1') {
        e.preventDefault();
        setActiveTab('write');
      } else if (e.key === '2') {
        e.preventDefault();
        setActiveTab('timeline');
      } else if (e.key === '3') {
        e.preventDefault();
        setActiveTab('graph');
      } else if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(true);
      } else if (e.key === '\\') {
        e.preventDefault();
        toggleFocusMode();
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault();
        toggleLoreDrawer();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveTab, setCommandPaletteOpen, toggleFocusMode, toggleLoreDrawer]);

  // Resizable divider handlers
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (draggingLeft.current) {
        setBinderWidth(e.clientX);
      } else if (draggingRight.current) {
        setLoreDrawerWidth(window.innerWidth - e.clientX);
      }
    };
    const onMouseUp = () => {
      draggingLeft.current = false;
      draggingRight.current = false;
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [setBinderWidth, setLoreDrawerWidth]);

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--ink-primary)',
      }}
    >
      <TopBar />

      <main className="flex-1 flex min-h-0 overflow-hidden relative">
        {activeTab === 'write' && (
          <>
            {binderOpen && !focusMode && (
              <>
                <div style={{ width: `${binderWidth}px` }} className="h-full shrink-0">
                  <ManuscriptBinder />
                </div>
                <div
                  onMouseDown={() => {
                    draggingLeft.current = true;
                  }}
                  className="w-1 h-full cursor-col-resize hover:bg-neutral-400/40 transition-colors shrink-0"
                  title="Drag to resize binder"
                />
              </>
            )}

            <BookEditor />

            {loreDrawerOpen && !focusMode && (
              <>
                <div
                  onMouseDown={() => {
                    draggingRight.current = true;
                  }}
                  className="w-1 h-full cursor-col-resize hover:bg-neutral-400/40 transition-colors shrink-0"
                  title="Drag to resize Lore drawer"
                />
                <div style={{ width: `${loreDrawerWidth}px` }} className="h-full shrink-0">
                  <LoreDrawer />
                </div>
              </>
            )}
          </>
        )}

        {activeTab === 'timeline' && <TimelineView />}
        {activeTab === 'graph' && <CharacterGraphView />}
      </main>

      <EntityDossierDrawer />
      <CommandPalette />
    </div>
  );
};

export default App;
