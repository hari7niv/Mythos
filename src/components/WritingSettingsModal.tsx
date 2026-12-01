import React, { useEffect, useState } from 'react';
import { RefreshCw, Trash2, X } from 'lucide-react';
import { writingBridge } from '@/services/writingBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  LanguageToolStatus,
  SpellGrammarSettings,
  SpellingLocale,
} from '@/types/studio';

interface WritingSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export const WritingSettingsModal: React.FC<WritingSettingsModalProps> = ({
  open,
  onClose,
}) => {
  const {
    currentBookId,
    activeSceneId,
    globalSettings,
    updateSpellGrammarSettings,
    setSceneWritingIssues,
  } = useStudioStore();

  const current: SpellGrammarSettings = globalSettings.spellGrammar ?? {
    dictionaryLocale: 'en-US',
    languageToolEnabled: false,
    allowFragmentsInFiction: true,
  };

  const [ltStatus, setLtStatus] = useState<LanguageToolStatus | null>(null);
  const [checkingLt, setCheckingLt] = useState(false);
  const [jarInput, setJarInput] = useState(current.languageToolJarPath || '');
  const [dictWords, setDictWords] = useState<
    Array<{ word: string; kind: 'custom' | 'ignored'; createdAt: string }>
  >([]);

  const refreshStatus = async () => {
    setCheckingLt(true);
    try {
      const status = await writingBridge.getLanguageToolStatus();
      setLtStatus(status);
    } finally {
      setCheckingLt(false);
    }
  };

  const refreshDictionary = async () => {
    if (!currentBookId) {
      setDictWords([]);
      return;
    }
    const rows = await writingBridge.getBookDictionary(currentBookId);
    setDictWords(rows);
  };

  useEffect(() => {
    if (!open) return;
    setJarInput(current.languageToolJarPath || '');
    void refreshStatus();
    void refreshDictionary();
  }, [open, currentBookId]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, onClose]);

  if (!open) return null;

  const handleToggleLt = async (enabled: boolean) => {
    await updateSpellGrammarSettings({ languageToolEnabled: enabled });
    await refreshStatus();
  };

  const handleSaveJarPath = async () => {
    await updateSpellGrammarSettings({
      languageToolJarPath: jarInput.trim() || undefined,
    });
    await refreshStatus();
  };

  const handleRemoveWord = async (word: string) => {
    if (!currentBookId) return;
    await writingBridge.removeFromDictionary(currentBookId, word);
    await refreshDictionary();
    if (activeSceneId) {
      const updated = await writingBridge.recheckScene(
        currentBookId,
        activeSceneId
      );
      setSceneWritingIssues(currentBookId, activeSceneId, updated);
    }
  };

  const statusTone =
    ltStatus?.state === 'ready'
      ? 'text-success'
      : ltStatus?.state === 'missing-java' ||
          ltStatus?.state === 'missing-jar' ||
          ltStatus?.state === 'error'
        ? 'text-warning'
        : 'text-text-muted';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Spelling and grammar settings"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-text">
              Spelling & grammar
            </h2>
            <p className="text-xs text-text-muted">
              100% offline spellcheck plus optional local LanguageTool grammar checking.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close spelling and grammar settings"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-sm">
          {/* Spelling Locale */}
          <section className="space-y-2">
            <div className="text-sm font-semibold text-text">
              Spelling dictionary
            </div>
            <p className="text-xs text-text-muted">
              Entity names and aliases in your book are automatically ignored.
            </p>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-surface bg-surface max-w-xs text-xs">
              {(
                [
                  { id: 'en-US', label: 'English (US)' },
                  { id: 'en-GB', label: 'English (UK)' },
                ] as Array<{ id: SpellingLocale; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    void updateSpellGrammarSettings({
                      dictionaryLocale: opt.id,
                    })
                  }
                  className={`py-1.5 rounded-control font-medium transition-colors duration-ui ${
                    current.dictionaryLocale === opt.id
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>

          {/* Local LanguageTool */}
          <section className="pt-4 border-t border-border space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-text">
                  Local LanguageTool grammar
                </div>
                <p className="text-xs text-text-muted">
                  Runs as a local Java subprocess on 127.0.0.1. Never sends text online.
                </p>
              </div>
              <input
                type="checkbox"
                checked={current.languageToolEnabled}
                onChange={(e) => void handleToggleLt(e.target.checked)}
                aria-label="Enable local LanguageTool grammar checking"
                className="mt-1 accent-accent w-4 h-4 cursor-pointer"
              />
            </div>

            {ltStatus && (
              <div className="p-3 rounded-surface border border-border bg-surface space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className={`font-medium ${statusTone}`}>
                    {ltStatus.message}
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshStatus()}
                    disabled={checkingLt}
                    className="flex items-center gap-1 text-text-muted hover:text-text disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${checkingLt ? 'animate-spin' : ''}`}
                      strokeWidth={1.5}
                    />
                    <span>Recheck</span>
                  </button>
                </div>
                {ltStatus.downloadHint && (
                  <p className="text-text-muted leading-relaxed">
                    {ltStatus.downloadHint}
                  </p>
                )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={jarInput}
                onChange={(e) => setJarInput(e.target.value)}
                placeholder="Optional path to languagetool-server.jar"
                className="flex-1 px-3 py-1.5 rounded-control border border-border bg-surface text-xs text-text placeholder:text-text-muted outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSaveJarPath()}
                className="px-3 py-1.5 rounded-control border border-border text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
              >
                Apply path
              </button>
            </div>

            <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
              <div>
                <div className="text-sm text-text">
                  Allow fragments in fiction
                </div>
                <p className="text-xs text-text-muted">
                  Skips intentional dialogue-style and dramatic fragments.
                </p>
              </div>
              <input
                type="checkbox"
                checked={current.allowFragmentsInFiction}
                onChange={(e) =>
                  void updateSpellGrammarSettings({
                    allowFragmentsInFiction: e.target.checked,
                  })
                }
                className="accent-accent w-4 h-4 cursor-pointer shrink-0"
              />
            </label>
          </section>

          {/* Per-Book Custom Dictionary */}
          {currentBookId && (
            <section className="pt-4 border-t border-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-text">
                  Book dictionary & ignored terms
                </span>
                <span className="text-xs text-text-muted tabular-nums">
                  {dictWords.length}
                </span>
              </div>

              {dictWords.length === 0 ? (
                <p className="text-xs text-text-muted">
                  Words you add or ignore in this book will appear here.
                </p>
              ) : (
                <div className="max-h-40 overflow-y-auto divide-y divide-border rounded-surface border border-border bg-surface/40">
                  {dictWords.map((entry) => (
                    <div
                      key={entry.word}
                      className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-medium text-text">
                          {entry.word}
                        </span>
                        <span className="ml-2 text-text-muted">
                          ({entry.kind})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRemoveWord(entry.word)}
                        aria-label={`Remove ${entry.word}`}
                        className="p-1 rounded-control text-text-muted hover:text-danger hover:bg-surface"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
