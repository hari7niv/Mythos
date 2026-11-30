import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GripVertical, Pencil, Plus, Search, X } from 'lucide-react';
import { defaultStoryTime } from '@/services/storyTimeBridge';
import { timelineGraphBridge } from '@/services/timelineGraphBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type { SceneItem, TimelineEventRecord, WorldEventBeat } from '@/types/studio';

interface TimelineRow {
  id: string;
  kind: 'scene' | 'event';
  chapterNumber: number;
  label: string;
  meta: string;
  sceneId?: string;
  paragraphIndex?: number | null;
  hasConflict?: boolean;
  matches: boolean;
  origin?: 'extracted' | 'user';
  rawTitle?: string;
  rawSummary?: string;
}

interface ChapterGroup {
  chapterNumber: number;
  heading: string;
  rows: TimelineRow[];
}

export const TimelineView: React.FC = () => {
  const {
    currentBookId,
    scenes,
    entities,
    worldEvents,
    conflicts,
    totalChapters,
    timelineFilters,
    projectDeltaNonce,
    setTimelineFilters,
    clearTimelineFilters,
    addTimelineEvent,
    updateTimelineEvent,
    reorderTimelineEvents,
    selectScene,
    jumpToCitation,
    setActiveTab,
  } = useStudioStore();

  const [charSearch, setCharSearch] = useState('');
  const [addEventOpen, setAddEventOpen] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [evChapter, setEvChapter] = useState(1);
  const [evTitle, setEvTitle] = useState('');
  const [evSummary, setEvSummary] = useState('');
  const [evSceneId, setEvSceneId] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  const [dbEventsAll, setDbEventsAll] = useState<TimelineEventRecord[] | null>(null);
  const [dbMatchedEventIds, setDbMatchedEventIds] = useState<Set<string> | null>(null);

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const orderMode = timelineFilters.orderMode || 'story';

  useEffect(() => {
    if (!currentBookId || !window.electronAPI?.timeline?.queryEvents) {
      setDbEventsAll(null);
      setDbMatchedEventIds(null);
      return;
    }

    let cancelled = false;
    Promise.all([
      timelineGraphBridge.queryTimelineEvents(currentBookId, { orderMode }),
      timelineGraphBridge.queryTimelineEvents(currentBookId, timelineFilters),
    ])
      .then(([allList, matchedList]) => {
        if (cancelled) return;
        setDbEventsAll(allList);
        setDbMatchedEventIds(
          matchedList ? new Set(matchedList.map((e) => e.id)) : null
        );
      })
      .catch(() => {
        if (!cancelled) {
          setDbEventsAll(null);
          setDbMatchedEventIds(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentBookId, timelineFilters, orderMode, projectDeltaNonce, worldEvents]);

  const characters = useMemo(
    () => Object.values(entities).filter((e) => e.category === 'character'),
    [entities]
  );

  const locations = useMemo(
    () => Object.values(entities).filter((e) => e.category === 'location'),
    [entities]
  );

  const filteredChips = useMemo(() => {
    const q = charSearch.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter((c) => c.name.toLowerCase().includes(q));
  }, [characters, charSearch]);

  const hasActiveFilters =
    timelineFilters.characterIds.length > 0 ||
    timelineFilters.chapterFrom > 1 ||
    timelineFilters.chapterTo < totalChapters ||
    Boolean(timelineFilters.locationId) ||
    timelineFilters.povOnly;

  const sceneMatchesFilters = (scene: SceneItem): boolean => {
    if (
      scene.chapterNumber > 0 &&
      (scene.chapterNumber < timelineFilters.chapterFrom ||
        scene.chapterNumber > timelineFilters.chapterTo)
    ) {
      return false;
    }

    if (
      timelineFilters.locationId &&
      scene.locationId !== timelineFilters.locationId
    ) {
      return false;
    }

    if (timelineFilters.characterIds.length > 0) {
      if (timelineFilters.povOnly) {
        if (!timelineFilters.characterIds.includes(scene.povCharacterId)) {
          return false;
        }
      } else if (timelineFilters.matchMode === 'all') {
        const allPresent = timelineFilters.characterIds.every(
          (id) => scene.castIds.includes(id) || scene.povCharacterId === id
        );
        if (!allPresent) return false;
      } else {
        const anyPresent = timelineFilters.characterIds.some(
          (id) => scene.castIds.includes(id) || scene.povCharacterId === id
        );
        if (!anyPresent) return false;
      }
    }

    return true;
  };

  const eventMatchesFilters = (ev: WorldEventBeat): boolean => {
    if (
      ev.chapterNumber < timelineFilters.chapterFrom ||
      ev.chapterNumber > timelineFilters.chapterTo
    ) {
      return false;
    }
    if (timelineFilters.locationId) return false;
    if (timelineFilters.characterIds.length > 0) {
      const linkedScene = ev.sceneId ? scenes[ev.sceneId] : undefined;
      if (linkedScene) return sceneMatchesFilters(linkedScene);
      const text = `${ev.title} ${ev.summary}`.toLowerCase();
      if (timelineFilters.matchMode === 'all') {
        return timelineFilters.characterIds.every((id) =>
          text.includes((entities[id]?.name.split(' ')[0] || id).toLowerCase())
        );
      }
      return timelineFilters.characterIds.some((id) =>
        text.includes((entities[id]?.name.split(' ')[0] || id).toLowerCase())
      );
    }
    return true;
  };

  const { groups, totalCount, matchingCount } = useMemo(() => {
    const getSceneTime = (s: SceneItem) =>
      s.storyTime ?? defaultStoryTime(s.chapterNumber, s.sequenceIndex);

    const orderedScenes = Object.values(scenes).sort((a, b) =>
      orderMode === 'reading'
        ? a.chapterNumber - b.chapterNumber || a.sequenceIndex - b.sequenceIndex
        : getSceneTime(a) - getSceneTime(b) || a.sequenceIndex - b.sequenceIndex
    );

    const timelineItems: Array<{
      sortTime: number;
      chapterNumber: number;
      groupKey: string;
      heading: string;
      row: TimelineRow;
    }> = [];

    let total = 0;
    let matching = 0;

    orderedScenes.forEach((scene, scIdx) => {
      total += 1;
      const matches = sceneMatchesFilters(scene);
      if (matches) matching += 1;
      if (!matches && timelineFilters.hideNonMatching) return;

      const ch = scene.chapterNumber;
      const modeTag =
        scene.timeMode === 'flashback'
          ? ' (Flashback)'
          : scene.timeMode === 'flashforward'
            ? ' (Flash-forward)'
            : scene.timeMode === 'dream'
              ? ' (Dream)'
              : '';
      const baseHeading =
        ch === 0
          ? 'Front Matter'
          : ch > totalChapters
            ? 'Back Matter'
            : `Chapter ${ch}`;
      const pov = entities[scene.povCharacterId]?.name.split(' ')[0];
      const hasConflict = conflicts.some(
        (c) =>
          c.sceneId === scene.id &&
          c.status === 'contradiction' &&
          !c.isMaybe
      );

      timelineItems.push({
        sortTime:
          orderMode === 'reading'
            ? ch * 10000 + scIdx * 100
            : getSceneTime(scene),
        chapterNumber: ch,
        groupKey: `${ch}-${scene.timeMode || 'present'}`,
        heading: `${baseHeading}${modeTag}`,
        row: {
          id: scene.id,
          kind: 'scene',
          chapterNumber: ch,
          label: `${scene.title} — ${scene.beatSummary}`,
          meta: pov || scene.dateline,
          sceneId: scene.id,
          paragraphIndex: 1,
          hasConflict,
          matches,
        },
      });
    });

    if (dbEventsAll !== null) {
      dbEventsAll.forEach((ev, idx) => {
        total += 1;
        const matches = dbMatchedEventIds
          ? dbMatchedEventIds.has(ev.id)
          : true;
        if (matches) matching += 1;
        if (!matches && timelineFilters.hideNonMatching) return;

        const ch = ev.chapterNumber;
        const linkedScene = ev.sceneId ? scenes[ev.sceneId] : undefined;
        const scIdx = linkedScene
          ? orderedScenes.findIndex((s) => s.id === linkedScene.id)
          : -1;
        const sortTime =
          orderMode === 'reading'
            ? ch * 10000 + (scIdx >= 0 ? scIdx * 100 + 1 : 5000) + idx * 0.01
            : ev.storyTime + 0.01;

        timelineItems.push({
          sortTime,
          chapterNumber: ch,
          groupKey: `${ch}-${ev.timeMode || 'present'}`,
          heading:
            ch === 0
              ? 'Front Matter'
              : ch > totalChapters
                ? 'Back Matter'
                : `Chapter ${ch}`,
          row: {
            id: ev.id,
            kind: 'event',
            chapterNumber: ch,
            label: `${ev.title}${ev.summary ? ` — ${ev.summary}` : ''}`,
            meta: ev.origin === 'user' ? `${ev.track} · manual` : ev.track,
            sceneId: ev.sceneId ?? undefined,
            paragraphIndex: ev.paragraphIndex,
            hasConflict: ev.hasConflict,
            matches,
            origin: ev.origin,
            rawTitle: ev.title,
            rawSummary: ev.summary,
          },
        });
      });
    } else {
      const orderedEvents = [...worldEvents].sort(
        (a, b) =>
          defaultStoryTime(a.chapterNumber, a.orderIndex ?? 0) -
          defaultStoryTime(b.chapterNumber, b.orderIndex ?? 0)
      );

      orderedEvents.forEach((ev, idx) => {
        total += 1;
        const matches = eventMatchesFilters(ev);
        if (matches) matching += 1;
        if (!matches && timelineFilters.hideNonMatching) return;

        const ch = ev.chapterNumber;
        const linkedScene = ev.sceneId ? scenes[ev.sceneId] : undefined;
        const sortTime =
          orderMode === 'reading'
            ? ch * 10000 + 5000 + idx * 0.01
            : linkedScene
              ? getSceneTime(linkedScene) + 0.01
              : defaultStoryTime(ch, 500 + idx);

        timelineItems.push({
          sortTime,
          chapterNumber: ch,
          groupKey: `${ch}-present`,
          heading:
            ch === 0
              ? 'Front Matter'
              : ch > totalChapters
                ? 'Back Matter'
                : `Chapter ${ch}`,
          row: {
            id: ev.id,
            kind: 'event',
            chapterNumber: ch,
            label: `${ev.title} — ${ev.summary}`,
            meta: ev.track,
            sceneId: ev.sceneId,
            paragraphIndex: 1,
            matches,
            rawTitle: ev.title,
            rawSummary: ev.summary,
          },
        });
      });
    }

    timelineItems.sort((a, b) => a.sortTime - b.sortTime);

    const builtGroups: ChapterGroup[] = [];
    for (const item of timelineItems) {
      const last = builtGroups[builtGroups.length - 1];
      if (last && last.heading === item.heading) {
        last.rows.push(item.row);
      } else {
        builtGroups.push({
          chapterNumber: item.chapterNumber,
          heading: item.heading,
          rows: [item.row],
        });
      }
    }

    return { groups: builtGroups, totalCount: total, matchingCount: matching };
  }, [
    scenes,
    entities,
    worldEvents,
    dbEventsAll,
    dbMatchedEventIds,
    conflicts,
    totalChapters,
    timelineFilters,
    orderMode,
  ]);

  const toggleCharacterChip = (id: string) => {
    const exists = timelineFilters.characterIds.includes(id);
    const next = exists
      ? timelineFilters.characterIds.filter((c) => c !== id)
      : [...timelineFilters.characterIds, id];
    setTimelineFilters({ characterIds: next });
  };

  const handleAddEventSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim()) return;
    if (editingEventId) {
      await updateTimelineEvent(editingEventId, {
        chapterNumber: evChapter,
        title: evTitle.trim(),
        summary: evSummary.trim(),
        sceneId: evSceneId || null,
      });
    } else {
      await addTimelineEvent({
        chapterNumber: evChapter,
        title: evTitle.trim(),
        summary: evSummary.trim(),
        sceneId: evSceneId || undefined,
      });
    }
    setEditingEventId(null);
    setEvTitle('');
    setEvSummary('');
    setAddEventOpen(false);
  };

  if (totalCount === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-bg text-center gap-3">
        <p className="text-sm text-text-muted">
          No scenes or timeline events have been added yet.
        </p>
        <button
          type="button"
          onClick={() => setActiveTab('write')}
          className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
        >
          Go to Write
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 h-full flex flex-col overflow-hidden bg-bg">
      {/* Timeline Filter Bar */}
      <div className="border-b border-border bg-bg px-6 py-3 space-y-2.5 shrink-0">
        <div className="max-w-[820px] mx-auto flex flex-wrap items-center justify-between gap-3">
          {/* Character Search + Multi-Select Chips */}
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            {characters.length > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-control border border-border bg-surface w-44">
                <Search className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
                <input
                  type="text"
                  value={charSearch}
                  onChange={(e) => setCharSearch(e.target.value)}
                  placeholder="Characters…"
                  className="w-full bg-transparent text-xs text-text placeholder:text-text-muted outline-none"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              {filteredChips.map((char) => {
                const selected = timelineFilters.characterIds.includes(char.id);
                return (
                  <button
                    key={char.id}
                    type="button"
                    onClick={() => toggleCharacterChip(char.id)}
                    className={`px-2.5 py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                      selected
                        ? 'bg-accent text-bg'
                        : 'bg-surface text-text-muted hover:text-text'
                    }`}
                  >
                    {char.name.split(' ')[0]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Add Event + Story/Reading Order Toggle */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center p-0.5 rounded-surface bg-surface text-xs">
              <button
                type="button"
                onClick={() => setTimelineFilters({ orderMode: 'story' })}
                className={`px-2.5 py-1 rounded-control font-medium transition-colors duration-ui ${
                  orderMode === 'story'
                    ? 'bg-bg text-text shadow-sm'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Story order
              </button>
              <button
                type="button"
                onClick={() => setTimelineFilters({ orderMode: 'reading' })}
                className={`px-2.5 py-1 rounded-control font-medium transition-colors duration-ui ${
                  orderMode === 'reading'
                    ? 'bg-bg text-text shadow-sm'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Reading order
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setEditingEventId(null);
                setEvChapter(1);
                setEvTitle('');
                setEvSummary('');
                setEvSceneId('');
                setAddEventOpen(true);
                setTimeout(() => titleInputRef.current?.focus(), 20);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-bg text-xs font-medium text-text hover:bg-surface transition-colors duration-ui shrink-0"
            >
              <Plus className="w-4 h-4" strokeWidth={1.5} />
              <span>Add event</span>
            </button>
          </div>
        </div>

        {/* Secondary Filter Controls */}
        <div className="max-w-[820px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {/* Any / All Toggle */}
            <div className="flex items-center p-0.5 rounded-surface bg-surface">
              <button
                type="button"
                onClick={() => setTimelineFilters({ matchMode: 'any' })}
                className={`px-2 py-0.5 rounded-control font-medium transition-colors duration-ui ${
                  timelineFilters.matchMode === 'any'
                    ? 'bg-bg text-text shadow-sm'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Any of
              </button>
              <button
                type="button"
                onClick={() => setTimelineFilters({ matchMode: 'all' })}
                className={`px-2 py-0.5 rounded-control font-medium transition-colors duration-ui ${
                  timelineFilters.matchMode === 'all'
                    ? 'bg-bg text-text shadow-sm'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                All of
              </button>
            </div>

            {/* Chapter Range */}
            <div className="flex items-center gap-1.5 text-text-muted tabular-nums">
              <span>Chapters</span>
              <input
                type="number"
                min={1}
                max={totalChapters}
                value={timelineFilters.chapterFrom}
                onChange={(e) =>
                  setTimelineFilters({
                    chapterFrom: Math.max(1, Number(e.target.value) || 1),
                  })
                }
                aria-label="From chapter"
                className="w-12 px-1.5 py-0.5 rounded-control border border-border bg-surface text-text text-xs outline-none"
              />
              <span>–</span>
              <input
                type="number"
                min={1}
                max={Math.max(totalChapters, 99)}
                value={Math.min(timelineFilters.chapterTo, totalChapters)}
                onChange={(e) =>
                  setTimelineFilters({
                    chapterTo: Math.max(1, Number(e.target.value) || totalChapters),
                  })
                }
                aria-label="To chapter"
                className="w-12 px-1.5 py-0.5 rounded-control border border-border bg-surface text-text text-xs outline-none"
              />
            </div>

            {/* Location Filter */}
            {locations.length > 0 && (
              <select
                value={timelineFilters.locationId}
                onChange={(e) => setTimelineFilters({ locationId: e.target.value })}
                aria-label="Location filter"
                className="px-2 py-1 rounded-control border border-border bg-surface text-xs text-text outline-none"
              >
                <option value="">All locations</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            )}

            {/* POV Only */}
            <label className="flex items-center gap-1.5 cursor-pointer text-text-muted hover:text-text">
              <input
                type="checkbox"
                checked={timelineFilters.povOnly}
                onChange={(e) => setTimelineFilters({ povOnly: e.target.checked })}
                className="accent-accent w-3.5 h-3.5"
              />
              <span>POV only</span>
            </label>

            {/* Hide vs Dim */}
            <button
              type="button"
              onClick={() =>
                setTimelineFilters({
                  hideNonMatching: !timelineFilters.hideNonMatching,
                })
              }
              className="text-text-muted hover:text-text underline-offset-2 hover:underline"
            >
              {timelineFilters.hideNonMatching ? 'Hide non-matching' : 'Dim non-matching'}
            </button>
          </div>

          <div className="flex items-center gap-3 text-text-muted tabular-nums">
            <span>
              Showing {matchingCount} of {totalCount}
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearTimelineFilters}
                className="text-accent font-medium hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Vertical Grouped Timeline List */}
      <div className="flex-1 overflow-y-auto px-6 py-10">
        <div className="max-w-[680px] mx-auto space-y-8">
          {groups.length === 0 ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-sm text-text-muted">
                No timeline events match your filters.
              </p>
              <button
                type="button"
                onClick={clearTimelineFilters}
                className="px-3 py-1.5 rounded-control bg-surface text-xs font-medium text-text hover:bg-border/60 transition-colors duration-ui"
              >
                Clear filters
              </button>
            </div>
          ) : (
            groups.map((group) => (
              <section key={group.chapterNumber} className="space-y-1">
                <h2 className="text-sm font-semibold text-text pb-2 border-b border-border tabular-nums">
                  {group.heading}
                </h2>

                <div>
                  {group.rows.map((row) => (
                    <div
                      key={row.id}
                      draggable
                      onDragStart={(e) => {
                        setDraggedId(row.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (draggedId && draggedId !== row.id) {
                          setDragOverId(row.id);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverId === row.id) setDragOverId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (draggedId && draggedId !== row.id) {
                          reorderTimelineEvents(draggedId, row.id);
                        }
                        setDraggedId(null);
                        setDragOverId(null);
                      }}
                      onDragEnd={() => {
                        setDraggedId(null);
                        setDragOverId(null);
                      }}
                      className={`group flex items-center gap-1 rounded-control transition-opacity duration-ui ${
                        dragOverId === row.id ? 'border-t-2 border-accent' : ''
                      } ${row.matches ? 'opacity-100' : 'opacity-30'}`}
                    >
                      <span
                        className="p-1 opacity-0 group-hover:opacity-60 cursor-grab text-text-muted shrink-0"
                        title="Drag to reorder"
                      >
                        <GripVertical className="w-4 h-4" strokeWidth={1.5} />
                      </span>
                      <button
                        type="button"
                        disabled={!row.sceneId}
                        onClick={() => {
                          if (!row.sceneId) return;
                          if (row.paragraphIndex && row.paragraphIndex > 0) {
                            jumpToCitation(row.sceneId, row.paragraphIndex);
                          } else {
                            selectScene(row.sceneId);
                            setActiveTab('write');
                          }
                        }}
                        className="flex-1 py-2 px-2 flex items-center justify-between gap-4 text-left rounded-control hover:bg-surface transition-colors duration-ui disabled:opacity-60 disabled:cursor-default min-w-0"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {row.hasConflict && (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-danger shrink-0"
                              title="Continuity issue"
                            />
                          )}
                          <span className="text-sm text-text truncate">
                            {row.label}
                          </span>
                        </span>
                        <span className="text-xs text-text-muted shrink-0">
                          {row.meta}
                        </span>
                      </button>
                      {row.kind === 'event' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingEventId(row.id);
                            setEvChapter(row.chapterNumber);
                            setEvTitle(row.rawTitle || row.label);
                            setEvSummary(row.rawSummary || '');
                            setEvSceneId(row.sceneId || '');
                            setAddEventOpen(true);
                            setTimeout(() => titleInputRef.current?.focus(), 20);
                          }}
                          title="Edit event"
                          aria-label={`Edit ${row.rawTitle || row.label}`}
                          className="p-1 opacity-0 group-hover:opacity-70 hover:!opacity-100 text-text-muted hover:text-text rounded-control shrink-0"
                        >
                          <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>

      {/* Add / Edit Event Dialog */}
      {addEventOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => {
            setAddEventOpen(false);
            setEditingEventId(null);
          }}
        >
          <form
            role="dialog"
            aria-label={editingEventId ? 'Edit timeline event' : 'Add timeline event'}
            onSubmit={handleAddEventSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-surface border border-border bg-bg shadow-float p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">
                {editingEventId ? 'Edit timeline event' : 'Add timeline event'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setAddEventOpen(false);
                  setEditingEventId(null);
                }}
                aria-label="Close"
                className="p-1 rounded-control text-text-muted hover:text-text hover:bg-surface"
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
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  placeholder="Event title"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text">Chapter</span>
                  <input
                    type="number"
                    min={1}
                    max={totalChapters}
                    value={evChapter}
                    onChange={(e) => setEvChapter(Number(e.target.value) || 1)}
                    className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-text">Linked scene</span>
                  <select
                    value={evSceneId}
                    onChange={(e) => setEvSceneId(e.target.value)}
                    className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                  >
                    <option value="">None</option>
                    {Object.values(scenes)
                      .sort((a, b) => a.sequenceIndex - b.sequenceIndex)
                      .map((sc) => (
                        <option key={sc.id} value={sc.id}>
                          Ch. {sc.chapterNumber}: {sc.title}
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-text">Summary</span>
                <input
                  type="text"
                  value={evSummary}
                  onChange={(e) => setEvSummary(e.target.value)}
                  placeholder="Short description of what happened"
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAddEventOpen(false)}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
              >
                {editingEventId ? 'Save changes' : 'Add event'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
