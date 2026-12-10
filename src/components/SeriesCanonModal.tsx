import React, { useEffect, useState } from 'react';
import { BookOpen, Layers, Loader2, X } from 'lucide-react';
import { seriesBridge } from '@/services/seriesBridge';
import type { SeriesSharedCanon } from '@/types/studio';

interface SeriesCanonModalProps {
  open: boolean;
  seriesId: string | null;
  onClose: () => void;
}

export const SeriesCanonModal: React.FC<SeriesCanonModalProps> = ({
  open,
  seriesId,
  onClose,
}) => {
  const [canon, setCanon] = useState<SeriesSharedCanon | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !seriesId) return;
    setLoading(true);
    seriesBridge
      .getSharedCanon(seriesId)
      .then(setCanon)
      .catch(() => setCanon(null))
      .finally(() => setLoading(false));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, seriesId, onClose]);

  if (!open || !seriesId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Shared series canon"
    >
      <div className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-surface border border-border bg-bg shadow-float overflow-hidden">
        <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-text flex items-center gap-2">
              <Layers className="w-4 h-4 text-accent" />
              <span>{canon?.series.name || 'Series canon'}</span>
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Shared characters &amp; places ordered across books by story time
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close series canon"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-text-muted">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading shared series canon…</span>
            </div>
          ) : !canon || canon.entities.length === 0 ? (
            <div className="py-10 text-center rounded-surface border border-border bg-surface/50 text-xs text-text-muted">
              No extracted entities across this series yet. Scan the books in
              this series to build shared canon.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {canon.books.map((b) => (
                  <span
                    key={b.bookId}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control border border-border bg-surface text-xs text-text"
                  >
                    <BookOpen className="w-3 h-3 text-accent" />
                    Book {b.order}: {b.title}
                  </span>
                ))}
              </div>

              <div className="space-y-3">
                {canon.entities.map((ent) => (
                  <div
                    key={`${ent.category}-${ent.name}`}
                    className="rounded-surface border border-border bg-bg p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-text">
                          {ent.name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-surface text-[10px] uppercase tracking-wider text-text-muted">
                          {ent.category}
                        </span>
                        {ent.aliases.length > 0 && (
                          <span className="text-[11px] text-text-muted">
                            aka {ent.aliases.join(', ')}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-text-muted">
                        Appears in:{' '}
                        {ent.booksPresent
                          .map((bp) => `Book ${bp.bookOrder}`)
                          .join(', ')}
                      </span>
                    </div>

                    {ent.facts.length > 0 && (
                      <div className="divide-y divide-border rounded-control border border-border overflow-hidden text-xs">
                        {ent.facts.map((f, idx) => (
                          <div
                            key={`${f.bookId}-${f.attribute}-${idx}`}
                            className="px-3 py-1.5 bg-surface/30 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-medium text-text">
                                {f.attribute}:
                              </span>{' '}
                              <span className="text-text">{f.value}</span>
                              <span className="text-text-muted ml-2">
                                (“{f.evidence}”)
                              </span>
                            </div>
                            <span className="text-[11px] text-text-muted shrink-0">
                              Book {f.bookOrder} · Ch. {f.chapterNumber}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
