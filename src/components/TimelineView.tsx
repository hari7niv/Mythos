import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  GripVertical,
  MapPin,
  User,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { SceneItem } from '@/types/studio';

type TimelineMode = 'full' | 'character';

export const TimelineView: React.FC = () => {
  const {
    scenes,
    entities,
    conflicts,
    scrubChapter,
    reorderScenesTimeline,
    jumpToCitation,
    selectScene,
    setActiveTab,
  } = useStudioStore();

  const [mode, setMode] = useState<TimelineMode>('full');
  const [selectedCharId, setSelectedCharId] = useState<string>('elena');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const orderedScenes = useMemo(
    () =>
      Object.values(scenes).sort((a, b) => a.sequenceIndex - b.sequenceIndex),
    [scenes]
  );

  const characterList = useMemo(
    () => Object.values(entities).filter((e) => e.category === 'character'),
    [entities]
  );

  const selectedChar = entities[selectedCharId] || characterList[0];

  // Group consecutive absent scenes into compact interval markers in Character Focus mode
  const characterTimelineItems = useMemo(() => {
    if (!selectedChar) return [];
    const items: Array<
      | { kind: 'present'; scene: SceneItem }
      | { kind: 'absent-gap'; scenes: SceneItem[] }
    > = [];

    let currentGap: SceneItem[] = [];
    orderedScenes.forEach((scene) => {
      const appears =
        scene.castIds.includes(selectedChar.id) ||
        scene.povCharacterId === selectedChar.id;
      if (appears) {
        if (currentGap.length > 0) {
          items.push({ kind: 'absent-gap', scenes: currentGap });
          currentGap = [];
        }
        items.push({ kind: 'present', scene });
      } else {
        currentGap.push(scene);
      }
    });
    if (currentGap.length > 0) {
      items.push({ kind: 'absent-gap', scenes: currentGap });
    }
    return items;
  }, [orderedScenes, selectedChar]);

  const formatChapterBadge = (scene: SceneItem) =>
    scene.chapterNumber === 0
      ? 'Front'
      : scene.chapterNumber > 15
        ? 'Back'
        : `Ch. ${scene.chapterNumber}`;

  const formatGapRange = (gapScenes: SceneItem[]) => {
    if (gapScenes.length === 1) {
      return `${formatChapterBadge(gapScenes[0])} (${gapScenes[0].title})`;
    }
    const first = formatChapterBadge(gapScenes[0]);
    const last = formatChapterBadge(gapScenes[gapScenes.length - 1]);
    return first === last
      ? `${first} · ${gapScenes.length} scenes`
      : `${first}–${last} · ${gapScenes.length} scenes`;
  };

  return (
    <div
      className="flex-1 h-full flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Top Mode Switcher Bar */}
      <div
        className="h-11 px-5 border-b flex items-center justify-between gap-4 shrink-0"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-sidebar)',
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="flex items-center p-0.5 rounded-md border"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              onClick={() => setMode('full')}
              className={`px-3 py-1 rounded-[4px] text-[12px] font-medium transition-colors ${
                mode === 'full' ? 'shadow-sm' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                mode === 'full'
                  ? { backgroundColor: 'var(--bg-sidebar)', color: 'var(--ink-primary)' }
                  : { color: 'var(--ink-muted)' }
              }
            >
              Full Story
            </button>
            <button
              onClick={() => setMode('character')}
              className={`px-3 py-1 rounded-[4px] text-[12px] font-medium transition-colors ${
                mode === 'character' ? 'shadow-sm' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                mode === 'character'
                  ? { backgroundColor: 'var(--bg-sidebar)', color: 'var(--ink-primary)' }
                  : { color: 'var(--ink-muted)' }
              }
            >
              Character Focus
            </button>
          </div>

          {mode === 'character' && selectedChar && (
            <div className="flex items-center gap-2">
              <User className="w-3.5 h-3.5" style={{ color: 'var(--ink-muted)' }} />
              <select
                value={selectedChar.id}
                onChange={(e) => setSelectedCharId(e.target.value)}
                className="px-2.5 py-1 rounded border text-[12px] font-medium outline-none cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--ink-primary)',
                }}
                aria-label="Select character for timeline focus"
              >
                {characterList.map((char) => (
                  <option key={char.id} value={char.id}>
                    {char.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <span className="text-[11px] hidden md:inline" style={{ color: 'var(--ink-muted)' }}>
          {mode === 'full'
            ? 'Drag cards to reorder sequence · Click any card to edit in Write view'
            : 'Showing appearances & state changes · Off-screen intervals collapsed'}
        </span>
      </div>

      {/* Single-Spine Editorial Narrative Timeline */}
      <div className="flex-1 overflow-y-auto px-6 py-8">
        <div className="max-w-[740px] mx-auto relative">
          {/* Vertical Spine Axis */}
          <div
            className="absolute left-[19px] top-3 bottom-3 w-[1.5px]"
            style={{ backgroundColor: 'var(--border-subtle)' }}
          />

          {/* MODE A: FULL STORY */}
          {mode === 'full' && (
            <div className="space-y-3.5">
              {orderedScenes.map((scene) => {
                const pov = entities[scene.povCharacterId];
                const location = entities[scene.locationId];
                const sceneConflicts = conflicts.filter(
                  (c) => c.sceneId === scene.id && c.status === 'contradiction'
                );
                const isScrubbed = scene.chapterNumber === scrubChapter;

                return (
                  <div
                    key={scene.id}
                    draggable
                    onDragStart={(e) => {
                      setDraggedId(scene.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (draggedId && draggedId !== scene.id) setDragOverId(scene.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverId === scene.id) setDragOverId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggedId && draggedId !== scene.id) {
                        reorderScenesTimeline(draggedId, scene.id);
                      }
                      setDraggedId(null);
                      setDragOverId(null);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDragOverId(null);
                    }}
                    className="relative pl-12 group"
                  >
                    {/* Spine Node Dot */}
                    <div
                      className="absolute left-[13px] top-5 w-3.5 h-3.5 rounded-full border-2 transition-transform group-hover:scale-110"
                      style={{
                        backgroundColor: pov?.color || 'var(--ink-muted)',
                        borderColor: 'var(--bg-canvas)',
                      }}
                    />

                    <div
                      onClick={() => {
                        selectScene(scene.id);
                        setActiveTab('write');
                      }}
                      className={`rounded-md border p-4 cursor-pointer transition-all hover:shadow-sm ${
                        dragOverId === scene.id ? 'ring-2 ring-canon-amber' : ''
                      }`}
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor:
                          sceneConflicts.length > 0
                            ? '#DC2626'
                            : isScrubbed
                              ? 'var(--ink-primary)'
                              : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <GripVertical
                            className="w-3.5 h-3.5 opacity-35 group-hover:opacity-70 cursor-grab shrink-0"
                            style={{ color: 'var(--ink-muted)' }}
                          />
                          <span
                            className="font-mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-sidebar)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            #{scene.sequenceIndex + 1} · {formatChapterBadge(scene)}
                          </span>
                          <h3 className="text-[14px] font-semibold truncate">
                            {scene.title}
                          </h3>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          {location && (
                            <span
                              className="hidden sm:flex items-center gap-1 text-[11px]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              <MapPin className="w-3 h-3" />
                              {location.name}
                            </span>
                          )}
                          {pov && (
                            <span
                              className="flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--ink-primary)',
                              }}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{ backgroundColor: pov.color }}
                              />
                              {pov.name.split(' ')[0]}
                            </span>
                          )}
                        </div>
                      </div>

                      <p
                        className="text-[12.5px] leading-relaxed line-clamp-2 pl-5"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {scene.beatSummary}
                      </p>

                      {sceneConflicts.length > 0 && (
                        <div className="mt-2.5 pl-5 flex items-center gap-1.5 text-[11px] font-medium text-canon-crimson">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>
                            {sceneConflicts[0].entityName}’s {sceneConflicts[0].attribute} conflict (
                            {sceneConflicts[0].establishedValue} vs “{sceneConflicts[0].conflictingText}”)
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* MODE B: CHARACTER FOCUS */}
          {mode === 'character' && selectedChar && (
            <div className="space-y-3">
              {characterTimelineItems.map((item, idx) => {
                if (item.kind === 'absent-gap') {
                  return (
                    <div key={`gap-${idx}`} className="relative pl-12 py-1">
                      <div
                        className="absolute left-[16px] top-1/2 -translate-y-1/2 w-2 h-2 rounded-full"
                        style={{ backgroundColor: 'var(--border-subtle)' }}
                      />
                      <div
                        className="inline-flex items-center gap-2 px-3 py-1 rounded-full border text-[11px] font-mono"
                        style={{
                          backgroundColor: 'var(--bg-sidebar)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--ink-muted)',
                        }}
                      >
                        <span>{formatGapRange(item.scenes)}</span>
                        <span>·</span>
                        <span>Off-screen</span>
                      </div>
                    </div>
                  );
                }

                const { scene } = item;
                const appearance = selectedChar.appearances.find(
                  (a) => a.sceneId === scene.id
                );
                const location = entities[scene.locationId];
                const stateChanges = selectedChar.traitChanges.filter(
                  (tc) => tc.sceneId === scene.id
                );

                return (
                  <div key={scene.id} className="relative pl-12 group">
                    {/* Character Accent Dot */}
                    <div
                      className="absolute left-[12px] top-5 w-4 h-4 rounded-full border-2"
                      style={{
                        backgroundColor: selectedChar.color,
                        borderColor: 'var(--bg-canvas)',
                      }}
                    />

                    <div
                      onClick={() => {
                        selectScene(scene.id);
                        setActiveTab('write');
                      }}
                      className="rounded-md border p-4 cursor-pointer transition-all hover:shadow-sm"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: stateChanges.some((c) => !c.verified)
                          ? '#DC2626'
                          : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="font-mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-sidebar)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            {formatChapterBadge(scene)}
                          </span>
                          <h3 className="text-[14px] font-semibold truncate">
                            {scene.title}
                          </h3>
                        </div>

                        <div className="flex items-center gap-2 text-[11px] shrink-0" style={{ color: 'var(--ink-muted)' }}>
                          <MapPin className="w-3 h-3" />
                          <span>{appearance?.locationName || location?.name || scene.dateline}</span>
                          <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
                        </div>
                      </div>

                      <p className="text-[12.5px] leading-relaxed mb-2.5" style={{ color: 'var(--ink-primary)' }}>
                        {appearance?.actionSummary || scene.beatSummary}
                      </p>

                      {/* Inline Canon State-Change Badges */}
                      {stateChanges.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {stateChanges.map((tc, tIdx) => (
                            <button
                              key={tIdx}
                              onClick={(e) => {
                                e.stopPropagation();
                                jumpToCitation(tc.sceneId, tc.paragraphIndex);
                              }}
                              title="Click to jump to source paragraph in Write view"
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-mono font-medium transition-colors ${
                                tc.verified
                                  ? 'border-canon-sage/40 bg-canon-sage/10 text-canon-sage hover:bg-canon-sage/15'
                                  : 'border-canon-crimson/40 bg-canon-crimson/10 text-canon-crimson hover:bg-canon-crimson/15'
                              }`}
                            >
                              <span>
                                {tc.attribute}: {tc.previousValue !== '—' ? `${tc.previousValue} → ` : ''}
                                {tc.newValue}
                              </span>
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
