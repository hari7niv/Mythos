import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  GripVertical,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { BinderNode } from '@/types/studio';

export const ManuscriptBinder: React.FC = () => {
  const {
    binder,
    scenes,
    entities,
    conflicts,
    activeSceneId,
    selectScene,
    toggleBinderNode,
    reorderScenesInBinder,
  } = useStudioStore();

  const [draggedSceneId, setDraggedSceneId] = useState<string | null>(null);
  const [dragOverSceneId, setDragOverSceneId] = useState<string | null>(null);

  const totalWords = Object.values(scenes).reduce((acc, s) => acc + s.wordCount, 0);

  const renderNode = (node: BinderNode, depth = 0) => {
    const isFolder = node.type !== 'scene';
    const scene = node.sceneId ? scenes[node.sceneId] : undefined;
    const isActive = scene && scene.id === activeSceneId;
    const povEntity = scene ? entities[scene.povCharacterId] : undefined;
    const hasUnresolvedConflict =
      scene &&
      conflicts.some(
        (c) => c.sceneId === scene.id && c.status === 'contradiction'
      );

    if (isFolder) {
      return (
        <div key={node.id}>
          <button
            onClick={() => toggleBinderNode(node.id)}
            className="w-full flex items-center gap-1.5 py-1 px-2 text-left rounded hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            style={{ paddingLeft: `${8 + depth * 12}px` }}
          >
            {node.isExpanded ? (
              <ChevronDown className="w-3 h-3 shrink-0" style={{ color: 'var(--ink-muted)' }} />
            ) : (
              <ChevronRight className="w-3 h-3 shrink-0" style={{ color: 'var(--ink-muted)' }} />
            )}
            <FolderOpen className="w-3 h-3 shrink-0" style={{ color: 'var(--ink-muted)' }} />
            <span
              className={`truncate ${
                node.type === 'part' || node.type === 'front-matter' || node.type === 'back-matter'
                  ? 'text-[11px] font-semibold uppercase tracking-wider'
                  : 'text-[12px] font-medium'
              }`}
              style={{
                color:
                  node.type === 'part' || node.type === 'front-matter' || node.type === 'back-matter'
                    ? 'var(--ink-muted)'
                    : 'var(--ink-primary)',
              }}
            >
              {node.title}
            </span>
          </button>
          {node.isExpanded && node.children && (
            <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
          )}
        </div>
      );
    }

    if (!scene) return null;

    return (
      <div
        key={node.id}
        draggable
        onDragStart={(e) => {
          setDraggedSceneId(scene.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (draggedSceneId && draggedSceneId !== scene.id) {
            setDragOverSceneId(scene.id);
          }
        }}
        onDragLeave={() => {
          if (dragOverSceneId === scene.id) setDragOverSceneId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (draggedSceneId && draggedSceneId !== scene.id) {
            reorderScenesInBinder(draggedSceneId, scene.id);
          }
          setDraggedSceneId(null);
          setDragOverSceneId(null);
        }}
        onDragEnd={() => {
          setDraggedSceneId(null);
          setDragOverSceneId(null);
        }}
        onClick={() => selectScene(scene.id)}
        className={`group flex items-center justify-between gap-1.5 py-1.5 pr-2 rounded cursor-pointer transition-colors ${
          dragOverSceneId === scene.id ? 'border-t-2 border-canon-amber' : ''
        }`}
        style={{
          paddingLeft: `${10 + depth * 12}px`,
          backgroundColor: isActive ? 'var(--bg-canvas)' : 'transparent',
          boxShadow: isActive ? 'inset 2px 0 0 var(--ink-primary)' : 'none',
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripVertical
            className="w-3 h-3 opacity-0 group-hover:opacity-50 shrink-0 cursor-grab"
            style={{ color: 'var(--ink-muted)' }}
          />
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: povEntity?.color || '#71717A' }}
            title={`POV: ${povEntity?.name || 'Unknown'}`}
          />
          <FileText
            className="w-3 h-3 shrink-0 opacity-60"
            style={{ color: 'var(--ink-muted)' }}
          />
          <span
            className={`text-[12px] truncate ${isActive ? 'font-medium' : ''}`}
            style={{ color: 'var(--ink-primary)' }}
          >
            {scene.title}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasUnresolvedConflict && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-canon-crimson"
              title="Unresolved continuity conflict in this scene"
            />
          )}
          <span
            className="text-[10.5px] font-mono tabular-nums"
            style={{ color: 'var(--ink-muted)' }}
          >
            {scene.wordCount}
          </span>
        </div>
      </div>
    );
  };

  return (
    <aside
      className="h-full flex flex-col border-r shrink-0 select-none overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="px-3 py-2.5 border-b flex items-center justify-between"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
          Manuscript Binder
        </span>
        <span className="text-[10.5px] font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {totalWords.toLocaleString()} w
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-1.5 py-2 space-y-0.5">
        {binder.map((node) => renderNode(node, 0))}
      </div>

      <div
        className="px-3 py-2 border-t text-[10.5px] flex items-center justify-between"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
      >
        <span>Drag scenes to reorder</span>
        <span className="font-mono">{Object.keys(scenes).length} scenes</span>
      </div>
    </aside>
  );
};
