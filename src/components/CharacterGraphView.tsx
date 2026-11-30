import React, { useMemo, useRef, useState } from 'react';
import { Crosshair, Move, ZoomIn, ZoomOut } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { RelationshipCategory } from '@/types/studio';

type MapLayoutMode = 'freeform' | 'centered';

const EDGE_COLORS: Record<RelationshipCategory, string> = {
  Allies: '#15803D',
  Rivals: '#D97706',
  Bloodline: '#2563EB',
  'Owes Debt': '#6D28D9',
  'Secretly Betrayed': '#DC2626',
};

const CARD_W = 196;
const CARD_H = 74;

export const CharacterGraphView: React.FC = () => {
  const {
    entities,
    relationships,
    scrubChapter,
    totalChapters,
    setScrubChapter,
    openEntityDossier,
    selectedDossierEntityId,
    relationNodePositions,
    setRelationNodePosition,
  } = useStudioStore();

  const canvasRef = useRef<HTMLDivElement>(null);

  const [layoutMode, setLayoutMode] = useState<MapLayoutMode>('freeform');
  const [centerCharId, setCenterCharId] = useState<string>('elena');
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Pan & Zoom state for Freeform dot-grid canvas
  const [pan, setPan] = useState({ x: 60, y: 30 });
  const [zoom, setZoom] = useState(1);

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

  const getStatusAtChapter = (entityId: string, ch: number) => {
    const ent = entities[entityId];
    if (!ent) return 'alive';
    const keys = Object.keys(ent.statusByChapter)
      .map(Number)
      .filter((k) => k <= ch)
      .sort((a, b) => b - a);
    return keys.length > 0 ? ent.statusByChapter[keys[0]] : 'alive';
  };

  // Active relationships at scrubbed chapter (between characters)
  const activeEdges = useMemo(() => {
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
          isBroken,
          isDashed: Boolean(rel.isSecret && !isRevealed),
          color: isBroken ? '#DC2626' : EDGE_COLORS[rel.category] || '#71717A',
        };
      });
  }, [relationships, characters, scrubChapter]);

  // Compute deterministic positions for Centered Focus vs Freeform Map
  const nodePositions = useMemo(() => {
    if (layoutMode === 'freeform') {
      const map: Record<string, { x: number; y: number }> = {};
      characters.forEach((c, idx) => {
        map[c.id] = relationNodePositions[c.id] || {
          x: 120 + (idx % 3) * 280,
          y: 120 + Math.floor(idx / 3) * 200,
        };
      });
      return map;
    }

    // Centered Focus Mode: selected character in center, connected characters in clean radial ring
    const centerPos = { x: 460, y: 290 };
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

    const radius = 250;
    ringChars.forEach((c, idx) => {
      const angle = (idx / Math.max(1, ringChars.length)) * Math.PI * 2 - Math.PI / 2;
      map[c.id] = {
        x: Math.round(centerPos.x + Math.cos(angle) * radius),
        y: Math.round(centerPos.y + Math.sin(angle) * radius),
      };
    });

    outerChars.forEach((c, idx) => {
      map[c.id] = {
        x: 60,
        y: 80 + idx * 110,
      };
    });

    return map;
  }, [layoutMode, centerCharId, characters, relationNodePositions, activeEdges]);

  // Focus ID for 20% opacity dimming (hover takes priority, else selected dossier / centered char)
  const focusId = hoveredId || selectedDossierEntityId || (layoutMode === 'centered' ? centerCharId : null);

  const directNeighbors = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    activeEdges.forEach((e) => {
      if (e.source === focusId) set.add(e.target);
      if (e.target === focusId) set.add(e.source);
    });
    return set;
  }, [focusId, activeEdges]);

  const handleMouseMove = (e: React.MouseEvent) => {
    if (draggingCardRef.current && layoutMode === 'freeform') {
      const d = draggingCardRef.current;
      const dx = (e.clientX - d.startMouseX) / zoom;
      const dy = (e.clientY - d.startMouseY) / zoom;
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

  return (
    <div
      className="flex-1 h-full flex flex-col relative overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Top Spatial Controls */}
      <div
        className="h-11 px-5 border-b flex items-center justify-between gap-4 shrink-0 z-10"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-sidebar)',
        }}
      >
        <div className="flex items-center gap-3">
          {/* One-Click View Modes */}
          <div
            className="flex items-center p-0.5 rounded-md border"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              onClick={() => setLayoutMode('freeform')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-[12px] font-medium transition-colors ${
                layoutMode === 'freeform' ? 'shadow-sm' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                layoutMode === 'freeform'
                  ? { backgroundColor: 'var(--bg-sidebar)', color: 'var(--ink-primary)' }
                  : { color: 'var(--ink-muted)' }
              }
            >
              <Move className="w-3.5 h-3.5" />
              <span>Freeform Map</span>
            </button>
            <button
              onClick={() => {
                setLayoutMode('centered');
                if (selectedDossierEntityId && entities[selectedDossierEntityId]?.category === 'character') {
                  setCenterCharId(selectedDossierEntityId);
                }
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-[12px] font-medium transition-colors ${
                layoutMode === 'centered' ? 'shadow-sm' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                layoutMode === 'centered'
                  ? { backgroundColor: 'var(--bg-sidebar)', color: 'var(--ink-primary)' }
                  : { color: 'var(--ink-muted)' }
              }
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Centered Focus</span>
            </button>
          </div>

          {layoutMode === 'centered' && (
            <select
              value={centerCharId}
              onChange={(e) => setCenterCharId(e.target.value)}
              className="px-2.5 py-1 rounded border text-[12px] font-medium outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-primary)',
              }}
              aria-label="Center character"
            >
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  Center: {c.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
            className="p-1.5 rounded border hover:bg-black/5 dark:hover:bg-white/5"
            style={{ borderColor: 'var(--border-subtle)' }}
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[11px] w-11 text-center" style={{ color: 'var(--ink-muted)' }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
            className="p-1.5 rounded border hover:bg-black/5 dark:hover:bg-white/5"
            style={{ borderColor: 'var(--border-subtle)' }}
            title="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Deterministic Dot-Grid Spatial Canvas */}
      <div
        ref={canvasRef}
        onMouseDown={(e) => {
          if (e.target === canvasRef.current || (e.target as HTMLElement).dataset.canvasBg === 'true') {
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
        className="flex-1 relative overflow-hidden cursor-grab active:cursor-grabbing"
        style={{
          backgroundImage:
            'radial-gradient(circle, rgba(110, 107, 99, 0.22) 1px, transparent 1px)',
          backgroundSize: `${22 * zoom}px ${22 * zoom}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
      >
        <div
          data-canvas-bg="true"
          className="absolute inset-0 origin-top-left"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {/* Crisp SVG Relationship Connectors */}
          <svg
            width="2400"
            height="1600"
            className="absolute top-0 left-0 pointer-events-none overflow-visible"
          >
            {activeEdges.map((edge, idx) => {
              const p1 = nodePositions[edge.source];
              const p2 = nodePositions[edge.target];
              if (!p1 || !p2) return null;

              const x1 = p1.x + CARD_W / 2;
              const y1 = p1.y + CARD_H / 2;
              const x2 = p2.x + CARD_W / 2;
              const y2 = p2.y + CARD_H / 2;

              // Slight deterministic curve offset to prevent overlapping labels
              const dx = x2 - x1;
              const dy = y2 - y1;
              const len = Math.max(1, Math.hypot(dx, dy));
              const nx = -dy / len;
              const ny = dx / len;
              const curveOffset = (idx % 2 === 0 ? 1 : -1) * 18;
              const cx = (x1 + x2) / 2 + nx * curveOffset;
              const cy = (y1 + y2) / 2 + ny * curveOffset;

              const isHighlighted =
                !focusId || edge.source === focusId || edge.target === focusId;

              const labelText = edge.isBroken ? `${edge.label} (Broken)` : edge.label;
              const pillW = Math.max(68, labelText.length * 6.5 + 16);

              return (
                <g
                  key={edge.id}
                  style={{
                    opacity: isHighlighted ? 1 : 0.18,
                    transition: 'opacity 150ms ease',
                  }}
                >
                  <path
                    d={`M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`}
                    fill="none"
                    stroke={edge.color}
                    strokeWidth={edge.isBroken ? 2.2 : 1.6}
                    strokeDasharray={edge.isDashed ? '5 4' : undefined}
                  />

                  {/* Legible Midpoint Pill Label */}
                  <rect
                    x={cx - pillW / 2}
                    y={cy - 10}
                    width={pillW}
                    height={20}
                    rx={10}
                    fill="var(--bg-elevated)"
                    stroke={edge.color}
                    strokeWidth={1}
                  />
                  <text
                    x={cx}
                    y={cy + 3.5}
                    textAnchor="middle"
                    fontSize={10}
                    fontFamily="Inter, sans-serif"
                    fontWeight={600}
                    fill={edge.color}
                  >
                    {labelText}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Pinned Character Cards */}
          {characters.map((char) => {
            const pos = nodePositions[char.id];
            if (!pos) return null;

            const status = getStatusAtChapter(char.id, scrubChapter);
            const isDimmed = directNeighbors !== null && !directNeighbors.has(char.id);
            const isSelected = selectedDossierEntityId === char.id;

            return (
              <div
                key={char.id}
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
                  width: `${CARD_W}px`,
                  height: `${CARD_H}px`,
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: isSelected ? 'var(--ink-primary)' : 'var(--border-subtle)',
                  opacity: isDimmed ? 0.2 : status === 'deceased' ? 0.72 : 1,
                }}
                className={`absolute rounded-md border px-3 py-2.5 shadow-sm select-none transition-opacity duration-150 flex items-center gap-2.5 ${
                  layoutMode === 'freeform' ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                } ${isSelected ? 'ring-1 ring-neutral-500' : 'hover:shadow'}`}
              >
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center text-white text-[12px] font-semibold shrink-0"
                  style={{
                    backgroundColor: status === 'deceased' ? '#71717A' : char.color,
                  }}
                >
                  {char.initials}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[12.5px] font-semibold truncate">
                      {char.name}
                    </span>
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        status === 'deceased'
                          ? 'bg-canon-crimson'
                          : status === 'missing'
                            ? 'bg-canon-amber'
                            : 'bg-canon-sage'
                      }`}
                      title={`Status at Ch. ${scrubChapter}: ${status}`}
                    />
                  </div>
                  <div className="text-[10.5px] truncate" style={{ color: 'var(--ink-muted)' }}>
                    {char.role}
                  </div>
                  {status === 'deceased' && (
                    <div className="text-[9.5px] font-mono text-canon-crimson uppercase mt-0.5">
                      Deceased (Ch. {scrubChapter})
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Chapter Time-Scrubber */}
      <div
        className="h-11 px-5 border-t flex items-center justify-between gap-4 shrink-0"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-sidebar)',
        }}
      >
        <span className="font-mono text-[11px] shrink-0" style={{ color: 'var(--ink-muted)' }}>
          Relation State: <strong style={{ color: 'var(--ink-primary)' }}>Chapter {scrubChapter}</strong> of {totalChapters}
        </span>
        <input
          type="range"
          min={1}
          max={totalChapters}
          value={scrubChapter}
          onChange={(e) => setScrubChapter(Number(e.target.value))}
          className="flex-1 max-w-xl h-1.5 accent-neutral-700 dark:accent-neutral-300 cursor-pointer"
          aria-label="Relation Map Chapter Scrubber"
        />
        <span className="text-[11px] hidden md:inline" style={{ color: 'var(--ink-muted)' }}>
          Positions stay pinned · Hover to isolate direct relationships
        </span>
      </div>
    </div>
  );
};
