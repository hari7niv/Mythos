import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Layers,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { BookSafetyModal } from '@/components/BookSafetyModal';
import { ImportManuscriptModal } from '@/components/ImportManuscriptModal';
import { SeriesCanonModal } from '@/components/SeriesCanonModal';
import { useStudioStore } from '@/store/useStudioStore';
import type { BookMeta, CoverVariant } from '@/types/studio';

const COVER_CLASSES: Record<CoverVariant, string> = {
  slate: 'bg-accent/10 border-accent/25 text-text',
  stone: 'bg-surface border-border text-text',
  sage: 'bg-success/10 border-success/25 text-text',
  ink: 'bg-text/10 border-text/20 text-text',
  umber: 'bg-warning/10 border-warning/25 text-text',
};

function formatDateLabel(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return 'Recently';
  }
}

export const LibraryView: React.FC = () => {
  const {
    books,
    series,
    lastOpenedBookId,
    libraryLoading,
    libraryError,
    deletedBookUndo,
    initLibrary,
    openBook,
    createBook,
    renameBook,
    duplicateBook,
    deleteBook,
    undoDeleteBook,
    exportBook,
    openSampleBook,
    createSeries,
    assignBookToSeries,
    deleteSeries,
    reorderSeriesBook,
  } = useStudioStore();

  const [viewMode, setViewMode] = useState<'grid' | 'list' | 'series'>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'updated' | 'title'>('updated');

  // Series dialogs
  const [newSeriesOpen, setNewSeriesOpen] = useState(false);
  const [newSeriesName, setNewSeriesName] = useState('');
  const [newSeriesDesc, setNewSeriesDesc] = useState('');
  const [assignSeriesTarget, setAssignSeriesTarget] = useState<BookMeta | null>(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>('');
  const [seriesCanonId, setSeriesCanonId] = useState<string | null>(null);

  // New book dialog
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newAuthor, setNewAuthor] = useState('');
  const [newGenre, setNewGenre] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Rename dialog
  const [renameTarget, setRenameTarget] = useState<BookMeta | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Delete confirmation dialog
  const [deleteTarget, setDeleteTarget] = useState<BookMeta | null>(null);
  const [safetyTarget, setSafetyTarget] = useState<BookMeta | null>(null);

  // Card dropdown / context menu
  const [menuBookId, setMenuBookId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (newDialogOpen) {
      setNewTitle('');
      setNewAuthor('');
      setNewGenre('');
      setTimeout(() => titleInputRef.current?.focus(), 20);
    }
  }, [newDialogOpen]);

  useEffect(() => {
    if (renameTarget) {
      setRenameValue(renameTarget.title);
      setTimeout(() => renameInputRef.current?.select(), 20);
    }
  }, [renameTarget]);

  useEffect(() => {
    if (!menuBookId) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuBookId(null);
      }
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuBookId(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [menuBookId]);

  const lastOpenedBook = useMemo(
    () => books.find((b) => b.id === lastOpenedBookId) || null,
    [books, lastOpenedBookId]
  );

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            b.author.toLowerCase().includes(q) ||
            (b.genre && b.genre.toLowerCase().includes(q))
        )
      : [...books];

    if (sortBy === 'title') {
      list.sort((a, b) => a.title.localeCompare(b.title));
    } else {
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return list;
  }, [books, searchQuery, sortBy]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    await createBook({
      title: newTitle.trim(),
      author: newAuthor.trim() || 'Author',
      genre: newGenre.trim() || undefined,
    });
    setNewDialogOpen(false);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    await renameBook(renameTarget.id, renameValue.trim());
    setRenameTarget(null);
  };

  const handleCreateSeriesSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSeriesName.trim()) return;
    await createSeries({
      name: newSeriesName.trim(),
      description: newSeriesDesc.trim() || undefined,
    });
    setNewSeriesName('');
    setNewSeriesDesc('');
    setNewSeriesOpen(false);
    setViewMode('series');
  };

  if (libraryLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-bg">
        <p className="text-sm text-text-muted">Loading your library…</p>
      </div>
    );
  }

  if (libraryError) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-bg text-center gap-3">
        <p className="text-sm text-danger">{libraryError}</p>
        <button
          type="button"
          onClick={() => initLibrary()}
          className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 h-full overflow-y-auto bg-bg px-8 py-10 relative">
      <div className="max-w-[1040px] mx-auto space-y-8">
        {/* Library Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-serif text-xl font-semibold text-text">Library</h1>
            <p className="text-sm text-text-muted">
              {books.length} {books.length === 1 ? 'book' : 'books'} stored locally
            </p>
          </div>

          <div className="flex items-center gap-2">
            {lastOpenedBook && (
              <button
                type="button"
                onClick={() => openBook(lastOpenedBook.id)}
                className="px-3 py-2 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
              >
                Continue “{lastOpenedBook.title}”
              </button>
            )}
            <button
              type="button"
              onClick={() => setNewSeriesOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
            >
              <Layers className="w-4 h-4" strokeWidth={1.5} />
              <span>New series</span>
            </button>
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
            >
              <Upload className="w-4 h-4" strokeWidth={1.5} />
              <span>Import</span>
            </button>
            <button
              type="button"
              onClick={() => setNewDialogOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
            >
              <Plus className="w-4 h-4" strokeWidth={1.5} />
              <span>New book</span>
            </button>
          </div>
        </div>

        {/* Controls Bar (Search, Sort, Grid/List) */}
        {books.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-control border border-border bg-surface w-72 max-w-full">
              <Search className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search books…"
                className="w-full bg-transparent text-xs text-text placeholder:text-text-muted outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSortBy((s) => (s === 'updated' ? 'title' : 'updated'))
                }
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-control border border-border bg-bg text-xs text-text hover:bg-surface transition-colors duration-ui"
              >
                <ArrowUpDown className="w-4 h-4 text-text-muted" strokeWidth={1.5} />
                <span>{sortBy === 'updated' ? 'Last edited' : 'Title'}</span>
              </button>

              <div className="flex items-center p-0.5 rounded-surface bg-surface">
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label="Grid view"
                  className={`p-1.5 rounded-control transition-colors duration-ui ${
                    viewMode === 'grid'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  <LayoutGrid className="w-4 h-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  className={`p-1.5 rounded-control transition-colors duration-ui ${
                    viewMode === 'list'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  <List className="w-4 h-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('series')}
                  aria-label="Series view"
                  className={`p-1.5 rounded-control transition-colors duration-ui ${
                    viewMode === 'series'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  <Layers className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Empty State */}
        {books.length === 0 ? (
          <div className="py-20 text-center space-y-4">
            <p className="text-sm text-text-muted">
              Your local library has no books yet.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setImportModalOpen(true)}
                className="px-4 py-2 rounded-control bg-accent text-bg text-sm font-medium hover:opacity-90 transition-opacity duration-ui"
              >
                Import manuscript
              </button>
              <button
                type="button"
                onClick={() => setNewDialogOpen(true)}
                className="px-4 py-2 rounded-control border border-border bg-bg text-sm font-medium text-text hover:bg-surface transition-colors duration-ui"
              >
                Create your first book
              </button>
              <button
                type="button"
                onClick={() => openSampleBook()}
                className="px-4 py-2 rounded-control border border-border bg-bg text-sm font-medium text-text hover:bg-surface transition-colors duration-ui"
              >
                Open sample book
              </button>
            </div>
          </div>
        ) : filteredBooks.length === 0 ? (
          <div className="py-16 text-center space-y-3">
            <p className="text-sm text-text-muted">No books match your search.</p>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="px-3 py-1.5 rounded-control bg-surface text-xs font-medium text-text hover:bg-border/60 transition-colors duration-ui"
            >
              Clear search
            </button>
          </div>
        ) : viewMode === 'series' ? (
          <div className="space-y-5">
            {series.length === 0 ? (
              <div className="py-14 text-center rounded-surface border border-border bg-surface/40 space-y-3">
                <Layers className="w-6 h-6 mx-auto text-text-muted" />
                <p className="text-sm text-text-muted">
                  No series created yet. Group books into a series to share character
                  canon and check continuity across books.
                </p>
                <button
                  type="button"
                  onClick={() => setNewSeriesOpen(true)}
                  className="px-3.5 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
                >
                  Create a series
                </button>
              </div>
            ) : (
              series.map((s) => {
                const orderedBooks = s.bookIds
                  .map((bid) => books.find((b) => b.id === bid))
                  .filter(Boolean) as BookMeta[];
                return (
                  <section
                    key={s.id}
                    className="rounded-surface border border-border bg-bg p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-text flex items-center gap-2">
                          <Layers className="w-4 h-4 text-accent" />
                          <span>{s.name}</span>
                        </h2>
                        {s.description && (
                          <p className="text-xs text-text-muted mt-0.5">
                            {s.description}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSeriesCanonId(s.id)}
                          className="px-2.5 py-1 rounded-control border border-border bg-surface text-xs font-medium text-text hover:bg-bg"
                        >
                          Shared canon
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteSeries(s.id)}
                          aria-label={`Delete series ${s.name}`}
                          className="p-1.5 rounded-control text-text-muted hover:text-danger hover:bg-surface"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {orderedBooks.length === 0 ? (
                      <p className="text-xs text-text-muted py-2">
                        No books assigned yet. Open a book’s menu (···) and choose
                        “Assign to series…”.
                      </p>
                    ) : (
                      <div className="divide-y divide-border rounded-control border border-border overflow-hidden">
                        {orderedBooks.map((b, idx) => (
                          <div
                            key={b.id}
                            className="px-3 py-2 bg-surface/30 flex items-center justify-between gap-3 text-xs"
                          >
                            <button
                              type="button"
                              onClick={() => openBook(b.id)}
                              className="min-w-0 flex-1 text-left flex items-center gap-3 hover:text-accent"
                            >
                              <span className="px-2 py-0.5 rounded bg-bg border border-border font-medium tabular-nums shrink-0">
                                Book {idx + 1}
                              </span>
                              <span className="font-medium text-text truncate">
                                {b.title}
                              </span>
                              <span className="text-text-muted tabular-nums shrink-0">
                                {b.wordCount.toLocaleString()} words
                              </span>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => void reorderSeriesBook(s.id, b.id, 'up')}
                                aria-label={`Move ${b.title} earlier`}
                                className="p-1 rounded hover:bg-bg text-text-muted hover:text-text disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === orderedBooks.length - 1}
                                onClick={() =>
                                  void reorderSeriesBook(s.id, b.id, 'down')
                                }
                                aria-label={`Move ${b.title} later`}
                                className="p-1 rounded hover:bg-bg text-text-muted hover:text-text disabled:opacity-30"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void assignBookToSeries(b.id, null)}
                                className="px-2 py-0.5 rounded text-text-muted hover:text-danger hover:bg-bg"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })
            )}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredBooks.map((book) => (
              <div
                key={book.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenuBookId(book.id);
                }}
                className="group relative rounded-surface border border-border bg-bg p-4 flex flex-col gap-4 hover:border-text-muted/50 transition-colors duration-ui"
              >
                {/* Generated Typographic Cover */}
                <button
                  type="button"
                  onClick={() => openBook(book.id)}
                  className={`w-full aspect-[4/3] rounded-control border p-5 flex flex-col justify-between text-left transition-opacity duration-ui hover:opacity-90 ${
                    COVER_CLASSES[book.coverVariant || 'slate']
                  }`}
                >
                  <span className="text-xs text-text-muted">
                    {book.genre || 'Manuscript'}
                  </span>
                  <div className="space-y-1">
                    <div className="font-serif text-lg font-semibold leading-snug line-clamp-2">
                      {book.title}
                    </div>
                    <div className="text-xs text-text-muted truncate">
                      {book.author}
                    </div>
                  </div>
                </button>

                {/* Metadata + Menu */}
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => openBook(book.id)}
                    className="min-w-0 text-left flex-1"
                  >
                    <div className="text-sm font-semibold text-text truncate">
                      {book.title}
                    </div>
                    <div className="text-xs text-text-muted truncate mt-0.5 tabular-nums">
                      {book.wordCount.toLocaleString()} words · {formatDateLabel(book.updatedAt)}
                    </div>
                    {book.seriesName && (
                      <div className="text-[11px] text-accent truncate mt-0.5">
                        {book.seriesName} · Book {book.seriesOrder ?? 1}
                      </div>
                    )}
                  </button>

                  <div className="relative" ref={menuBookId === book.id ? menuRef : undefined}>
                    <button
                      type="button"
                      onClick={() =>
                        setMenuBookId((cur) => (cur === book.id ? null : book.id))
                      }
                      aria-label={`Actions for ${book.title}`}
                      className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
                    >
                      <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} />
                    </button>

                    {menuBookId === book.id && (
                      <CardMenu
                        book={book}
                        onOpen={() => {
                          setMenuBookId(null);
                          openBook(book.id);
                        }}
                        onRename={() => {
                          setMenuBookId(null);
                          setRenameTarget(book);
                        }}
                        onDuplicate={() => {
                          setMenuBookId(null);
                          duplicateBook(book.id);
                        }}
                        onExportDocx={() => {
                          setMenuBookId(null);
                          exportBook(book.id, 'docx');
                        }}
                        onExportMarkdown={() => {
                          setMenuBookId(null);
                          exportBook(book.id, 'markdown');
                        }}
                        onExportJson={() => {
                          setMenuBookId(null);
                          exportBook(book.id, 'json');
                        }}
                        onExportMythos={() => {
                          setMenuBookId(null);
                          exportBook(book.id, 'mythos');
                        }}
                        onBackups={() => {
                          setMenuBookId(null);
                          setSafetyTarget(book);
                        }}
                        onAssignSeries={() => {
                          setMenuBookId(null);
                          setSelectedSeriesId(book.seriesId || series[0]?.id || '');
                          setAssignSeriesTarget(book);
                        }}
                        onDelete={() => {
                          setMenuBookId(null);
                          setDeleteTarget(book);
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {filteredBooks.map((book) => (
              <div
                key={book.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenuBookId(book.id);
                }}
                className="py-3 px-2 flex items-center justify-between gap-4 hover:bg-surface/60 rounded-control transition-colors duration-ui relative"
              >
                <button
                  type="button"
                  onClick={() => openBook(book.id)}
                  className="min-w-0 flex-1 text-left flex items-center gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-text truncate">
                      {book.title}
                    </div>
                    <div className="text-xs text-text-muted truncate">
                      {book.author}
                      {book.genre ? ` · ${book.genre}` : ''}
                    </div>
                  </div>
                  <div className="text-xs text-text-muted tabular-nums shrink-0">
                    {book.wordCount.toLocaleString()} words · {formatDateLabel(book.updatedAt)}
                  </div>
                </button>

                <div className="relative" ref={menuBookId === book.id ? menuRef : undefined}>
                  <button
                    type="button"
                    onClick={() =>
                      setMenuBookId((cur) => (cur === book.id ? null : book.id))
                    }
                    aria-label={`Actions for ${book.title}`}
                    className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
                  >
                    <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} />
                  </button>

                  {menuBookId === book.id && (
                    <CardMenu
                      book={book}
                      onOpen={() => {
                        setMenuBookId(null);
                        openBook(book.id);
                      }}
                      onRename={() => {
                        setMenuBookId(null);
                        setRenameTarget(book);
                      }}
                      onDuplicate={() => {
                        setMenuBookId(null);
                        duplicateBook(book.id);
                      }}
                      onExportDocx={() => {
                        setMenuBookId(null);
                        exportBook(book.id, 'docx');
                      }}
                      onExportMarkdown={() => {
                        setMenuBookId(null);
                        exportBook(book.id, 'markdown');
                      }}
                      onExportJson={() => {
                        setMenuBookId(null);
                        exportBook(book.id, 'json');
                      }}
                      onExportMythos={() => {
                        setMenuBookId(null);
                        exportBook(book.id, 'mythos');
                      }}
                      onBackups={() => {
                        setMenuBookId(null);
                        setSafetyTarget(book);
                      }}
                      onAssignSeries={() => {
                        setMenuBookId(null);
                        setSelectedSeriesId(book.seriesId || series[0]?.id || '');
                        setAssignSeriesTarget(book);
                      }}
                      onDelete={() => {
                        setMenuBookId(null);
                        setDeleteTarget(book);
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ImportManuscriptModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
      />
      <BookSafetyModal
        open={Boolean(safetyTarget)}
        bookId={safetyTarget?.id || null}
        bookTitle={safetyTarget?.title}
        onClose={() => setSafetyTarget(null)}
      />
      <SeriesCanonModal
        open={Boolean(seriesCanonId)}
        seriesId={seriesCanonId}
        onClose={() => setSeriesCanonId(null)}
      />

      {/* New Series Dialog */}
      {newSeriesOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setNewSeriesOpen(false)}
        >
          <form
            onSubmit={handleCreateSeriesSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-surface border border-border bg-bg shadow-float p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">New series</h2>
              <button
                type="button"
                onClick={() => setNewSeriesOpen(false)}
                className="p-1 rounded-control text-text-muted hover:text-text"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-text mb-1">
                  Series name
                </label>
                <input
                  type="text"
                  required
                  value={newSeriesName}
                  onChange={(e) => setNewSeriesName(e.target.value)}
                  placeholder="The Ironbound Chronicles"
                  className="w-full px-3 py-2 rounded-control border border-border bg-bg text-sm text-text outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text mb-1">
                  Notes (optional)
                </label>
                <input
                  type="text"
                  value={newSeriesDesc}
                  onChange={(e) => setNewSeriesDesc(e.target.value)}
                  placeholder="Shared character & world canon"
                  className="w-full px-3 py-2 rounded-control border border-border bg-bg text-sm text-text outline-none focus:border-accent"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewSeriesOpen(false)}
                className="px-3 py-1.5 rounded-control text-xs text-text-muted hover:text-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
              >
                Create series
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Assign Book to Series Dialog */}
      {assignSeriesTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setAssignSeriesTarget(null)}
        >
          <div
            role="dialog"
            aria-label="Assign book to series"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-surface border border-border bg-bg shadow-float p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-text">
              Series membership
            </h2>
            <p className="text-xs text-text-muted">
              Choose which series “{assignSeriesTarget.title}” belongs to so it
              shares character &amp; place canon across books.
            </p>
            {series.length === 0 ? (
              <p className="text-xs text-text-muted">
                No series created yet. Create a series first to assign books.
              </p>
            ) : (
              <select
                aria-label="Select series"
                value={selectedSeriesId}
                onChange={(e) => setSelectedSeriesId(e.target.value)}
                className="w-full px-3 py-2 rounded-control border border-border bg-bg text-xs text-text"
              >
                <option value="">None (standalone book)</option>
                {series.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.bookIds.length} books)
                  </option>
                ))}
              </select>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAssignSeriesTarget(null)}
                className="px-3 py-1.5 rounded-control text-xs text-text-muted hover:text-text"
              >
                Cancel
              </button>
              {series.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const bid = assignSeriesTarget.id;
                    const sid = selectedSeriesId || null;
                    setAssignSeriesTarget(null);
                    await assignBookToSeries(bid, sid);
                  }}
                  className="px-3.5 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
                >
                  Save
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* New Book Dialog */}
      {newDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setNewDialogOpen(false)}
        >
          <form
            role="dialog"
            aria-label="New book"
            onSubmit={handleCreateSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-surface border border-border bg-bg shadow-float p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">New book</h2>
              <button
                type="button"
                onClick={() => setNewDialogOpen(false)}
                className="p-1 rounded-control text-text-muted hover:text-text hover:bg-surface"
                aria-label="Close"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-text">Title</span>
                <input
                  ref={titleInputRef}
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Enter book title"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-text">Author</span>
                <input
                  type="text"
                  value={newAuthor}
                  onChange={(e) => setNewAuthor(e.target.value)}
                  placeholder="Author name"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-text">Genre (optional)</span>
                <input
                  type="text"
                  value={newGenre}
                  onChange={(e) => setNewGenre(e.target.value)}
                  placeholder="e.g. Mystery, Literary Fiction"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewDialogOpen(false)}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
              >
                Create book
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Book Dialog */}
      {renameTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setRenameTarget(null)}
        >
          <form
            role="dialog"
            aria-label="Rename book"
            onSubmit={handleRenameSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-surface border border-border bg-bg shadow-float p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-text">Rename book</h2>
            <input
              ref={renameInputRef}
              type="text"
              required
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Book Dialog */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setDeleteTarget(null)}
        >
          <div
            role="dialog"
            aria-label="Delete book"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-surface border border-border bg-bg shadow-float p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-text">Delete book?</h2>
            <p className="text-sm text-text-muted">
              “{deleteTarget.title}” will be removed from your library. You can undo this for 10 seconds.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = deleteTarget.id;
                  setDeleteTarget(null);
                  await deleteBook(id);
                }}
                className="px-3.5 py-1.5 rounded-control bg-danger text-bg text-xs font-medium hover:opacity-90"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 10-Second Undo Toast */}
      {deletedBookUndo && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-3 px-4 py-2.5 rounded-surface border border-border bg-bg shadow-float text-sm">
          <span className="text-text">
            Deleted “{deletedBookUndo.book.bookTitle}”.
          </span>
          <button
            type="button"
            onClick={() => undoDeleteBook()}
            className="text-xs font-semibold text-accent hover:underline"
          >
            Undo
          </button>
        </div>
      )}
    </div>
  );
};

const CardMenu: React.FC<{
  book: BookMeta;
  onOpen: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onExportDocx: () => void;
  onExportMarkdown: () => void;
  onExportJson: () => void;
  onExportMythos: () => void;
  onBackups: () => void;
  onAssignSeries: () => void;
  onDelete: () => void;
}> = ({
  onOpen,
  onRename,
  onDuplicate,
  onExportDocx,
  onExportMarkdown,
  onExportJson,
  onExportMythos,
  onBackups,
  onAssignSeries,
  onDelete,
}) => (
  <div
    role="menu"
    className="absolute right-0 mt-1 w-48 rounded-surface border border-border bg-bg shadow-float p-1 z-40 text-xs"
  >
    <button
      type="button"
      onClick={onOpen}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Open
    </button>
    <button
      type="button"
      onClick={onRename}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Rename
    </button>
    <button
      type="button"
      onClick={onDuplicate}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Duplicate
    </button>
    <button
      type="button"
      onClick={onBackups}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Backups &amp; restore…
    </button>
    <button
      type="button"
      onClick={onAssignSeries}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Assign to series…
    </button>
    <div className="my-1 border-t border-border" />
    <button
      type="button"
      onClick={onExportDocx}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Export Word (.docx)
    </button>
    <button
      type="button"
      onClick={onExportMarkdown}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Export Markdown
    </button>
    <button
      type="button"
      onClick={onExportJson}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Export JSON
    </button>
    <button
      type="button"
      onClick={onExportMythos}
      className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
    >
      Export .mythos copy
    </button>
    <div className="my-1 border-t border-border" />
    <button
      type="button"
      onClick={onDelete}
      className="w-full text-left px-3 py-1.5 rounded-control text-danger hover:bg-surface"
    >
      Delete
    </button>
  </div>
);
