import { create } from 'zustand';
import { SAMPLE_PROJECT } from '@/data/sampleManuscript';
import { loreBridge } from '@/services/loreBridge';
import type {
  BinderNode,
  CanonConflict,
  CausalLink,
  EditorDisplayMode,
  EntityRecord,
  LoreQAEntry,
  RelationshipEdge,
  SceneItem,
  ThemeMode,
  ViewTab,
  WorldEventBeat,
} from '@/types/studio';

interface StudioState {
  // Navigation & UI Chrome
  activeTab: ViewTab;
  theme: ThemeMode;
  editorMode: EditorDisplayMode;
  focusMode: boolean;
  binderOpen: boolean;
  loreDrawerOpen: boolean;
  commandPaletteOpen: boolean;
  binderWidth: number;
  loreDrawerWidth: number;

  // Global Temporal Scrubber (1..totalChapters)
  scrubChapter: number;

  // Project Data
  bookTitle: string;
  authorName: string;
  totalChapters: number;
  binder: BinderNode[];
  scenes: Record<string, SceneItem>;
  entities: Record<string, EntityRecord>;
  relationships: RelationshipEdge[];
  conflicts: CanonConflict[];
  causalLinks: CausalLink[];
  worldEvents: WorldEventBeat[];
  loreHistory: LoreQAEntry[];

  // Active Selections & Navigation Targets
  activeSceneId: string;
  selectedDossierEntityId: string | null;
  dossierSubTab: 'profile' | 'ask-ai';
  highlightedParagraph: { sceneId: string; paragraphIndex: number; nonce: number } | null;
  highlightConflictWord: { sceneId: string; word: string; nonce: number } | null;
  relationNodePositions: Record<string, { x: number; y: number }>;
  lastSavedAt: string;
  isSaving: boolean;

  // Actions
  setActiveTab: (tab: ViewTab) => void;
  toggleTheme: () => void;
  setEditorMode: (mode: EditorDisplayMode) => void;
  toggleFocusMode: () => void;
  toggleBinder: () => void;
  toggleLoreDrawer: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setBinderWidth: (w: number) => void;
  setLoreDrawerWidth: (w: number) => void;
  setScrubChapter: (ch: number) => void;
  toggleBinderNode: (nodeId: string) => void;

  // Scene & Editor Actions
  selectScene: (sceneId: string) => void;
  jumpToCitation: (sceneId: string, paragraphIndex: number) => void;
  updateSceneContent: (sceneId: string, html: string) => void;
  fixSpellingIssue: (sceneId: string, issueId: string) => void;
  reorderScenesInBinder: (draggedSceneId: string, targetSceneId: string) => void;
  reorderScenesTimeline: (draggedSceneId: string, targetSceneId: string) => void;

  // Canon & Conflict Actions
  resolveConflictUpdateCanon: (conflictId: string) => Promise<void>;
  resolveConflictFixText: (conflictId: string) => Promise<void>;
  resolveConflictDisguise: (conflictId: string) => Promise<void>;

  // Dossier & Lore AI Actions
  openEntityDossier: (entityId: string, subTab?: 'profile' | 'ask-ai') => void;
  closeEntityDossier: () => void;
  setDossierSubTab: (tab: 'profile' | 'ask-ai') => void;
  setRelationNodePosition: (entityId: string, pos: { x: number; y: number }) => void;
  askLore: (query: string, characterId?: string) => Promise<void>;
}

function countWordsFromHtml(html: string): number {
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return 0;
  return plain.split(' ').length;
}

