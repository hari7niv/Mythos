import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TopBar } from '@/components/TopBar';
import { LibraryView } from '@/components/LibraryView';
import { ManuscriptBinder } from '@/components/ManuscriptBinder';
import { BookEditor } from '@/components/BookEditor';
import { LoreDrawer } from '@/components/LoreDrawer';
import { TimelineView } from '@/components/TimelineView';
import { CharacterGraphView } from '@/components/CharacterGraphView';
import { ReviewInboxView } from '@/components/ReviewInboxView';
import { PrivacySettingsModal } from '@/components/PrivacySettingsModal';
import { DiagnosticsModal } from '@/components/DiagnosticsModal';
import { EntityDossierDrawer } from '@/components/EntityDossierDrawer';
import { CommandPalette } from '@/components/CommandPalette';
import { BookSafetyModal } from '@/components/BookSafetyModal';
import { ScanBookModal } from '@/components/ScanBookModal';
import { FirstRunWizardModal } from '@/components/FirstRunWizardModal';
import { ModelsSettingsModal } from '@/components/ModelsSettingsModal';
import { AttributeRegistryModal } from '@/components/AttributeRegistryModal';
import { WritingSettingsModal } from '@/components/WritingSettingsModal';
import { modelsBridge } from '@/services/modelsBridge';
import { timelineGraphBridge } from '@/services/timelineGraphBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProviderHealth, WorkerStatusEvent } from '@/types/studio';

