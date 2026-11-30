import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, List, Move, Network, Search } from 'lucide-react';
import { factsBridge } from '@/services/factsBridge';
import { timelineGraphBridge } from '@/services/timelineGraphBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  DerivedRelationshipGraph,
  RelationshipCategory,
} from '@/types/studio';

type ViewMode = 'graph' | 'list';
type GraphLayoutMode = 'freeform' | 'centered';

const EDGE_STROKE_CLASS: Record<RelationshipCategory, string> = {
  Allies: 'stroke-success/70',
  Rivals: 'stroke-warning/70',
  Bloodline: 'stroke-accent/70',
  'Owes Debt': 'stroke-text-muted/70',
  'Secretly Betrayed': 'stroke-danger/70',
};

const CARD_W = 188;
const CARD_H = 68;

export const CharacterGraphView: React.FC = () => {
  const {
    currentBookId,
    entities,
    relationships,
    scenes,
    conflicts,
    scrubChapter,
    totalChapters,
    projectDeltaNonce,
    setScrubChapter,
    openEntityDossier,
    selectedDossierEntityId,
    relationNodePositions,
    setRelationNodePosition,
  } = useStudioStore();

  const canvasRef = useRef<HTMLDivElement>(null);

  const [viewMode, setViewMode] = useState<ViewMode>('graph');
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>('freeform');
  const [centerCharId, setCenterCharId] = useState<string>('elena');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [listQuery, setListQuery] = useState('');

  const [pan, setPan] = useState({ x: 48, y: 24 });

  const draggingCardRef = useRef<{
    id: string;
    startMouseX: number;
    startMouseY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const panningCanvasRef = useRef<{
    startMouseX: number;
    startMouseY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  const characters = useMemo(
    () => Object.values(entities).filter((e) => e.category === 'character'),
    [entities]
  );

  const [dbStatusByChar, setDbStatusByChar] = useState<Record<string, string>>({});
  const [derivedGraph, setDerivedGraph] = useState<DerivedRelationshipGraph | null>(null);

  const upToStoryTime = useMemo(() => {
    const times = Object.values(scenes)
      .filter(
        (s) => s.chapterNumber <= scrubChapter && s.timeMode !== 'flashforward'
      )
      .map((s) => s.storyTime ?? s.chapterNumber * 1000 + s.sequenceIndex);
    return Math.max(scrubChapter * 1000 + 999, ...times);
  }, [scenes, scrubChapter]);

  useEffect(() => {
    if (!currentBookId || characters.length === 0) {
      setDerivedGraph(null);
      return;
    }

    let cancelled = false;
    timelineGraphBridge
      .getDerivedGraph(currentBookId, upToStoryTime)
      .then((res) => {
        if (!cancelled) setDerivedGraph(res);
      })
      .catch(() => {
        if (!cancelled) setDerivedGraph(null);
      });

    Promise.all(
      characters.map(async (c) => {
        const snap = await factsBridge.getStateAt(
          currentBookId,
          c.id,
          upToStoryTime
        );
        const st = snap?.attributes['status']?.valueNorm;
        return [c.id, st] as const;
      })
    )
      .then((entries) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const [id, st] of entries) {
          if (st) map[id] = st;
        }
        setDbStatusByChar(map);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [currentBookId, characters, upToStoryTime, projectDeltaNonce, conflicts, relationships]);

  const derivedNodeById = useMemo(() => {
    const map = new Map<string, DerivedRelationshipGraph['nodes'][number]>();
    if (derivedGraph) {
      for (const n of derivedGraph.nodes) map.set(n.id, n);
    }
    return map;
  }, [derivedGraph]);

  const getStatusAtChapter = (entityId: string, ch: number) => {
    const derived = derivedNodeById.get(entityId)?.status;
    if (derived) return derived;
    const dbSt = dbStatusByChar[entityId];
    if (dbSt) return dbSt;
    const ent = entities[entityId];
    if (!ent) return 'alive';
    const keys = Object.keys(ent.statusByChapter)
      .map(Number)
      .filter((k) => k <= ch)
      .sort((a, b) => b - a);
    return keys.length > 0 ? ent.statusByChapter[keys[0]] : 'alive';
  };

  const activeEdges = useMemo(() => {
    if (derivedGraph) {
      return derivedGraph.edges.map((e) => {
        const catClass =
          EDGE_STROKE_CLASS[e.type as RelationshipCategory] || 'stroke-border';
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          label: e.label,
          directed: e.directed,
          activeFromChapter: e.activeFromChapter,
          brokenAtChapter: e.brokenAtChapter,
          isBroken: e.isBroken,
          isDashed: Boolean(e.isSecret && !e.isRevealed),
          strength: e.strength,
          coOccurrenceCount: e.coOccurrenceCount,
          hasOpenIssue: e.hasOpenIssue,
          strokeClass: e.hasOpenIssue
            ? 'stroke-danger'
            : e.isBroken
              ? 'stroke-danger/80'
              : catClass,
        };
      });
    }

    const charSet = new Set(characters.map((c) => c.id));
    return relationships
      .filter(
        (rel) =>
          rel.activeFromChapter <= scrubChapter &&
          charSet.has(rel.source) &&
          charSet.has(rel.target)
      )
      .map((rel) => {
        const isBroken =
          rel.brokenAtChapter !== undefined && scrubChapter >= rel.brokenAtChapter;
        const isRevealed =
          rel.revealedAtChapter !== undefined && scrubChapter >= rel.revealedAtChapter;
        return {
          ...rel,
          directed: true,
          isBroken,
          isDashed: Boolean(rel.isSecret && !isRevealed),
          strength: 1,
          coOccurrenceCount: 0,
          hasOpenIssue: false,
          strokeClass: isBroken
            ? 'stroke-danger/80'
            : EDGE_STROKE_CLASS[rel.category] || 'stroke-border',
        };
      });
  }, [derivedGraph, relationships, characters, scrubChapter]);

  const nodePositions = useMemo(() => {
    if (layoutMode === 'freeform') {
      const map: Record<string, { x: number; y: number }> = {};
      characters.forEach((c, idx) => {
        map[c.id] = relationNodePositions[c.id] || {
          x: 120 + (idx % 3) * 260,
          y: 100 + Math.floor(idx / 3) * 180,
        };
      });
      return map;
    }

    const centerPos = { x: 420, y: 260 };
    const map: Record<string, { x: number; y: number }> = {
      [centerCharId]: centerPos,
    };

    const connectedIds = new Set<string>();
    activeEdges.forEach((e) => {
      if (e.source === centerCharId) connectedIds.add(e.target);
      if (e.target === centerCharId) connectedIds.add(e.source);
    });

    const ringChars = characters.filter(
      (c) => c.id !== centerCharId && connectedIds.has(c.id)
    );
    const outerChars = characters.filter(
      (c) => c.id !== centerCharId && !connectedIds.has(c.id)
    );

    const radius = 235;
    ringChars.forEach((c, idx) => {
      const angle =
        (idx / Math.max(1, ringChars.length)) * Math.PI * 2 - Math.PI / 2;
      map[c.id] = {
        x: Math.round(centerPos.x + Math.cos(angle) * radius),
        y: Math.round(centerPos.y + Math.sin(angle) * radius),
      };
    });

    outerChars.forEach((c, idx) => {
      map[c.id] = {
        x: 48,
        y: 64 + idx * 100,
      };
    });

    return map;
  }, [layoutMode, centerCharId, characters, relationNodePositions, activeEdges]);

  const focusId =
    hoveredId ||
    selectedDossierEntityId ||
    (layoutMode === 'centered' ? centerCharId : null);

  const directNeighbors = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    activeEdges.forEach((e) => {
      if (e.source === focusId) set.add(e.target);
      if (e.target === focusId) set.add(e.source);
    });
    return set;
  }, [focusId, activeEdges]);

  const filteredList = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || c.role.toLowerCase().includes(q)
    );
  }, [characters, listQuery]);

  const handleMouseMove = (e: React.MouseEvent) => {
    if (draggingCardRef.current && layoutMode === 'freeform') {
      const d = draggingCardRef.current;
      const dx = e.clientX - d.startMouseX;
      const dy = e.clientY - d.startMouseY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        d.moved = true;
      }
      setRelationNodePosition(d.id, {
        x: Math.round(d.origX + dx),
        y: Math.round(d.origY + dy),
      });
    } else if (panningCanvasRef.current) {
      const p = panningCanvasRef.current;
      setPan({
        x: p.origPanX + (e.clientX - p.startMouseX),
        y: p.origPanY + (e.clientY - p.startMouseY),
      });
    }
  };

  const handleMouseUp = () => {
    if (draggingCardRef.current && !draggingCardRef.current.moved) {
      const id = draggingCardRef.current.id;
      if (layoutMode === 'centered') setCenterCharId(id);
      openEntityDossier(id);
    }
    draggingCardRef.current = null;
    panningCanvasRef.current = null;
  };

  if (characters.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-bg text-center gap-3">
        <p className="text-sm text-text-muted">
          No characters have been added to this story yet.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 h-full flex flex-col relative overflow-hidden bg-bg">
      {/* Sub-header */}
      <div className="h-11 px-5 border-b border-border flex items-center justify-between gap-4 shrink-0 bg-bg">
        <div className="flex items-center gap-3">
          {/* Graph / List Toggle */}
          <div className="flex items-center p-0.5 rounded-surface bg-surface">
            <button
              type="button"
              onClick={() => setViewMode('graph')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                viewMode === 'graph'
                  ? 'bg-bg text-text shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              <Network className="w-4 h-4" strokeWidth={1.5} />
              <span>Graph</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                viewMode === 'list'
                  ? 'bg-bg text-text shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              <List className="w-4 h-4" strokeWidth={1.5} />
              <span>List</span>
            </button>
          </div>

          {viewMode === 'graph' && (
            <div className="flex items-center gap-1 pl-2 border-l border-border">
              <button
                type="button"
                onClick={() => setLayoutMode('freeform')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                  layoutMode === 'freeform'
                    ? 'bg-surface text-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                <Move className="w-4 h-4" strokeWidth={1.5} />
                <span>Freeform</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setLayoutMode('centered');
                  if (
                    selectedDossierEntityId &&
                    entities[selectedDossierEntityId]?.category === 'character'
                  ) {
                    setCenterCharId(selectedDossierEntityId);
                  }
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs font-medium transition-colors duration-ui ${
                  layoutMode === 'centered'
                    ? 'bg-surface text-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                <Crosshair className="w-4 h-4" strokeWidth={1.5} />
                <span>Centered</span>
              </button>
            </div>
          )}

          {viewMode === 'graph' && layoutMode === 'centered' && (
            <select
              value={centerCharId}
              onChange={(e) => setCenterCharId(e.target.value)}
              className="px-2.5 py-1 rounded-control border border-border bg-bg text-xs font-medium text-text outline-none cursor-pointer"
              aria-label="Center character"
            >
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {viewMode === 'list' && (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-control border border-border bg-surface w-64">
            <Search className="w-4 h-4 text-text-muted shrink-0" strokeWidth={1.5} />
            <input
              type="text"
              value={listQuery}
              onChange={(e) => setListQuery(e.target.value)}
              placeholder="Filter characters…"
              className="w-full bg-transparent text-xs text-text placeholder:text-text-muted outline-none"
            />
          </div>
        )}
      </div>

      {/* Main Canvas: Graph vs Searchable List */}
      {viewMode === 'graph' ? (
        <div
          ref={canvasRef}
          onMouseDown={(e) => {
            if (
              e.target === canvasRef.current ||
              (e.target as HTMLElement).dataset.canvasBg === 'true'
            ) {
              panningCanvasRef.current = {
                startMouseX: e.clientX,
                startMouseY: e.clientY,
                origPanX: pan.x,
                origPanY: pan.y,
              };
            }
          }}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          className="flex-1 relative overflow-hidden cursor-grab active:cursor-grabbing bg-bg"
        >
          <div
            data-canvas-bg="true"
            className="absolute inset-0 origin-top-left"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}
          >
            {/* Thin Relationship Connectors */}
            <svg
              width="2400"
              height="1600"
              className="absolute top-0 left-0 pointer-events-none overflow-visible"
            >
              <defs>
                <marker
                  id="rel-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fill-text-muted/70" />
                </marker>
                <marker
                  id="rel-arrow-danger"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fill-danger" />
                </marker>
              </defs>
              {activeEdges.map((edge, idx) => {
                const p1 = nodePositions[edge.source];
                const p2 = nodePositions[edge.target];
                if (!p1 || !p2) return null;

                const s1 = derivedNodeById.get(edge.source)?.nodeScale ?? 1;
                const s2 = derivedNodeById.get(edge.target)?.nodeScale ?? 1;
                const x1 = p1.x + (CARD_W * s1) / 2;
                const y1 = p1.y + (CARD_H * (0.9 + 0.1 * s1)) / 2;
                const x2 = p2.x + (CARD_W * s2) / 2;
                const y2 = p2.y + (CARD_H * (0.9 + 0.1 * s2)) / 2;

                const dx = x2 - x1;
                const dy = y2 - y1;
                const len = Math.max(1, Math.hypot(dx, dy));
                const nx = -dy / len;
                const ny = dx / len;
                const curveOffset = (idx % 2 === 0 ? 1 : -1) * 16;
                const cx = (x1 + x2) / 2 + nx * curveOffset;
                const cy = (y1 + y2) / 2 + ny * curveOffset;

                const isHighlighted =
                  !focusId || edge.source === focusId || edge.target === focusId;
                const strokeWidth = edge.hasOpenIssue
                  ? Math.max(2.5, 1.2 + (edge.strength - 1) * 0.6)
                  : edge.isBroken
                    ? 1.75
                    : 1.15 + (edge.strength - 1) * 0.6;
                const rangeText = edge.brokenAtChapter
                  ? ` (Ch. ${edge.activeFromChapter}–${edge.brokenAtChapter})`
                  : '';

                return (
                  <g
                    key={edge.id}
                    className={`transition-opacity duration-ui ${
                      isHighlighted ? 'opacity-100' : 'opacity-20'
                    }`}
                  >
                    <path
                      d={`M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`}
                      fill="none"
                      className={edge.strokeClass}
                      strokeWidth={strokeWidth}
                      strokeDasharray={edge.isDashed ? '4 4' : undefined}
                      markerEnd={
                        edge.directed
                          ? edge.hasOpenIssue || edge.isBroken
                            ? 'url(#rel-arrow-danger)'
                            : 'url(#rel-arrow)'
                          : undefined
                      }
                    />
                    <text
                      x={cx}
                      y={cy - 4}
                      textAnchor="middle"
                      className={`text-xs font-normal ${
                        edge.hasOpenIssue ? 'fill-danger font-medium' : 'fill-text-muted'
                      }`}
                    >
                      {edge.isBroken ? `${edge.label} (broken)${rangeText}` : `${edge.label}${rangeText}`}
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* Softer Initial-Based Character Nodes (sized by appearance count) */}
            {characters.map((char) => {
              const pos = nodePositions[char.id];
              if (!pos) return null;

              const derived = derivedNodeById.get(char.id);
              const scale = derived?.nodeScale ?? 1;
              const nodeW = Math.round(CARD_W * scale);
              const nodeH = Math.round(CARD_H * (0.92 + 0.08 * scale));
              const status = getStatusAtChapter(char.id, scrubChapter);
              const isDimmed =
                directNeighbors !== null && !directNeighbors.has(char.id);
              const isSelected = selectedDossierEntityId === char.id;
              const hasNodeIssue = Boolean(derived?.hasOpenIssue);

              return (
                <button
                  key={char.id}
                  type="button"
                  onMouseEnter={() => setHoveredId(char.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    draggingCardRef.current = {
                      id: char.id,
                      startMouseX: e.clientX,
                      startMouseY: e.clientY,
                      origX: pos.x,
                      origY: pos.y,
                      moved: false,
                    };
                  }}
                  style={{
                    left: `${pos.x}px`,
                    top: `${pos.y}px`,
                    width: `${nodeW}px`,
                    height: `${nodeH}px`,
                  }}
                  className={`absolute rounded-surface border px-3 py-2.5 text-left select-none transition-opacity duration-ui flex items-center gap-3 ${
                    isSelected
                      ? 'border-accent bg-surface'
                      : hasNodeIssue
                        ? 'border-danger/70 bg-bg hover:bg-surface/70'
                        : 'border-border bg-bg hover:bg-surface/70'
                  } ${
                    isDimmed
                      ? 'opacity-20'
                      : status === 'deceased' || status === 'dead'
                      ? 'opacity-65'
                      : 'opacity-100'
                  } ${
                    layoutMode === 'freeform'
                      ? 'cursor-grab active:cursor-grabbing'
                      : 'cursor-pointer'
                  }`}
                >
                  <div className="w-9 h-9 rounded-full bg-surface border border-border flex items-center justify-center text-xs font-semibold text-text shrink-0">
                    {char.initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-sm font-medium text-text truncate">
                        {char.name}
                      </span>
                      {status !== 'alive' && (
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            status === 'deceased' || status === 'dead'
                              ? 'bg-danger'
                              : 'bg-warning'
                          }`}
                          title={status}
                        />
                      )}
                    </div>
                    <div className="text-xs text-text-muted truncate">
                      {char.role}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-6 py-8">
          <div className="max-w-[680px] mx-auto">
            {filteredList.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <p className="text-sm text-text-muted">
                  No characters match your search.
                </p>
                <button
                  type="button"
                  onClick={() => setListQuery('')}
                  className="px-3 py-1.5 rounded-control bg-surface text-xs font-medium text-text hover:bg-border/60 transition-colors duration-ui"
                >
                  Clear search
                </button>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {filteredList.map((char) => {
                  const status = getStatusAtChapter(char.id, scrubChapter);
                  const appCount =
                    derivedNodeById.get(char.id)?.appearanceCount ??
                    char.appearances.filter(
                      (a) => a.chapterNumber <= scrubChapter
                    ).length;

                  return (
                    <button
                      key={char.id}
                      type="button"
                      onClick={() => openEntityDossier(char.id)}
                      className="w-full py-3.5 px-2 flex items-center justify-between gap-4 text-left hover:bg-surface/60 rounded-control transition-colors duration-ui"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-surface border border-border flex items-center justify-center text-xs font-semibold text-text shrink-0">
                          {char.initials}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-text truncate">
                            {char.name}
                          </div>
                          <div className="text-xs text-text-muted truncate">
                            {char.role}
                          </div>
                        </div>
                      </div>
                      <div className="text-xs text-text-muted tabular-nums shrink-0">
                        {status !== 'alive' ? `${status} · ` : ''}
                        {appCount} {appCount === 1 ? 'scene' : 'scenes'}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quiet Story-So-Far Scrubber */}
      <div className="h-10 px-5 border-t border-border bg-bg flex items-center justify-between gap-4 shrink-0">
        <span className="text-xs text-text-muted tabular-nums shrink-0">
          Story so far: Chapter {scrubChapter} of {totalChapters}
        </span>
        <input
          type="range"
          min={1}
          max={totalChapters}
          value={scrubChapter}
          onChange={(e) => setScrubChapter(Number(e.target.value))}
          className="flex-1 max-w-md h-1.5 accent-accent cursor-pointer"
          aria-label="Story chapter scrubber"
        />
      </div>
    </div>
  );
};
