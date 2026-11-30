import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  GitBranch,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  Network,
  PanelRight,
  Search,
  Square,
  Sun,
  X,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { ViewTab } from '@/types/studio';

export const TopBar: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    theme,
    toggleTheme,
    focusMode,
    toggleFocusMode,
    loreDrawerOpen,
    toggleLoreDrawer,
    setCommandPaletteOpen,
    bookTitle,
    activeSceneId,
    scenes,
    scrubChapter,
    totalChapters,
    setScrubChapter,
    lastSavedAt,
    isSaving,
    conflicts,
  } = useStudioStore();

  const [platform, setPlatform] = useState<string>('win32');
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    window.electronAPI?.window?.getPlatform().then(setPlatform).catch(() => {});
    window.electronAPI?.window?.isMaximized().then(setIsMaximized).catch(() => {});
  }, []);

  const activeScene = scenes[activeSceneId];
  const unresolvedCount = conflicts.filter((c) => c.status === 'contradiction').length;

  const breadcrumb = activeScene
    ? activeScene.chapterNumber === 0
      ? `Front Matter › ${activeScene.title}`
      : activeScene.chapterNumber <= 9
        ? `Part I › Chapter ${activeScene.chapterNumber}`
        : activeScene.chapterNumber <= 15
          ? `Part II › Chapter ${activeScene.chapterNumber}`
          : `Back Matter › ${activeScene.title}`
    : 'Manuscript';

  const tabs: { id: ViewTab; label: string; icon: React.ReactNode; shortcut: string }[] = [
    { id: 'write', label: 'Write', icon: <BookOpen className="w-3.5 h-3.5" />, shortcut: '1' },
    { id: 'timeline', label: 'Timeline', icon: <GitBranch className="w-3.5 h-3.5" />, shortcut: '2' },
    {
      id: 'graph',
      label: 'Relation Map',
      icon: <Network className="w-3.5 h-3.5" />,
      shortcut: '3',
    },
  ];

  const handleMaximize = async () => {
    await window.electronAPI?.window?.maximize();
    const max = await window.electronAPI?.window?.isMaximized();
    if (typeof max === 'boolean') setIsMaximized(max);
  };

  return (
    <header
      className="app-drag h-[40px] w-full flex items-center justify-between px-3 border-b shrink-0 transition-colors"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Left: Native Traffic Lights Spacer (macOS) + Book Title + Breadcrumb + Human-Written Pill */}
      <div className="flex items-center gap-2.5 min-w-0">
        {platform === 'darwin' && <div className="w-16 shrink-0" />}

        <div className="app-no-drag flex items-center gap-2 min-w-0">
          <span className="text-[12px] font-semibold tracking-tight truncate">
            {bookTitle}
          </span>
          <span
            className="text-[11px] truncate hidden md:inline"
            style={{ color: 'var(--ink-muted)' }}
          >
            {breadcrumb}
          </span>
        </div>

        <div
          className="app-no-drag hidden lg:flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10.5px] font-medium tracking-tight shrink-0"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-canvas)',
            color: 'var(--ink-muted)',
          }}
          title="Zero AI prose generation. All manuscript prose is 100% human-written."
        >
          <span className="w-1.5 h-1.5 rounded-full bg-canon-sage" />
          <span>{isSaving ? 'Saving…' : lastSavedAt} · 100% Human-Written</span>
        </div>

        {unresolvedCount > 0 && (
          <button
            onClick={() => setActiveTab('write')}
            className="app-no-drag hidden xl:flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium border border-canon-crimson/30 text-canon-crimson bg-canon-crimson/5 hover:bg-canon-crimson/10 transition-colors"
            title="Jump to unresolved continuity contradiction"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-canon-crimson" />
            <span>{unresolvedCount} Conflict</span>
          </button>
        )}
      </div>

      {/* Center: Segmented View Switcher (3 Tabs) */}
      <nav
        className="app-no-drag flex items-center p-0.5 rounded-md border"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
        aria-label="Workspace Views"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              title={`${tab.label} (Ctrl/Cmd + ${tab.shortcut})`}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-[12px] font-medium transition-all ${
                active
                  ? 'shadow-sm'
                  : 'opacity-65 hover:opacity-100'
              }`}
              style={
                active
                  ? {
                      backgroundColor: 'var(--bg-sidebar)',
                      color: 'var(--ink-primary)',
                    }
                  : { color: 'var(--ink-muted)' }
              }
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Canon Timeline Scrubber + Lore AI Toggle + Focus Mode + Window Controls */}
      <div className="app-no-drag flex items-center gap-2">
        {/* Global Canon Timeline Scrubber */}
        <div
          className="hidden sm:flex items-center gap-2 px-2 py-0.5 rounded border text-[11px]"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-canvas)',
          }}
          title="Scrub temporal canon state across chapters"
        >
          <span className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
            Canon State: <strong style={{ color: 'var(--ink-primary)' }}>Ch. {scrubChapter}</strong>
          </span>
          <input
            type="range"
            min={1}
            max={totalChapters}
            value={scrubChapter}
            onChange={(e) => setScrubChapter(Number(e.target.value))}
            className="w-20 h-1 accent-neutral-700 dark:accent-neutral-300 cursor-pointer"
            aria-label="Canon State Chapter Scrubber"
          />
        </div>

        <button
          onClick={() => setCommandPaletteOpen(true)}
          title="Command Palette (Ctrl/Cmd + K)"
          className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          style={{ color: 'var(--ink-muted)' }}
        >
          <Search className="w-3.5 h-3.5" />
        </button>

        {activeTab === 'write' && (
          <button
            onClick={toggleLoreDrawer}
            title="Toggle Ask Lore AI Drawer (Ctrl/Cmd + I)"
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11.5px] font-medium border transition-colors ${
              loreDrawerOpen && !focusMode ? 'opacity-100' : 'opacity-65 hover:opacity-100'
            }`}
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: loreDrawerOpen && !focusMode ? 'var(--bg-canvas)' : 'transparent',
              color: 'var(--ink-primary)',
            }}
          >
            <PanelRight className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Ask Lore AI</span>
          </button>
        )}

        <button
          onClick={toggleFocusMode}
          title="Distraction-Free Focus Mode (Ctrl/Cmd + \)"
          className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          style={{ color: focusMode ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
        >
          {focusMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
        </button>

        <button
          onClick={toggleTheme}
          title={`Switch to ${theme === 'paper' ? 'Matte Dark' : 'Archival Paper'} theme`}
          className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          style={{ color: 'var(--ink-muted)' }}
        >
          {theme === 'paper' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        </button>

        {/* Windows / Linux Custom Frameless Window Controls */}
        {platform !== 'darwin' && (
          <div className="flex items-center ml-1 pl-1.5 border-l" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => window.electronAPI?.window?.minimize()}
              className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              style={{ color: 'var(--ink-muted)' }}
              aria-label="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleMaximize}
              className="p-1.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              style={{ color: 'var(--ink-muted)' }}
              aria-label="Maximize"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              onClick={() => window.electronAPI?.window?.close()}
              className="p-1.5 rounded hover:bg-canon-crimson hover:text-white transition-colors"
              style={{ color: 'var(--ink-muted)' }}
              aria-label="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
