import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileText,
  GitMerge,
  Scissors,
  Upload,
  X,
} from 'lucide-react';
import { bookStorageBridge } from '@/services/bookStorageBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  ChapterBreakReason,
  ImportedChapterDraft,
  ImportProgressEvent,
  ManuscriptImportPreview,
} from '@/types/studio';
import {
  extractHtmlBlocks,
  mergeChapterWithPrevious,
  promoteSceneBreaksToChapters,
  renameChapterDraft,
  splitChapterAtParagraph,
  splitChapterAtScene,
  stripHtmlToText,
} from '@/utils/importPreviewOps';

interface ImportManuscriptModalProps {
  open: boolean;
  onClose: () => void;
}

const BREAK_REASON_LABELS: Record<ChapterBreakReason, string> = {
  'heading-keyword': 'Chapter heading',
  h1: 'Heading 1',
  h2: 'Heading 2',
  'page-break': 'Page break',
  'scene-break': 'Scene break',
  'single-chapter': 'Single section',
  manual: 'Manual split',
};

export const ImportManuscriptModal: React.FC<ImportManuscriptModalProps> = ({
  open,
  onClose,
}) => {
  const { commitImportedBook, importBookPackage } = useStudioStore();

  const [sourceTab, setSourceTab] = useState<'file' | 'paste'>('file');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteFormat, setPasteFormat] = useState<'txt' | 'md'>('md');
  const [pasteText, setPasteText] = useState('');

  const [jobId, setJobId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [preview, setPreview] = useState<ManuscriptImportPreview | null>(null);
  const [chapters, setChapters] = useState<ImportedChapterDraft[]>([]);
  const [bookTitle, setBookTitle] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [genre, setGenre] = useState('');
  const [expandedChapterId, setExpandedChapterId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setProgress(null);
    setBusy(false);
    setCommitting(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const unsub = bookStorageBridge.onImportProgress((ev) => {
      if (!jobId || !ev.jobId || ev.jobId === jobId) {
        setProgress(ev);
      }
    });
    return () => unsub();
  }, [open, jobId]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !committing) onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, busy, committing, onClose]);

  const totalWords = useMemo(
    () => chapters.reduce((sum, ch) => sum + ch.wordCount, 0),
    [chapters]
  );

  const totalSceneBreaks = useMemo(
    () => chapters.reduce((sum, ch) => sum + Math.max(0, ch.scenes.length - 1), 0),
    [chapters]
  );

  if (!open) return null;

  const applyParsedPreview = (nextPreview: ManuscriptImportPreview) => {
    setPreview(nextPreview);
    setChapters(nextPreview.chapters);
    setBookTitle(nextPreview.suggestedTitle || 'Imported Manuscript');
    setExpandedChapterId(null);
  };

  const handlePickFile = async () => {
    const nextJobId = `imp-${Date.now()}`;
    setJobId(nextJobId);
    setBusy(true);
    setErrorMsg(null);
    setProgress({
      jobId: nextJobId,
      stage: 'reading',
      percent: 5,
      message: 'Waiting for file selection…',
    });
    try {
      const res = await bookStorageBridge.pickAndParseManuscript({
        jobId: nextJobId,
      });
      if (res.canceled) {
        setProgress(null);
        return;
      }
      if (res.error || !res.preview) {
        setErrorMsg(res.error || 'Could not import the selected manuscript.');
        setProgress(null);
        return;
      }
      applyParsedPreview(res.preview);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setProgress(null);
    } finally {
      setBusy(false);
    }
  };

  const handleBrowserFileInput = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'docx') {
      setErrorMsg(
        'Reading .docx files directly requires the Mythos desktop window.'
      );
      return;
    }
    const nextJobId = `imp-${Date.now()}`;
    setJobId(nextJobId);
    setBusy(true);
    setErrorMsg(null);
    try {
      const text = await file.text();
      const parsed = await bookStorageBridge.parseManuscriptText({
        kind: ext === 'md' || ext === 'markdown' ? 'md' : 'txt',
        title: file.name.replace(/\.[^.]+$/, ''),
        text,
        jobId: nextJobId,
      });
      applyParsedPreview(parsed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleParsePaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteText.trim()) {
      setErrorMsg('Paste manuscript text before detecting chapters.');
      return;
    }
    const nextJobId = `imp-${Date.now()}`;
    setJobId(nextJobId);
    setBusy(true);
    setErrorMsg(null);
    setProgress({
      jobId: nextJobId,
      stage: 'parsing',
      percent: 15,
      message: 'Detecting chapter boundaries…',
    });
    try {
      const parsed = await bookStorageBridge.parseManuscriptText({
        kind: pasteFormat === 'md' ? 'md' : 'paste',
        title: pasteTitle.trim() || undefined,
        text: pasteText,
        jobId: nextJobId,
      });
      applyParsedPreview(parsed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setProgress(null);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!bookTitle.trim() || chapters.length === 0) return;
    const commitJobId = `commit-${Date.now()}`;
    setJobId(commitJobId);
    setCommitting(true);
    setErrorMsg(null);
    setProgress({
      jobId: commitJobId,
      stage: 'saving',
      percent: 8,
      message: 'Creating book in local library…',
    });
    try {
      await commitImportedBook(
        {
          title: bookTitle.trim(),
          author: authorName.trim() || 'Author',
          genre: genre.trim() || undefined,
          chapters: chapters.map((ch) => ({
            title: ch.title.trim() || `Chapter ${ch.chapterNumber}`,
            chapterNumber: ch.chapterNumber,
            scenes: ch.scenes.map((sc) => ({
              title: sc.title,
              contentHtml: sc.contentHtml,
            })),
          })),
        },
        commitJobId
      );
      setPreview(null);
      setChapters([]);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
      onClick={() => {
        if (!busy && !committing) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Import manuscript"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-text">
              Import manuscript
            </h2>
            <p className="text-xs text-text-muted">
              Supports .docx, .md, .txt, or pasted text. Your source file is never modified.
            </p>
          </div>
          <button
            type="button"
            disabled={busy || committing}
            onClick={onClose}
            aria-label="Close import modal"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui disabled:opacity-40"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {errorMsg && (
            <div className="flex items-start gap-2.5 p-3 rounded-surface border border-danger/40 bg-danger/10 text-xs text-text">
              <AlertTriangle
                className="w-4 h-4 text-danger shrink-0 mt-0.5"
                strokeWidth={1.5}
              />
              <span className="flex-1">{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-text-muted hover:text-text"
              >
                Dismiss
              </button>
            </div>
          )}

          {(busy || committing) && progress ? (
            <div className="py-12 px-6 border border-border rounded-surface bg-surface/40 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-text">{progress.message}</span>
                <span className="text-text-muted tabular-nums">
                  {progress.percent}%
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-surface overflow-hidden border border-border">
                <div
                  className="h-full bg-accent transition-all duration-ui"
                  style={{ width: `${Math.max(4, progress.percent)}%` }}
                />
              </div>
              {typeof progress.processedBlocks === 'number' &&
                typeof progress.totalBlocks === 'number' &&
                progress.totalBlocks > 0 && (
                  <p className="text-[11px] text-text-muted tabular-nums">
                    Processed {progress.processedBlocks.toLocaleString()} of{' '}
                    {progress.totalBlocks.toLocaleString()} blocks
                  </p>
                )}
            </div>
          ) : !preview ? (
            <>
              {/* Source switcher */}
              <div className="flex items-center gap-1 p-1 rounded-surface bg-surface w-fit">
                <button
                  type="button"
                  onClick={() => setSourceTab('file')}
                  className={`px-3 py-1.5 rounded-control text-xs font-medium transition-colors duration-ui ${
                    sourceTab === 'file'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  From file (.docx, .md, .txt)
                </button>
                <button
                  type="button"
                  onClick={() => setSourceTab('paste')}
                  className={`px-3 py-1.5 rounded-control text-xs font-medium transition-colors duration-ui ${
                    sourceTab === 'paste'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  Paste manuscript text
                </button>
              </div>

              {sourceTab === 'file' ? (
                <div className="rounded-surface border border-dashed border-border bg-surface/40 p-8 text-center space-y-4">
                  <div className="mx-auto w-10 h-10 rounded-full bg-surface border border-border flex items-center justify-center text-text-muted">
                    <Upload className="w-4 h-4" strokeWidth={1.5} />
                  </div>
                  <div className="space-y-1 max-w-md mx-auto">
                    <div className="text-sm font-medium text-text">
                      Choose a manuscript file to preview chapters
                    </div>
                    <p className="text-xs text-text-muted">
                      Mythos detects Heading 1/2, &ldquo;Chapter N&rdquo;, page breaks, and &ldquo;***&rdquo; scene breaks while preserving bold, italics, and headings.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handlePickFile()}
                      className="px-4 py-2 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
                    >
                      Choose file…
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setErrorMsg(null);
                        const res = await importBookPackage();
                        if (res.error) setErrorMsg(res.error);
                        else if (!res.canceled) onClose();
                      }}
                      className="px-3 py-2 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
                    >
                      Import .mythos / .json copy…
                    </button>
                    {!window.electronAPI?.library?.pickAndParseManuscript && (
                      <label className="px-3 py-2 rounded-control border border-border bg-bg text-xs text-text cursor-pointer hover:bg-surface">
                        <span>Load .md / .txt</span>
                        <input
                          type="file"
                          accept=".md,.markdown,.txt"
                          onChange={(e) => void handleBrowserFileInput(e)}
                          className="sr-only"
                        />
                      </label>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={handleParsePaste} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-text">
                        Book title (optional)
                      </span>
                      <input
                        type="text"
                        value={pasteTitle}
                        onChange={(e) => setPasteTitle(e.target.value)}
                        placeholder="Untitled Manuscript"
                        className="w-full px-3 py-1.5 rounded-control border border-border bg-surface text-sm text-text outline-none"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-text">
                        Text format
                      </span>
                      <select
                        value={pasteFormat}
                        onChange={(e) =>
                          setPasteFormat(e.target.value as 'txt' | 'md')
                        }
                        className="w-full px-3 py-1.5 rounded-control border border-border bg-surface text-sm text-text outline-none"
                      >
                        <option value="md">Markdown (supports # headings, *italics*, **bold**)</option>
                        <option value="txt">Plain text</option>
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-text">
                      Manuscript text
                    </span>
                    <textarea
                      rows={10}
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      placeholder={'# My Novel\n\n## Chapter 1\n\nPaste your manuscript text here…'}
                      className="w-full px-3 py-2 rounded-control border border-border bg-surface text-xs text-text font-mono outline-none resize-y"
                    />
                  </label>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={!pasteText.trim()}
                      className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
                    >
                      Detect chapters
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : (
            <>
              {/* Metadata row */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text">Title</span>
                  <input
                    type="text"
                    required
                    value={bookTitle}
                    onChange={(e) => setBookTitle(e.target.value)}
                    aria-label="Imported book title"
                    className="w-full px-3 py-1.5 rounded-control border border-border bg-surface text-sm text-text outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text">Author</span>
                  <input
                    type="text"
                    value={authorName}
                    onChange={(e) => setAuthorName(e.target.value)}
                    placeholder="Author"
                    aria-label="Imported book author"
                    className="w-full px-3 py-1.5 rounded-control border border-border bg-surface text-sm text-text outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text">
                    Genre (optional)
                  </span>
                  <input
                    type="text"
                    value={genre}
                    onChange={(e) => setGenre(e.target.value)}
                    placeholder="e.g. Fantasy, Mystery"
                    aria-label="Imported book genre"
                    className="w-full px-3 py-1.5 rounded-control border border-border bg-surface text-sm text-text outline-none"
                  />
                </label>
              </div>

              {/* Summary & quick split controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border text-xs">
                <div className="flex flex-wrap items-center gap-2 text-text-muted tabular-nums">
                  <span className="inline-flex items-center gap-1 text-text font-medium">
                    <FileText className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>{preview.sourceName}</span>
                  </span>
                  <span>·</span>
                  <span>
                    {chapters.length} {chapters.length === 1 ? 'chapter' : 'chapters'}
                  </span>
                  <span>·</span>
                  <span>{totalWords.toLocaleString()} words</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {totalSceneBreaks > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setChapters((prev) => promoteSceneBreaksToChapters(prev))
                      }
                      className="px-2.5 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/40"
                    >
                      Split at {totalSceneBreaks} *** breaks
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setChapters(preview.chapters)}
                    className="px-2.5 py-1 rounded-control text-text-muted hover:text-text hover:bg-surface"
                  >
                    Reset splits
                  </button>
                </div>
              </div>

              {preview.warnings.length > 0 && (
                <div className="text-xs text-warning space-y-0.5">
                  {preview.warnings.map((w, idx) => (
                    <div key={idx}>Note: {w}</div>
                  ))}
                </div>
              )}

              {/* Chapter preview & merge/split list */}
              <div className="space-y-2.5">
                {chapters.map((ch, idx) => {
                  const isExpanded = expandedChapterId === ch.id;
                  return (
                    <div
                      key={ch.id}
                      className="rounded-surface border border-border bg-surface/40 p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedChapterId(isExpanded ? null : ch.id)
                            }
                            aria-label={
                              isExpanded
                                ? `Collapse ${ch.title}`
                                : `Expand ${ch.title}`
                            }
                            className="p-1 rounded-control text-text-muted hover:text-text hover:bg-bg"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                            )}
                          </button>

                          <span className="text-xs text-text-muted tabular-nums shrink-0">
                            #{ch.chapterNumber}
                          </span>

                          <input
                            type="text"
                            value={ch.title}
                            onChange={(e) =>
                              setChapters((prev) =>
                                renameChapterDraft(prev, ch.id, e.target.value)
                              )
                            }
                            aria-label={`Chapter ${ch.chapterNumber} title`}
                            className="flex-1 min-w-0 px-2 py-1 rounded-control border border-border bg-bg text-xs font-medium text-text outline-none"
                          />
                        </div>

                        <div className="flex items-center gap-2 text-xs shrink-0">
                          <span className="px-1.5 py-0.5 rounded-control border border-border bg-bg text-[11px] text-text-muted">
                            {BREAK_REASON_LABELS[ch.breakReason]}
                          </span>
                          <span className="text-text-muted tabular-nums">
                            {ch.wordCount.toLocaleString()}w · {ch.scenes.length}sc
                          </span>

                          {idx > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setChapters((prev) =>
                                  mergeChapterWithPrevious(prev, ch.id)
                                )
                              }
                              title="Merge with previous chapter"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-control border border-border bg-bg text-text hover:bg-surface"
                            >
                              <GitMerge className="w-3 h-3" strokeWidth={1.5} />
                              <span>Merge up</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {!isExpanded && ch.previewExcerpt && (
                        <p className="text-xs text-text-muted pl-7 line-clamp-2">
                          {ch.previewExcerpt}
                        </p>
                      )}

                      {isExpanded && (
                        <div className="pl-7 pt-1 space-y-3">
                          {ch.scenes.map((sc, sIdx) => {
                            const blocks = extractHtmlBlocks(sc.contentHtml);
                            const visibleBlocks = blocks.slice(0, 40);
                            return (
                              <div
                                key={sc.id}
                                className="rounded-control border border-border bg-bg p-2.5 space-y-2 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-medium text-text">
                                    {sc.title} · {sc.wordCount.toLocaleString()} words
                                  </span>
                                  {sIdx > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setChapters((prev) =>
                                          splitChapterAtScene(prev, ch.id, sIdx)
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-control border border-border bg-surface text-text hover:bg-border/40"
                                    >
                                      <Scissors className="w-3 h-3" strokeWidth={1.5} />
                                      <span>Split chapter here</span>
                                    </button>
                                  )}
                                </div>

                                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                                  {visibleBlocks.map((blk, bIdx) => {
                                    const plain = stripHtmlToText(blk);
                                    if (!plain) return null;
                                    return (
                                      <div
                                        key={bIdx}
                                        className="flex items-start justify-between gap-2 group py-0.5"
                                      >
                                        <span className="text-text-muted leading-relaxed line-clamp-2">
                                          {plain}
                                        </span>
                                        {bIdx > 0 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setChapters((prev) =>
                                                splitChapterAtParagraph(
                                                  prev,
                                                  ch.id,
                                                  sc.id,
                                                  bIdx
                                                )
                                              )
                                            }
                                            title="Split into new chapter before this paragraph"
                                            className="shrink-0 opacity-70 group-hover:opacity-100 px-1.5 py-0.5 rounded-control border border-border bg-surface text-[11px] text-text hover:bg-border/40"
                                          >
                                            Split before
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })}
                                  {blocks.length > visibleBlocks.length && (
                                    <div className="text-[11px] text-text-muted italic">
                                      Showing first {visibleBlocks.length} of{' '}
                                      {blocks.length} paragraphs in preview.
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-border flex items-center justify-between gap-3 shrink-0 bg-surface/30">
          <div>
            {preview && !busy && !committing && (
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  setChapters([]);
                  setProgress(null);
                }}
                className="px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface"
              >
                Choose another source
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || committing}
              onClick={onClose}
              className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text disabled:opacity-40"
            >
              Cancel
            </button>
            {preview && (
              <button
                type="button"
                disabled={
                  busy || committing || !bookTitle.trim() || chapters.length === 0
                }
                onClick={() => void handleConfirmImport()}
                className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
              >
                {committing
                  ? 'Importing…'
                  : `Import book (${chapters.length} ${
                      chapters.length === 1 ? 'chapter' : 'chapters'
                    })`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