export const App: React.FC = () => {
  const {
    screen,
    initLibrary,
    flushSave,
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
    setCommandPaletteOpen,
    deletedStructureUndo,
    undoDeleteBinderNode,
    currentBookId,
    bookTitle,
    corruptBookReport,
    dismissCorruptBookReport,
    scanPromptBookId,
    dismissScanPrompt,
  } = useStudioStore();

  const draggingLeft = useRef(false);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [modelsConfigured, setModelsConfigured] = useState(true);
  const [attributesOpen, setAttributesOpen] = useState(false);
  const [writingSettingsOpen, setWritingSettingsOpen] = useState(false);
  const [modelHealth, setModelHealth] = useState<ProviderHealth | null>(null);
  const [workerBanner, setWorkerBanner] = useState<WorkerStatusEvent | null>(null);

  const refreshModelHealth = useCallback(() => {
    modelsBridge
      .getSettings()
      .then((s) => {
        const hasExtraction = Boolean(
          s.roles.extraction?.providerId && s.roles.extraction?.model?.trim()
        );
        setModelsConfigured(hasExtraction);
      })
      .catch(() => {});
    modelsBridge
      .checkActiveHealth()
      .then(setModelHealth)
      .catch(() => {});
  }, []);

  // Load local library, global settings, initial model health, and live delta subscription
  useEffect(() => {
    initLibrary();
    refreshModelHealth();
    modelsBridge
      .getSettings()
      .then((s) => {
        if (!s.onboardingCompleted && s.providers.length === 0) {
          setWizardOpen(true);
        }
      })
      .catch(() => {});
    let bannerTimer: number | null = null;
    const unsubDelta = timelineGraphBridge.onProjectDelta((delta) => {
      useStudioStore.getState().applyProjectDelta(delta);
    });
    const unsubWorker =
      window.electronAPI?.worker?.onStatus((status) => {
        setWorkerBanner(status);
        if (bannerTimer !== null) {
          window.clearTimeout(bannerTimer);
          bannerTimer = null;
        }
        if (status.state === 'restarted') {
          bannerTimer = window.setTimeout(() => {
            setWorkerBanner((curr) =>
              curr?.state === 'restarted' ? null : curr
            );
          }, 5000);
        }
      }) || (() => {});
    return () => {
      unsubDelta();
      unsubWorker();
      if (bannerTimer !== null) window.clearTimeout(bannerTimer);
    };
  }, [initLibrary, refreshModelHealth]);

  // Save on window blur or unload so edits are never lost
  useEffect(() => {
    const handleFlush = () => {
      flushSave();
    };
    window.addEventListener('blur', handleFlush);
    window.addEventListener('beforeunload', handleFlush);
    return () => {
      window.removeEventListener('blur', handleFlush);
      window.removeEventListener('beforeunload', handleFlush);
    };
  }, [flushSave]);

  // Apply light / dark / sepia theme classes to document root
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'sepia');
    if (theme === 'matte') {
      root.classList.add('dark');
    } else if (theme === 'sepia') {
      root.classList.add('sepia');
    }
  }, [theme]);

  // Global keyboard shortcuts (active inside book editor)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || screen !== 'editor') return;

      if (e.key === '1') {
        e.preventDefault();
        setActiveTab('write');
      } else if (e.key === '2') {
        e.preventDefault();
        setActiveTab('timeline');
      } else if (e.key === '3') {
        e.preventDefault();
        setActiveTab('graph');
      } else if (e.key === '4') {
        e.preventDefault();
        setActiveTab('inbox');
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
  }, [screen, setActiveTab, setCommandPaletteOpen, toggleFocusMode, toggleLoreDrawer]);

  // Resizable chapters sidebar divider
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (draggingLeft.current) {
        setBinderWidth(e.clientX);
      }
    };
    const onMouseUp = () => {
      draggingLeft.current = false;
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [setBinderWidth]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-bg text-text">
      <TopBar
        onOpenTypography={() => {
          setActiveTab('write');
          setTypographyOpen(true);
        }}
        onOpenModels={() => setModelsOpen(true)}
        onOpenPrivacy={() => setPrivacyOpen(true)}
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        onOpenAttributes={() => setAttributesOpen(true)}
        onOpenWritingSettings={() => setWritingSettingsOpen(true)}
        onOpenBookSafety={() => setSafetyOpen(true)}
        onOpenScanBook={() => setScanModalOpen(true)}
      />

      {screen === 'library' ? (
        <LibraryView />
      ) : (
        <main className="flex-1 flex min-h-0 overflow-hidden relative">
          {activeTab === 'write' && (
            <>
              {binderOpen && !focusMode && (
                <>
                  <div
                    style={{ width: `${binderWidth}px` }}
                    className="h-full shrink-0 transition-all duration-ui"
                  >
                    <ManuscriptBinder />
                  </div>
                  <div
                    onMouseDown={() => {
                      draggingLeft.current = true;
                    }}
                    className="w-1 h-full cursor-col-resize hover:bg-border transition-colors duration-ui shrink-0"
                    title="Resize chapters sidebar"
                  />
                </>
              )}

              <BookEditor
                typographyOpen={typographyOpen}
                setTypographyOpen={setTypographyOpen}
                modelHealth={modelHealth}
                modelsConfigured={modelsConfigured}
                onOpenModels={() => setModelsOpen(true)}
                onOpenWritingSettings={() => setWritingSettingsOpen(true)}
                onOpenScanBook={() => setScanModalOpen(true)}
              />
            </>
          )}

          {activeTab === 'timeline' && <TimelineView />}
          {activeTab === 'graph' && <CharacterGraphView />}
          {activeTab === 'inbox' && <ReviewInboxView />}

          {loreDrawerOpen && <LoreDrawer />}
          <EntityDossierDrawer />

          {deletedStructureUndo && (
            <div className="fixed bottom-5 right-5 z-50 flex items-center gap-3 px-4 py-2.5 rounded-surface border border-border bg-bg shadow-float text-sm">
              <span className="text-text">
                Removed “{deletedStructureUndo.label}”.
              </span>
              <button
                type="button"
                onClick={() => undoDeleteBinderNode()}
                className="text-xs font-semibold text-accent hover:underline"
              >
                Undo
              </button>
            </div>
          )}
        </main>
      )}

      <CommandPalette />
      <FirstRunWizardModal
        open={wizardOpen}
        onClose={() => {
          setWizardOpen(false);
          refreshModelHealth();
        }}
        onCompleted={() => {
          setWizardOpen(false);
          refreshModelHealth();
        }}
        onOpenModels={() => {
          setWizardOpen(false);
          setModelsOpen(true);
        }}
      />
      <ModelsSettingsModal
        open={modelsOpen}
        onClose={() => {
          setModelsOpen(false);
          refreshModelHealth();
        }}
        onHealthUpdated={setModelHealth}
        onOpenWizard={() => {
          setModelsOpen(false);
          setWizardOpen(true);
        }}
      />
      <PrivacySettingsModal
        open={privacyOpen}
        onClose={() => {
          setPrivacyOpen(false);
          refreshModelHealth();
        }}
        onOpenModels={() => {
          setPrivacyOpen(false);
          setModelsOpen(true);
        }}
      />
      <DiagnosticsModal
        open={diagnosticsOpen}
        bookId={currentBookId || null}
        onClose={() => setDiagnosticsOpen(false)}
      />
      <AttributeRegistryModal
        open={attributesOpen}
        onClose={() => setAttributesOpen(false)}
      />
      <WritingSettingsModal
        open={writingSettingsOpen}
        onClose={() => setWritingSettingsOpen(false)}
      />
      <BookSafetyModal
        open={Boolean(corruptBookReport) || safetyOpen}
        bookId={corruptBookReport?.bookId || currentBookId || null}
        bookTitle={corruptBookReport ? undefined : bookTitle}
        initialIntegrityReport={corruptBookReport}
        onClose={() => {
          dismissCorruptBookReport();
          setSafetyOpen(false);
        }}
      />
      <ScanBookModal
        open={Boolean(scanPromptBookId) || scanModalOpen}
        bookId={scanPromptBookId || currentBookId || null}
        bookTitle={bookTitle}
        onClose={() => {
          dismissScanPrompt();
          setScanModalOpen(false);
        }}
        onOpenModels={() => {
          dismissScanPrompt();
          setScanModalOpen(false);
          setModelsOpen(true);
        }}
      />

      {workerBanner && (
        <div
          role={workerBanner.fatal ? 'alert' : 'status'}
          className={`fixed bottom-11 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-surface border bg-bg shadow-float text-xs ${
            workerBanner.fatal
              ? 'border-danger text-danger font-medium'
              : 'border-border text-text'
          }`}
        >
          {workerBanner.message ||
            (workerBanner.state === 'restarted'
              ? 'Background engine restarted'
              : 'Background engine restarting…')}
        </div>
      )}
    </div>
  );
};

export default App;
