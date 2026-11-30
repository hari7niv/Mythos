import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { BinderNode } from '@/types/studio';

const DEPTH_PADDING = ['pl-2', 'pl-5', 'pl-8', 'pl-10'];

export const ManuscriptBinder: React.FC = () => {
  const {
    binder,
    scenes,
    conflicts,
    activeSceneId,
    selectedBinderNodeId,
    setSelectedBinderNodeId,
    selectScene,
    toggleBinderNode,
    toggleBinder,
    addBinderNode,
    renameBinderNode,
    duplicateBinderNode,
    moveBinderNode,
    reorderBinderNode,
    deleteBinderNode,
  } = useStudioStore();

  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [contextMenuNode, setContextMenuNode] = useState<BinderNode | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteNode, setConfirmDeleteNode] = useState<BinderNode | null>(null);
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  const [dragOverNodeId, setDragOverNodeId] = useState<string | null>(null);

  const addMenuRef = useRef<HTMLDivElement>(null);
  const nodeMenuRef = useRef<HTMLDivElement>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (editingNodeId) {
      setTimeout(() => editInputRef.current?.select(), 15);
    }
  }, [editingNodeId]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
      if (nodeMenuRef.current && !nodeMenuRef.current.contains(e.target as Node)) {
        setContextMenuNode(null);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  // Keyboard shortcuts: Cmd/Ctrl+Shift+N new chapter, F2 rename, Delete remove selected
  useEffect(() => {
    const findNode = (nodes: BinderNode[], id: string): BinderNode | null => {
      for (const n of nodes) {
        if (n.id === id) return n;
        if (n.children) {
          const found = findNode(n.children, id);
          if (found) return found;
        }
      }
      return null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const inText =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        addBinderNode('chapter');
        return;
      }

      if (inText) return;

      const binderFocused = sidebarRef.current?.contains(document.activeElement);
      if (!binderFocused || !selectedBinderNodeId) return;

      const node = findNode(binder, selectedBinderNodeId);
      if (!node) return;

      if (e.key === 'F2') {
        e.preventDefault();
        setEditingNodeId(node.id);
        setEditingTitle(node.title);
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        node.type !== 'front-matter' &&
        node.type !== 'back-matter'
      ) {
        e.preventDefault();
        setConfirmDeleteNode(node);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [binder, selectedBinderNodeId, addBinderNode]);

  const startRename = (node: BinderNode) => {
    setContextMenuNode(null);
    setEditingNodeId(node.id);
    setEditingTitle(node.title);
  };

  const commitRename = () => {
    if (editingNodeId && editingTitle.trim()) {
      renameBinderNode(editingNodeId, editingTitle.trim());
    }
    setEditingNodeId(null);
  };

  const countNodeIssues = (node: BinderNode): number => {
    const collectScenes = (n: BinderNode): string[] => {
      const ids: string[] = [];
      if (n.sceneId) ids.push(n.sceneId);
      if (n.children) n.children.forEach((ch) => ids.push(...collectScenes(ch)));
      return ids;
    };
    const sceneSet = new Set(collectScenes(node));
    return conflicts.filter(
      (c) =>
        sceneSet.has(c.sceneId) &&
        c.status === 'contradiction' &&
        !c.isMaybe
    ).length;
  };

  const renderNode = (node: BinderNode, depth = 0) => {
    const isFolder = node.type !== 'scene';
    const scene = node.sceneId ? scenes[node.sceneId] : undefined;
    const isActiveScene = Boolean(scene && scene.id === activeSceneId);
    const isSelected = selectedBinderNodeId === node.id || isActiveScene;
    const isEditing = editingNodeId === node.id;
    const isSpecialSection =
      node.type === 'front-matter' || node.type === 'back-matter';

    const hasConflict =
      scene &&
      conflicts.some(
        (c) =>
          c.sceneId === scene.id &&
          c.status === 'contradiction' &&
          !c.isMaybe
      );
    const chapterIssueCount =
      node.type === 'chapter' ? countNodeIssues(node) : 0;

    const padClass = DEPTH_PADDING[Math.min(depth, DEPTH_PADDING.length - 1)];
    const displayTitle =
      node.type === 'chapter' && node.chapterNumber
        ? node.title.startsWith(`Chapter ${node.chapterNumber}`)
          ? node.title
          : `${node.chapterNumber}. ${node.title}`
        : node.title;

    return (
      <div
        key={node.id}
        draggable={!isSpecialSection && !isEditing}
        onDragStart={(e) => {
          e.stopPropagation();
          setDraggedNodeId(node.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (draggedNodeId && draggedNodeId !== node.id) {
            setDragOverNodeId(node.id);
          }
        }}
        onDragLeave={(e) => {
          e.stopPropagation();
          if (dragOverNodeId === node.id) setDragOverNodeId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (draggedNodeId && draggedNodeId !== node.id) {
            reorderBinderNode(draggedNodeId, node.id);
          }
          setDraggedNodeId(null);
          setDragOverNodeId(null);
        }}
        onDragEnd={() => {
          setDraggedNodeId(null);
          setDragOverNodeId(null);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setSelectedBinderNodeId(node.id);
          setContextMenuNode(node);
        }}
        className={`relative ${
          dragOverNodeId === node.id ? 'border-t-2 border-accent' : ''
        }`}
      >
        <div
          className={`group flex items-center justify-between gap-1 py-1 pr-1.5 ${padClass} rounded-control transition-colors duration-ui ${
            isActiveScene
              ? 'bg-bg text-text font-medium'
              : isSelected
                ? 'bg-bg/70 text-text'
                : 'text-text-muted hover:text-text hover:bg-bg/60'
          }`}
        >
          {isEditing ? (
            <input
              ref={editInputRef}
              type="text"
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setEditingNodeId(null);
              }}
              className="w-full px-1.5 py-0.5 rounded-control border border-accent bg-bg text-xs text-text outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setSelectedBinderNodeId(node.id);
                if (isFolder) {
                  toggleBinderNode(node.id);
                } else if (scene) {
                  selectScene(scene.id);
                }
              }}
              onDoubleClick={() => startRename(node)}
              className="flex-1 flex items-center gap-1.5 min-w-0 text-left py-0.5"
            >
              {isFolder && (
                <span className="shrink-0">
                  {node.isExpanded ? (
                    <ChevronDown className="w-4 h-4" strokeWidth={1.5} />
                  ) : (
                    <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
                  )}
                </span>
              )}
              <span
                className={`text-xs truncate ${
                  node.type === 'part' ? 'font-semibold text-text' : ''
                }`}
              >
                {displayTitle}
              </span>
              {hasConflict && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-danger shrink-0"
                  title="Continuity issue in this scene"
                />
              )}
              {chapterIssueCount > 0 && (
                <span
                  className="px-1.5 py-0.5 rounded-control bg-surface text-xs font-medium text-danger tabular-nums shrink-0"
                  title={`${chapterIssueCount} continuity ${chapterIssueCount === 1 ? 'issue' : 'issues'}`}
                >
                  {chapterIssueCount}
                </span>
              )}
            </button>
          )}

          {!isEditing && (
            <div className="flex items-center gap-1 shrink-0">
              {scene && (
                <span className="text-xs text-text-muted tabular-nums opacity-0 group-hover:opacity-100 transition-opacity duration-ui">
                  {scene.wordCount}
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedBinderNodeId(node.id);
                  setContextMenuNode((cur) => (cur?.id === node.id ? null : node));
                }}
                aria-label={`Options for ${node.title}`}
                className="p-0.5 rounded-control opacity-0 group-hover:opacity-100 focus:opacity-100 text-text-muted hover:text-text transition-opacity duration-ui"
              >
                <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          )}
        </div>

        {/* Context / "..." Menu */}
        {contextMenuNode?.id === node.id && (
          <div
            ref={nodeMenuRef}
            role="menu"
            className="absolute right-2 top-8 w-44 rounded-surface border border-border bg-bg shadow-float p-1 z-40 text-xs"
          >
            <button
              type="button"
              onClick={() => startRename(node)}
              className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
            >
              Rename
            </button>
            <button
              type="button"
              onClick={() => {
                setContextMenuNode(null);
                addBinderNode(node.type === 'part' ? 'chapter' : 'scene', node.id);
              }}
              className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
            >
              {node.type === 'part' ? 'Add chapter inside' : 'Add scene below'}
            </button>
            {node.type === 'chapter' && (
              <button
                type="button"
                onClick={() => {
                  setContextMenuNode(null);
                  addBinderNode('chapter', node.id);
                }}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
              >
                Add chapter below
              </button>
            )}
            {!isSpecialSection && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setContextMenuNode(null);
                    duplicateBinderNode(node.id);
                  }}
                  className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setContextMenuNode(null);
                    moveBinderNode(node.id, 'up');
                  }}
                  className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
                >
                  Move up
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setContextMenuNode(null);
                    moveBinderNode(node.id, 'down');
                  }}
                  className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
                >
                  Move down
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  type="button"
                  onClick={() => {
                    setContextMenuNode(null);
                    setConfirmDeleteNode(node);
                  }}
                  className="w-full text-left px-3 py-1.5 rounded-control text-danger hover:bg-surface"
                >
                  Delete
                </button>
              </>
            )}
          </div>
        )}

        {isFolder && node.isExpanded && node.children && (
          <div className="space-y-0.5">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      ref={sidebarRef}
      tabIndex={-1}
      className="h-full flex flex-col border-r border-border bg-surface select-none overflow-hidden outline-none"
    >
      <div className="h-10 px-3 flex items-center justify-between shrink-0">
        <span className="text-sm font-semibold text-text">Chapters</span>

        <div className="flex items-center gap-0.5 relative" ref={addMenuRef}>
          <button
            type="button"
            onClick={() => setAddMenuOpen((o) => !o)}
            title="Add part, chapter, or scene"
            aria-label="Add structure item"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-bg/60 transition-colors duration-ui"
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={toggleBinder}
            title="Hide chapters sidebar"
            aria-label="Hide chapters sidebar"
            className="p-1.5 rounded-control text-text-muted hover:text-text hover:bg-bg/60 transition-colors duration-ui"
          >
            <PanelLeftClose className="w-4 h-4" strokeWidth={1.5} />
          </button>

          {addMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-9 w-40 rounded-surface border border-border bg-bg shadow-float p-1 z-40 text-xs"
            >
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  addBinderNode('part');
                }}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
              >
                New part
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  addBinderNode('chapter');
                }}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
              >
                New chapter
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  addBinderNode('scene');
                }}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface"
              >
                New scene
              </button>
            </div>
          )}
        </div>
      </div>

      {binder.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-4 text-center gap-2">
          <p className="text-xs text-text-muted">No chapters yet.</p>
          <button
            type="button"
            onClick={() => addBinderNode('chapter')}
            className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90"
          >
            Add chapter
          </button>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-2 pb-4 space-y-0.5">
          {binder.map((node) => renderNode(node, 0))}
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteNode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setConfirmDeleteNode(null)}
        >
          <div
            role="dialog"
            aria-label="Delete item"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-surface border border-border bg-bg shadow-float p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-text">
              Delete “{confirmDeleteNode.title}”?
            </h2>
            <p className="text-sm text-text-muted">
              This removes it from your manuscript. You can undo for 10 seconds.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteNode(null)}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = confirmDeleteNode.id;
                  setConfirmDeleteNode(null);
                  deleteBinderNode(id);
                }}
                className="px-3.5 py-1.5 rounded-control bg-danger text-bg text-xs font-medium hover:opacity-90"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
