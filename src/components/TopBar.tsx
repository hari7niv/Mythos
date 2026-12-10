import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  Maximize2,
  Minus,
  MoreHorizontal,
  Search,
  Square,
  X,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { ThemeMode, ViewTab } from '@/types/studio';

interface TopBarProps {
  onOpenTypography?: () => void;
  onOpenModels?: () => void;
  onOpenPrivacy?: () => void;
  onOpenDiagnostics?: () => void;
  onOpenAttributes?: () => void;
  onOpenWritingSettings?: () => void;
  onOpenBookSafety?: () => void;
  onOpenScanBook?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  onOpenTypography,
  onOpenModels,
  onOpenPrivacy,
  onOpenDiagnostics,
  onOpenAttributes,
  onOpenWritingSettings,
  onOpenBookSafety,
  onOpenScanBook,
}) => {
  const {
    screen,
    returnToLibrary,
    activeTab,
    setActiveTab,
    theme,
    setThemeMode,
    editorMode,
    setEditorMode,
    focusMode,
    toggleFocusMode,
    binderOpen,
    toggleBinder,
    loreDrawerOpen,
    toggleLoreDrawer,
    setCommandPaletteOpen,
    bookTitle,
    currentBookId,
    exportBook,
    scrubChapter,
    totalChapters,
    setScrubChapter,
    conflicts,
  } = useStudioStore();

  const [platform, setPlatform] = useState<string>('win32');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    window.electronAPI?.window?.getPlatform().then(setPlatform).catch(() => {});
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [menuOpen]);

  const tabs: { id: ViewTab; label: string; shortcut: string }[] = [
    { id: 'write', label: 'Write', shortcut: '1' },
    { id: 'timeline', label: 'Timeline', shortcut: '2' },
    { id: 'graph', label: 'Characters', shortcut: '3' },
    { id: 'inbox', label: 'Inbox', shortcut: '4' },
  ];
  const openIssueCount = conflicts.filter((c) =>
    c.dbStatus ? c.dbStatus === 'open' : c.status === 'contradiction'
  ).length;

  const themeLabels: Record<ThemeMode, string> = {
    paper: 'Light',
    matte: 'Dark',
    sepia: 'Sepia',
  };

  return (
    <header className="app-drag h-11 w-full flex items-center justify-between px-4 border-b border-border bg-bg shrink-0 transition-colors duration-ui">
      {/* Left: Back to Library + Book Title (or Mythos on Library screen) */}
      <div className="flex items-center gap-2 min-w-0">
        {platform === 'darwin' && <div className="w-16 shrink-0" />}
        {screen === 'library' ? (
          <span className="app-no-drag text-sm font-semibold text-text">
            Mythos
          </span>
        ) : (
          <div className="app-no-drag flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => returnToLibrary()}
              className="flex items-center gap-1 px-2 py-1 -ml-2 rounded-control text-xs text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui shrink-0"
              title="Back to Library"
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
              <span>Library</span>
            </button>
            <span className="text-xs text-text-muted">/</span>
            <span className="text-sm font-semibold text-text truncate">
              {bookTitle}
            </span>
          </div>
        )}
      </div>

      {/* Center: View Switcher (only inside a book) */}
      {screen === 'editor' ? (
        <nav
          className="app-no-drag flex items-center p-1 rounded-surface bg-surface"
          aria-label="Primary views"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                title={`${tab.label} (Ctrl/Cmd + ${tab.shortcut})`}
                className={`px-3 py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                  active
                    ? 'bg-bg text-text shadow-sm'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                {tab.label}
                {tab.id === 'inbox' && openIssueCount > 0 && (
                  <span className="ml-1.5 px-1.5 py-0.2 rounded-full bg-warning/15 text-warning text-[10px] tabular-nums">
                    {openIssueCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      ) : (
        <div />
      )}

      {/* Right: Search + Single Workspace Menu + Minimal Window Controls */}
      <div className="app-no-drag flex items-center gap-1">
        {screen === 'editor' && (
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Search (Ctrl/Cmd + K)"
            aria-label="Search"
            className="p-2 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          >
            <Search className="w-4 h-4" strokeWidth={1.5} />
          </button>
        )}

        {/* Single Settings & Tools Menu */}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            title="Workspace menu"
            aria-label="Workspace menu"
            aria-expanded={menuOpen}
            className={`p-2 rounded-control transition-colors duration-ui ${
              menuOpen
                ? 'bg-surface text-text'
                : 'text-text-muted hover:text-text hover:bg-surface'
            }`}
          >
            <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} />
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-2 w-72 rounded-surface border border-border bg-bg shadow-float p-2 z-50 space-y-1 transition-all duration-ui"
            >
              {screen === 'editor' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      toggleLoreDrawer();
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                  >
                    <span>Ask about your story</span>
                    <span className="text-xs text-text-muted">
                      {loreDrawerOpen ? 'Open' : 'Ctrl+I'}
                    </span>
                  </button>

                  {activeTab === 'write' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          toggleBinder();
                          setMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                      >
                        <span>Chapters sidebar</span>
                        <span className="text-xs text-text-muted">
                          {binderOpen && !focusMode ? 'Shown' : 'Hidden'}
                        </span>
                      </button>

                      {onOpenTypography && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenTypography();
                            setMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                        >
                          <span>Text & style</span>
                          <span className="text-xs text-text-muted">Customize</span>
                        </button>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      toggleFocusMode();
                      setMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                  >
                    <span className="flex items-center gap-2">
                      <Maximize2 className="w-4 h-4 text-text-muted" strokeWidth={1.5} />
                      <span>Focus mode</span>
                    </span>
                    <span className="text-xs text-text-muted">
                      {focusMode ? 'On' : 'Ctrl+\\'}
                    </span>
                  </button>

                  {activeTab === 'write' && (
                    <button
                      type="button"
                      onClick={() =>
                        setEditorMode(editorMode === 'draft' ? 'typeset' : 'draft')
                      }
                      className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                    >
                      <span>Book preview</span>
                      <span className="text-xs text-text-muted">
                        {editorMode === 'typeset' ? 'On' : 'Off'}
                      </span>
                    </button>
                  )}

                  <div className="my-1 border-t border-border" />

                  {currentBookId && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          void exportBook(currentBookId, 'docx');
                          setMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                      >
                        <span>Export manuscript</span>
                        <span className="text-xs text-text-muted">.docx</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void exportBook(currentBookId, 'markdown');
                          setMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                      >
                        <span>Export Markdown</span>
                        <span className="text-xs text-text-muted">.md</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void exportBook(currentBookId, 'mythos');
                          setMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                      >
                        <span>Export backup copy</span>
                        <span className="text-xs text-text-muted">.mythos</span>
                      </button>
                      {onOpenBookSafety && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenBookSafety();
                            setMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                        >
                          <span>Backups &amp; rebuild</span>
                          <span className="text-xs text-text-muted">Restore / re-scan</span>
                        </button>
                      )}
                      {onOpenScanBook && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenScanBook();
                            setMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                        >
                          <span>Scan whole book…</span>
                          <span className="text-xs text-text-muted">Quick or full</span>
                        </button>
                      )}
                      <div className="my-1 border-t border-border" />
                    </>
                  )}
                </>
              )}

              {onOpenModels && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenModels();
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                >
                  <span>Models</span>
                  <span className="text-xs text-text-muted">Providers & roles</span>
                </button>
              )}

              {onOpenPrivacy && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenPrivacy();
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                >
                  <span>Privacy</span>
                  <span className="text-xs text-text-muted">Hosts &amp; network lock</span>
                </button>
              )}

              {onOpenDiagnostics && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenDiagnostics();
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                >
                  <span>Diagnostics</span>
                  <span className="text-xs text-text-muted">Health, logs &amp; DB</span>
                </button>
              )}

              {onOpenAttributes && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenAttributes();
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                >
                  <span>Attributes</span>
                  <span className="text-xs text-text-muted">Traits, states & synonyms</span>
                </button>
              )}

              {onOpenWritingSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenWritingSettings();
                    setMenuOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-control text-sm text-text hover:bg-surface transition-colors duration-ui"
                >
                  <span>Spelling & grammar</span>
                  <span className="text-xs text-text-muted">Dictionary & LanguageTool</span>
                </button>
              )}

              {/* Theme selector */}
              <div className="px-3 py-1.5 space-y-1.5">
                <div className="text-xs text-text-muted">Appearance</div>
                <div className="grid grid-cols-3 gap-1 p-0.5 rounded-surface bg-surface">
                  {(['paper', 'sepia', 'matte'] as ThemeMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setThemeMode(mode)}
                      className={`py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                        theme === mode
                          ? 'bg-bg text-text shadow-sm'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      {themeLabels[mode]}
                    </button>
                  ))}
                </div>
              </div>

              {screen === 'editor' && (
                <>
                  <div className="my-1 border-t border-border" />

                  <div className="px-3 py-2 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-text-muted">Story so far</span>
                      <span className="font-medium text-text tabular-nums">
                        Chapter {scrubChapter} of {totalChapters}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={totalChapters}
                      value={scrubChapter}
                      onChange={(e) => setScrubChapter(Number(e.target.value))}
                      className="w-full h-1.5 accent-accent cursor-pointer"
                      aria-label="Story so far chapter slider"
                    />
                  </div>
                </>
              )}

              <div className="my-1 border-t border-border" />

              <div className="px-3 py-1.5 text-xs text-text-muted">
                Saved locally · 100% Human-Written
              </div>
            </div>
          )}
        </div>

        {/* Native-looking minimal Windows/Linux window controls */}
        {platform !== 'darwin' && (
          <div className="flex items-center ml-2 pl-2 border-l border-border">
            <button
              type="button"
              onClick={() => window.electronAPI?.window?.minimize()}
              className="w-8 h-8 flex items-center justify-center rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
              aria-label="Minimize window"
            >
              <Minus className="w-4 h-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => window.electronAPI?.window?.maximize()}
              className="w-8 h-8 flex items-center justify-center rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
              aria-label="Maximize window"
            >
              <Square className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => window.electronAPI?.window?.close()}
              className="w-8 h-8 flex items-center justify-center rounded-control text-text-muted hover:bg-danger hover:text-bg transition-colors duration-ui"
              aria-label="Close window"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