export const useStudioStore = create<StudioState>((set, get) => ({
  activeTab: 'write',
  theme: 'paper',
  editorMode: 'draft',
  focusMode: false,
  binderOpen: true,
  loreDrawerOpen: true,
  commandPaletteOpen: false,
  binderWidth: 230,
  loreDrawerWidth: 340,

  scrubChapter: 12,

  bookTitle: SAMPLE_PROJECT.bookTitle,
  authorName: SAMPLE_PROJECT.authorName,
  totalChapters: SAMPLE_PROJECT.totalChapters,
  binder: SAMPLE_PROJECT.binder,
  scenes: SAMPLE_PROJECT.scenes,
  entities: SAMPLE_PROJECT.entities,
  relationships: SAMPLE_PROJECT.relationships,
  conflicts: SAMPLE_PROJECT.conflicts,
  causalLinks: SAMPLE_PROJECT.causalLinks,
  worldEvents: SAMPLE_PROJECT.worldEvents,
  loreHistory: SAMPLE_PROJECT.loreHistory,

  // Start on Chapter 12 so the eye-color conflict & margin card are immediately visible
  activeSceneId: 'scene-12',
  selectedDossierEntityId: null,
  dossierSubTab: 'profile',
  highlightedParagraph: null,
  highlightConflictWord: null,
  relationNodePositions: {
    elena: { x: 420, y: 260 },
    marcus: { x: 740, y: 200 },
    vane: { x: 420, y: 490 },
    corvus: { x: 760, y: 440 },
    sera: { x: 120, y: 230 },
    king: { x: 140, y: 470 },
  },
  lastSavedAt: 'Saved locally',
  isSaving: false,

  setActiveTab: (tab) => set({ activeTab: tab }),

  toggleTheme: () =>
    set((s) => ({ theme: s.theme === 'paper' ? 'matte' : 'paper' })),

  setEditorMode: (mode) => set({ editorMode: mode }),

  toggleFocusMode: () =>
    set((s) => ({
      focusMode: !s.focusMode,
    })),

  toggleBinder: () => set((s) => ({ binderOpen: !s.binderOpen })),
  toggleLoreDrawer: () => set((s) => ({ loreDrawerOpen: !s.loreDrawerOpen })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setBinderWidth: (w) => set({ binderWidth: Math.max(190, Math.min(340, w)) }),
  setLoreDrawerWidth: (w) => set({ loreDrawerWidth: Math.max(280, Math.min(460, w)) }),

  setScrubChapter: (ch) =>
    set((s) => ({
      scrubChapter: Math.max(1, Math.min(s.totalChapters, ch)),
    })),

  toggleBinderNode: (nodeId) =>
    set((s) => {
      const toggleRecursive = (nodes: BinderNode[]): BinderNode[] =>
        nodes.map((node) => {
          if (node.id === nodeId) {
            return { ...node, isExpanded: !node.isExpanded };
          }
          if (node.children) {
            return { ...node, children: toggleRecursive(node.children) };
          }
          return node;
        });
      return { binder: toggleRecursive(s.binder) };
    }),

  selectScene: (sceneId) => {
    const scene = get().scenes[sceneId];
    if (!scene) return;
    set({
      activeSceneId: sceneId,
      scrubChapter: scene.chapterNumber > 0 ? scene.chapterNumber : get().scrubChapter,
    });
  },

  jumpToCitation: (sceneId, paragraphIndex) => {
    const scene = get().scenes[sceneId];
    if (!scene) return;
    set({
      activeTab: 'write',
      activeSceneId: sceneId,
      scrubChapter: scene.chapterNumber > 0 ? scene.chapterNumber : get().scrubChapter,
      highlightedParagraph: {
        sceneId,
        paragraphIndex,
        nonce: Date.now(),
      },
    });
  },

  updateSceneContent: (sceneId, html) => {
    const scene = get().scenes[sceneId];
    if (!scene) return;
    const wordCount = countWordsFromHtml(html);
    const updatedScene: SceneItem = {
      ...scene,
      contentHtml: html,
      wordCount,
    };

    set((s) => ({
      scenes: { ...s.scenes, [sceneId]: updatedScene },
      isSaving: true,
    }));

    loreBridge.saveScene(updatedScene).then(() => {
      set({ isSaving: false, lastSavedAt: 'Saved locally' });
    });
  },

  fixSpellingIssue: (sceneId, issueId) => {
    const scene = get().scenes[sceneId];
    if (!scene) return;
    const issue = scene.spellingIssues.find((i) => i.id === issueId);
    if (!issue) return;

    const escaped = issue.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    const nextHtml = scene.contentHtml.replace(regex, issue.suggestion);

    const updatedScene: SceneItem = {
      ...scene,
      contentHtml: nextHtml,
      wordCount: countWordsFromHtml(nextHtml),
      spellingIssues: scene.spellingIssues.filter((i) => i.id !== issueId),
    };

    set((s) => ({
      scenes: { ...s.scenes, [sceneId]: updatedScene },
    }));
    loreBridge.saveScene(updatedScene);
  },

  reorderScenesInBinder: (draggedSceneId, targetSceneId) => {
    if (draggedSceneId === targetSceneId) return;
    get().reorderScenesTimeline(draggedSceneId, targetSceneId);
  },

  reorderScenesTimeline: (draggedSceneId, targetSceneId) => {
    if (draggedSceneId === targetSceneId) return;
    const scenesMap = { ...get().scenes };
    const ordered = Object.values(scenesMap).sort(
      (a, b) => a.sequenceIndex - b.sequenceIndex
    );

    const fromIdx = ordered.findIndex((s) => s.id === draggedSceneId);
    const toIdx = ordered.findIndex((s) => s.id === targetSceneId);
    if (fromIdx === -1 || toIdx === -1) return;

    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);

    ordered.forEach((scene, idx) => {
      scenesMap[scene.id] = {
        ...scene,
        sequenceIndex: idx,
      };
    });

    set({ scenes: scenesMap });
  },

  resolveConflictUpdateCanon: async (conflictId) => {
    const state = get();
    const conflict = state.conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;

    const entity = state.entities[conflict.entityId];
    if (!entity) return;

    const updatedChanges = entity.traitChanges.map((tc) =>
      tc.sceneId === conflict.sceneId && tc.attribute === conflict.attribute
        ? { ...tc, newValue: conflict.proposedValue, verified: true, reason: `Author confirmed canon shift from Ch. ${conflict.chapterNumber}.` }
        : tc
    );

    const hasExisting = updatedChanges.some(
      (tc) => tc.sceneId === conflict.sceneId && tc.attribute === conflict.attribute
    );
    if (!hasExisting) {
      updatedChanges.push({
        chapterNumber: conflict.chapterNumber,
        attribute: conflict.attribute,
        previousValue: conflict.establishedValue,
        newValue: conflict.proposedValue,
        sceneId: conflict.sceneId,
        paragraphIndex: conflict.paragraphIndex,
        reason: `Author confirmed canon shift from Ch. ${conflict.chapterNumber}.`,
        verified: true,
      });
    }

    set({
      conflicts: state.conflicts.map((c) =>
        c.id === conflictId
          ? {
              ...c,
              status: 'resolved',
              note: `Canon updated: ${conflict.proposedValue} active from Ch. ${conflict.chapterNumber} onward (${conflict.establishedValue} preserved Ch. ${conflict.establishedFromChapter}–${conflict.establishedUntilChapter}).`,
            }
          : c
      ),
      entities: {
        ...state.entities,
        [entity.id]: {
          ...entity,
          traitChanges: updatedChanges,
        },
      },
    });

    await loreBridge.updateCanonState({
      entityId: conflict.entityId,
      attribute: conflict.attribute,
      newValue: conflict.proposedValue,
      fromChapter: conflict.chapterNumber,
      sceneId: conflict.sceneId,
      paragraphIndex: conflict.paragraphIndex,
    });
    await loreBridge.resolveConflict({ conflictId, resolution: 'update-canon' });
  },

  resolveConflictFixText: async (conflictId) => {
    const state = get();
    const conflict = state.conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;

    set({
      highlightConflictWord: {
        sceneId: conflict.sceneId,
        word: conflict.conflictingText,
        nonce: Date.now(),
      },
      highlightedParagraph: {
        sceneId: conflict.sceneId,
        paragraphIndex: conflict.paragraphIndex,
        nonce: Date.now(),
      },
    });

    await loreBridge.resolveConflict({ conflictId, resolution: 'fix-text' });
  },

  resolveConflictDisguise: async (conflictId) => {
    const state = get();
    const conflict = state.conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;

    set({
      conflicts: state.conflicts.map((c) =>
        c.id === conflictId
          ? {
              ...c,
              status: 'disguise',
              note: `Marked as intentional in-universe disguise/lie. True canon remains ${conflict.establishedValue}.`,
            }
          : c
      ),
    });

    await loreBridge.resolveConflict({ conflictId, resolution: 'disguise' });
  },

  openEntityDossier: (entityId, subTab = 'profile') =>
    set({
      selectedDossierEntityId: entityId,
      dossierSubTab: subTab,
    }),

  closeEntityDossier: () => set({ selectedDossierEntityId: null }),

  setDossierSubTab: (tab) => set({ dossierSubTab: tab }),

  setRelationNodePosition: (entityId, pos) =>
    set((s) => ({
      relationNodePositions: {
        ...s.relationNodePositions,
        [entityId]: pos,
      },
    })),

  askLore: async (query, characterId) => {
    const state = get();
    const activeScene = state.scenes[state.activeSceneId];
    const entry = await loreBridge.askLore(
      query,
      {
        maxChapter: state.scrubChapter,
        activeSceneId: state.activeSceneId,
        castIds: activeScene?.castIds || [],
        characterId,
      },
      {
        scenes: state.scenes,
        entities: state.entities,
      }
    );

    set((s) => ({
      loreHistory: [entry, ...s.loreHistory],
    }));
  },
}));
