import { create } from 'zustand';
import { SAMPLE_PROJECT } from '@/data/sampleManuscript';
import { bookStorageBridge } from '@/services/bookStorageBridge';
import { jobsBridge } from '@/services/jobsBridge';
import { loreBridge } from '@/services/loreBridge';
import { seriesBridge } from '@/services/seriesBridge';
import { storyTimeBridge } from '@/services/storyTimeBridge';
import { timelineGraphBridge } from '@/services/timelineGraphBridge';
import { writingBridge } from '@/services/writingBridge';
import type {
  AnalysisMode,
  AppScreen,
  BinderNode,
  BinderSectionType,
  BookIntegrityReport,
  BookMeta,
  BookPrecisionFeedback,
  BookRecord,
  CanonConflict,
  CausalLink,
  CommitImportInput,
  CoverVariant,
  CreateBookInput,
  EditorDisplayMode,
  EntityRecord,
  ExportFormat,
  GlobalSettings,
  IntentionalReason,
  LoreQAEntry,
  ProjectDeltaPayload,
  RelationshipEdge,
  SceneItem,
  SceneTimeMode,
  SeriesRecord,
  SpellGrammarSettings,
  SpellingIssue,
  StoryTimeAnchor,
  ThemeMode,
  TimelineFilterState,
  TypographySettings,
  ViewTab,
  WorldEventBeat,
} from '@/types/studio';

const DEFAULT_TYPOGRAPHY: TypographySettings = {
  fontFamily: 'newsreader',
  fontSize: 18,
  lineHeight: 1.7,
  paragraphSpacing: 1.15,
  textAlign: 'left',
  firstLineIndent: false,
  editorWidth: 'medium',
};

const DEFAULT_TIMELINE_FILTERS: TimelineFilterState = {
  characterIds: [],
  matchMode: 'any',
  chapterFrom: 1,
  chapterTo: 99,
  locationId: '',
  povOnly: false,
  hideNonMatching: true,
  orderMode: 'story',
};

interface UndoBookDeleteState {
  book: BookRecord;
  timerId: number;
}

interface UndoStructureDeleteState {
  label: string;
  binder: BinderNode[];
  scenes: Record<string, SceneItem>;
  entities: Record<string, EntityRecord>;
  conflicts: CanonConflict[];
  causalLinks: CausalLink[];
  activeSceneId: string;
  timerId: number;
}

interface StudioState {
  // Top-level screen & Library
  screen: AppScreen;
  books: BookMeta[];
  series: SeriesRecord[];
  precisionFeedback: BookPrecisionFeedback | null;
  currentBookId: string | null;
  currentBookGenre?: string;
  currentBookCover: CoverVariant;
  currentBookCreatedAt: string;
  currentBookUpdatedAt: string;
  lastOpenedBookId: string | null;
  libraryLoading: boolean;
  libraryError: string | null;
  deletedBookUndo: UndoBookDeleteState | null;
  deletedStructureUndo: UndoStructureDeleteState | null;

  // Navigation & UI Chrome
  activeTab: ViewTab;
  theme: ThemeMode;
  globalSettings: GlobalSettings;
  bookTypographyOverride: TypographySettings | null;
  bookThemeOverride: ThemeMode | null;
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
  streamingAskStory: {
    queryId: string;
    query: string;
    characterId?: string;
    text: string;
  } | null;
  timelineFilters: TimelineFilterState;
  projectDeltaNonce: number;

  // Active Selections & Navigation Targets
  activeSceneId: string;
  selectedBinderNodeId: string | null;
  selectedDossierEntityId: string | null;
  dossierSubTab: 'profile' | 'ask-ai';
  highlightedParagraph: { sceneId: string; paragraphIndex: number; nonce: number } | null;
  highlightConflictWord: { sceneId: string; word: string; nonce: number } | null;
  relationNodePositions: Record<string, { x: number; y: number }>;
  lastSavedAt: string;
  isSaving: boolean;
  corruptBookReport: BookIntegrityReport | null;
  scanPromptBookId: string | null;

  // Library Actions
  initLibrary: () => Promise<void>;
  openBook: (bookId: string) => Promise<void>;
  dismissCorruptBookReport: () => void;
  openScanModalForBook: (bookId: string) => void;
  dismissScanPrompt: () => void;
  restoreBookFromBackup: (bookId: string, filename: string) => Promise<boolean>;
  importBookPackage: () => Promise<{ canceled?: boolean; error?: string }>;
  returnToLibrary: () => Promise<void>;
  createBook: (input: CreateBookInput) => Promise<void>;
  commitImportedBook: (input: CommitImportInput, jobId?: string) => Promise<void>;
  renameBook: (bookId: string, newTitle: string) => Promise<void>;
  duplicateBook: (bookId: string) => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;
  undoDeleteBook: () => Promise<void>;
  exportBook: (bookId: string, format: ExportFormat) => Promise<void>;
  openSampleBook: () => Promise<void>;
  flushSave: () => Promise<void>;

  // Navigation & UI Actions
  setActiveTab: (tab: ViewTab) => void;
  toggleTheme: () => void;
  setThemeMode: (mode: ThemeMode, scope?: 'global' | 'book') => void;
  updateTypography: (patch: Partial<TypographySettings>, scope?: 'global' | 'book') => void;
  setUseBookTypography: (useForBookOnly: boolean) => void;
  updateSpellGrammarSettings: (patch: Partial<SpellGrammarSettings>) => Promise<void>;
  setAnalysisMode: (mode: AnalysisMode) => Promise<void>;
  setEditorMode: (mode: EditorDisplayMode) => void;
  toggleFocusMode: () => void;
  toggleBinder: () => void;
  toggleLoreDrawer: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setBinderWidth: (w: number) => void;
  setLoreDrawerWidth: (w: number) => void;
  setScrubChapter: (ch: number) => void;
  toggleBinderNode: (nodeId: string) => void;
  setSelectedBinderNodeId: (nodeId: string | null) => void;

  // Structure Editing Actions
  addBinderNode: (kind: 'part' | 'chapter' | 'scene', afterNodeId?: string | null) => void;
  renameBinderNode: (nodeId: string, newTitle: string) => void;
  duplicateBinderNode: (nodeId: string) => void;
  moveBinderNode: (nodeId: string, direction: 'up' | 'down') => void;
  reorderBinderNode: (draggedNodeId: string, targetNodeId: string) => void;
  deleteBinderNode: (nodeId: string) => void;
  undoDeleteBinderNode: () => void;

  // Timeline Filtering & Events Actions
  setTimelineFilters: (patch: Partial<TimelineFilterState>) => void;
  clearTimelineFilters: () => void;
  addTimelineEvent: (input: {
    chapterNumber: number;
    title: string;
    summary: string;
    track?: string;
    sceneId?: string;
    locationId?: string | null;
    participantIds?: string[];
  }) => Promise<void>;
  updateTimelineEvent: (
    eventId: string,
    patch: {
      chapterNumber?: number;
      title?: string;
      summary?: string;
      track?: string;
      sceneId?: string | null;
    }
  ) => Promise<void>;
  reorderTimelineEvents: (draggedId: string, targetId: string) => Promise<void>;
  applyProjectDelta: (delta: ProjectDeltaPayload) => void;

  // Scene & Editor Actions
  selectScene: (sceneId: string) => void;
  placeSceneTime: (
    sceneId: string,
    mode: SceneTimeMode,
    anchor?: StoryTimeAnchor
  ) => Promise<void>;
  jumpToCitation: (sceneId: string, paragraphIndex: number) => void;
  updateSceneContent: (sceneId: string, html: string) => void;
  fixSpellingIssue: (
    sceneId: string,
    issueId: string,
    chosenSuggestion?: string
  ) => void;
  setSceneWritingIssues: (
    bookId: string,
    sceneId: string,
    issues: SpellingIssue[]
  ) => void;
  addWordToDictionary: (
    sceneId: string,
    issueId: string,
    word: string
  ) => Promise<void>;
  ignoreWritingIssue: (
    sceneId: string,
    issueId: string,
    word: string,
    rule?: string
  ) => Promise<void>;
  reorderScenesInBinder: (draggedSceneId: string, targetSceneId: string) => void;
  reorderScenesTimeline: (draggedSceneId: string, targetSceneId: string) => void;

  // Canon & Conflict Actions
  setConflicts: (bookId: string, issues: CanonConflict[]) => void;
  refreshPrecisionFeedback: () => Promise<void>;
  resolveConflictUpdateCanon: (conflictId: string) => Promise<void>;
  resolveConflictFixText: (conflictId: string) => Promise<void>;
  resolveConflictDisguise: (conflictId: string) => Promise<void>;
  resolveConflictIntentional: (
    conflictId: string,
    reason: IntentionalReason
  ) => Promise<void>;
  resolveConflictIgnore: (conflictId: string) => Promise<void>;
  resolveConflictDismissMaybe: (conflictId: string) => Promise<void>;

  // Series Actions
  createSeries: (input: {
    name: string;
    description?: string;
    bookIds?: string[];
  }) => Promise<SeriesRecord | null>;
  assignBookToSeries: (
    bookId: string,
    seriesId: string | null,
    order?: number
  ) => Promise<void>;
  deleteSeries: (seriesId: string) => Promise<void>;
  reorderSeriesBook: (
    seriesId: string,
    bookId: string,
    direction: 'up' | 'down'
  ) => Promise<void>;

  // Dossier & Lore AI Actions
  openEntityDossier: (entityId: string, subTab?: 'profile' | 'ask-ai') => void;
  closeEntityDossier: () => void;
  setDossierSubTab: (tab: 'profile' | 'ask-ai') => void;
  setRelationNodePosition: (entityId: string, pos: { x: number; y: number }) => void;
  askLore: (query: string, characterId?: string) => Promise<void>;
}

let autosaveTimer: number | null = null;

function countWordsFromHtml(html: string): number {
  const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return 0;
  return plain.split(' ').length;
}

function collectExpandedIds(nodes: BinderNode[]): string[] {
  const ids: string[] = [];
  for (const n of nodes) {
    if (n.isExpanded) ids.push(n.id);
    if (n.children) ids.push(...collectExpandedIds(n.children));
  }
  return ids;
}

function applyExpandedIds(nodes: BinderNode[], expandedSet: Set<string>): BinderNode[] {
  return nodes.map((n) => ({
    ...n,
    isExpanded: n.type === 'scene' ? n.isExpanded : expandedSet.has(n.id),
    children: n.children ? applyExpandedIds(n.children, expandedSet) : undefined,
  }));
}

function findNodeLocation(
  nodes: BinderNode[],
  nodeId: string,
  parent: BinderNode | null = null
): { parent: BinderNode | null; list: BinderNode[]; index: number; node: BinderNode } | null {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.id === nodeId) {
      return { parent, list: nodes, index: i, node };
    }
    if (node.children) {
      const found = findNodeLocation(node.children, nodeId, node);
      if (found) return found;
    }
  }
  return null;
}

function cloneBinder(nodes: BinderNode[]): BinderNode[] {
  return JSON.parse(JSON.stringify(nodes)) as BinderNode[];
}

function collectSceneIdsFromNode(node: BinderNode): string[] {
  const ids: string[] = [];
  if (node.sceneId) ids.push(node.sceneId);
  if (node.children) {
    for (const child of node.children) {
      ids.push(...collectSceneIdsFromNode(child));
    }
  }
  return ids;
}

function reconcileBookStructure(
  rawBinder: BinderNode[],
  rawScenes: Record<string, SceneItem>,
  rawEntities: Record<string, EntityRecord>,
  rawConflicts: CanonConflict[],
  rawCausalLinks: CausalLink[]
): {
  binder: BinderNode[];
  scenes: Record<string, SceneItem>;
  entities: Record<string, EntityRecord>;
  conflicts: CanonConflict[];
  causalLinks: CausalLink[];
  totalChapters: number;
} {
  const binder = cloneBinder(rawBinder);
  const scenes: Record<string, SceneItem> = { ...rawScenes };
  let chapterCounter = 0;
  let seqCounter = 0;
  const activeSceneIds = new Set<string>();

  const walk = (nodes: BinderNode[], currentChapter: number, currentParentId: string, sectionKind: BinderSectionType | null) => {
    for (const node of nodes) {
      if (node.type === 'front-matter') {
        if (node.children) walk(node.children, 0, node.id, 'front-matter');
      } else if (node.type === 'back-matter') {
        if (node.children) walk(node.children, chapterCounter + 1, node.id, 'back-matter');
      } else if (node.type === 'part') {
        if (node.children) walk(node.children, currentChapter, node.id, 'part');
      } else if (node.type === 'chapter') {
        chapterCounter += 1;
        node.chapterNumber = chapterCounter;
        if (node.children) walk(node.children, chapterCounter, node.id, 'chapter');
      } else if (node.type === 'scene' && node.sceneId) {
        const sc = scenes[node.sceneId];
        if (sc) {
          activeSceneIds.add(sc.id);
          const resolvedChapter =
            sectionKind === 'front-matter'
              ? 0
              : sectionKind === 'back-matter'
                ? Math.max(1, chapterCounter + 1)
                : currentChapter > 0
                  ? currentChapter
                  : 1;
          scenes[sc.id] = {
            ...sc,
            parentId: currentParentId,
            chapterNumber: resolvedChapter,
            sequenceIndex: seqCounter++,
          };
          node.title = scenes[sc.id].title;
        }
      }
    }
  };

  walk(binder, 0, 'root', null);

  // Remove orphaned scenes not in binder
  for (const sid of Object.keys(scenes)) {
    if (!activeSceneIds.has(sid)) {
      delete scenes[sid];
    }
  }

  // Reconcile entity appearances & trait changes (no orphan scenes, updated chapter numbers)
  const entities: Record<string, EntityRecord> = {};
  for (const [eid, ent] of Object.entries(rawEntities)) {
    entities[eid] = {
      ...ent,
      appearances: ent.appearances
        .filter((a) => activeSceneIds.has(a.sceneId))
        .map((a) => ({
          ...a,
          chapterNumber: scenes[a.sceneId]?.chapterNumber ?? a.chapterNumber,
          sceneTitle: scenes[a.sceneId]?.title ?? a.sceneTitle,
        })),
      traitChanges: ent.traitChanges
        .filter((tc) => activeSceneIds.has(tc.sceneId))
        .map((tc) => ({
          ...tc,
          chapterNumber: scenes[tc.sceneId]?.chapterNumber ?? tc.chapterNumber,
        })),
    };
  }

  const conflicts = rawConflicts
    .filter((c) => activeSceneIds.has(c.sceneId))
    .map((c) => ({
      ...c,
      chapterNumber: scenes[c.sceneId]?.chapterNumber ?? c.chapterNumber,
    }));

  const causalLinks = rawCausalLinks.filter(
    (cl) => activeSceneIds.has(cl.setupSceneId) && activeSceneIds.has(cl.payoffSceneId)
  );

  return {
    binder,
    scenes,
    entities,
    conflicts,
    causalLinks,
    totalChapters: Math.max(1, chapterCounter),
  };
}

function buildCurrentBookRecord(state: StudioState): BookRecord | null {
  if (!state.currentBookId) return null;
  return {
    id: state.currentBookId,
    bookTitle: state.bookTitle,
    authorName: state.authorName,
    genre: state.currentBookGenre,
    coverVariant: state.currentBookCover,
    createdAt: state.currentBookCreatedAt,
    updatedAt: new Date().toISOString(),
    totalChapters: state.totalChapters,
    binder: state.binder,
    scenes: state.scenes,
    entities: state.entities,
    relationships: state.relationships,
    conflicts: state.conflicts,
    causalLinks: state.causalLinks,
    worldEvents: state.worldEvents,
    loreHistory: state.loreHistory,
    activeSceneId: state.activeSceneId,
    expandedNodeIds: collectExpandedIds(state.binder),
    typographyOverride: state.bookTypographyOverride,
    themeOverride: state.bookThemeOverride,
    timelineFilters: state.timelineFilters,
  };
}

function syncTimelineFiltersToHash(bookId: string | null, filters: TimelineFilterState) {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams();
    if (bookId) params.set('book', bookId);
    if (filters.characterIds.length > 0) params.set('chars', filters.characterIds.join(','));
    if (filters.matchMode !== 'any') params.set('match', filters.matchMode);
    if (filters.chapterFrom > 1) params.set('from', String(filters.chapterFrom));
    if (filters.chapterTo < 99) params.set('to', String(filters.chapterTo));
    if (filters.locationId) params.set('loc', filters.locationId);
    if (filters.povOnly) params.set('pov', '1');
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `#${qs}` : '#');
  } catch {
    // Safe fallback in restricted environments
  }
}

export const useStudioStore = create<StudioState>((set, get) => {
  const scheduleAutosave = () => {
    if (!get().currentBookId) return;
    set({ isSaving: true });
    if (autosaveTimer !== null) {
      window.clearTimeout(autosaveTimer);
    }
    autosaveTimer = window.setTimeout(async () => {
      autosaveTimer = null;
      await get().flushSave();
    }, 800);
  };

  return {
    screen: 'library',
    books: [],
    series: [],
    precisionFeedback: null,
    currentBookId: null,
    currentBookGenre: undefined,
    currentBookCover: 'slate',
    currentBookCreatedAt: new Date().toISOString(),
    currentBookUpdatedAt: new Date().toISOString(),
    lastOpenedBookId: null,
    libraryLoading: true,
    libraryError: null,
    deletedBookUndo: null,
    deletedStructureUndo: null,

    activeTab: 'write',
    theme: 'paper',
    globalSettings: {
      theme: 'paper',
      typography: DEFAULT_TYPOGRAPHY,
    },
    bookTypographyOverride: null,
    bookThemeOverride: null,
    editorMode: 'draft',
    focusMode: false,
    binderOpen: true,
    loreDrawerOpen: false,
    commandPaletteOpen: false,
    binderWidth: 240,
    loreDrawerWidth: 360,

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
    streamingAskStory: null,
    timelineFilters: DEFAULT_TIMELINE_FILTERS,
    projectDeltaNonce: 0,

    activeSceneId: 'scene-12',
    selectedBinderNodeId: null,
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
    lastSavedAt: 'Saved',
    isSaving: false,
    corruptBookReport: null,
    scanPromptBookId: null,

    dismissCorruptBookReport: () => set({ corruptBookReport: null }),
    openScanModalForBook: (bookId) => set({ scanPromptBookId: bookId }),
    dismissScanPrompt: () => set({ scanPromptBookId: null }),

    restoreBookFromBackup: async (bookId, filename) => {
      const restored = await bookStorageBridge.restoreBackup(bookId, filename);
      if (!restored) return false;
      const index = await bookStorageBridge.listBooks();
      set({
        books: index.books,
        corruptBookReport: null,
      });
      await get().openBook(bookId);
      return true;
    },

    importBookPackage: async () => {
      const res = await bookStorageBridge.pickAndImportBookPackage();
      if (res.canceled || res.error || !res.book) {
        return { canceled: res.canceled, error: res.error };
      }
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books, lastOpenedBookId: res.book.id });
      await get().openBook(res.book.id);
      return {};
    },

    initLibrary: async () => {
      set({ libraryLoading: true, libraryError: null });
      try {
        const [index, settings] = await Promise.all([
          bookStorageBridge.listBooks(),
          bookStorageBridge.getSettings(),
        ]);
        set({
          books: index.books,
          series: index.series || [],
          lastOpenedBookId: index.lastOpenedBookId,
          globalSettings: settings,
          theme: settings.theme,
          libraryLoading: false,
        });
      } catch {
        set({
          libraryLoading: false,
          libraryError: 'Could not load your local library.',
        });
      }
    },

    openBook: async (bookId) => {
      await get().flushSave();
      const integrity = await bookStorageBridge.checkBookIntegrity(bookId);
      if (!integrity.ok) {
        set({ corruptBookReport: integrity });
        return;
      }
      const book = await bookStorageBridge.loadBook(bookId);
      if (!book) {
        set({ libraryError: 'Could not open the selected book.' });
        return;
      }

      const expandedSet = new Set(
        book.expandedNodeIds && book.expandedNodeIds.length > 0
          ? book.expandedNodeIds
          : collectExpandedIds(book.binder)
      );
      const restoredBinder = applyExpandedIds(book.binder, expandedSet);
      const sceneKeys = Object.keys(book.scenes);
      const firstSceneId =
        book.activeSceneId && book.scenes[book.activeSceneId]
          ? book.activeSceneId
          : sceneKeys[0] || '';
      const activeScene = book.scenes[firstSceneId];
      const filters: TimelineFilterState = {
        ...DEFAULT_TIMELINE_FILTERS,
        chapterTo: Math.max(1, book.totalChapters),
        ...(book.timelineFilters || {}),
      };

      const globalTheme = get().globalSettings.theme;
      const effectiveTheme = book.themeOverride || globalTheme;

      set({
        screen: 'editor',
        activeTab: 'write',
        currentBookId: book.id,
        lastOpenedBookId: book.id,
        currentBookGenre: book.genre,
        currentBookCover: book.coverVariant || 'slate',
        currentBookCreatedAt: book.createdAt,
        currentBookUpdatedAt: book.updatedAt,
        bookTitle: book.bookTitle,
        authorName: book.authorName,
        totalChapters: Math.max(1, book.totalChapters),
        binder: restoredBinder,
        scenes: book.scenes,
        entities: book.entities,
        relationships: book.relationships,
        conflicts: book.conflicts,
        causalLinks: book.causalLinks,
        worldEvents: book.worldEvents,
        loreHistory: book.loreHistory,
        activeSceneId: firstSceneId,
        selectedBinderNodeId: firstSceneId ? `b-${firstSceneId}` : null,
        selectedDossierEntityId: null,
        loreDrawerOpen: false,
        bookTypographyOverride: book.typographyOverride || null,
        bookThemeOverride: book.themeOverride || null,
        theme: effectiveTheme,
        timelineFilters: filters,
        scrubChapter:
          activeScene && activeScene.chapterNumber > 0
            ? Math.min(book.totalChapters, activeScene.chapterNumber)
            : Math.min(12, Math.max(1, book.totalChapters)),
        lastSavedAt: 'Saved',
        isSaving: false,
      });

      syncTimelineFiltersToHash(book.id, filters);
      loreBridge
        .getPrecisionFeedback(book.id)
        .then((pf) => {
          if (get().currentBookId === book.id) {
            set({ precisionFeedback: pf });
          }
        })
        .catch(() => {});
    },

    returnToLibrary: async () => {
      await get().flushSave();
      const index = await bookStorageBridge.listBooks();
      const globalTheme = get().globalSettings.theme;
      set({
        screen: 'library',
        books: index.books,
        series: index.series || [],
        lastOpenedBookId: index.lastOpenedBookId,
        selectedDossierEntityId: null,
        loreDrawerOpen: false,
        theme: globalTheme,
      });
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', '#');
      }
    },

    createBook: async (input) => {
      const created = await bookStorageBridge.createBook(input);
      const index = await bookStorageBridge.listBooks();
      set({
        books: index.books,
        series: index.series || [],
        lastOpenedBookId: created.id,
      });
      await get().openBook(created.id);
    },

    commitImportedBook: async (input, jobId) => {
      const created = await bookStorageBridge.commitImportedBook(input, jobId);
      const index = await bookStorageBridge.listBooks();
      set({
        books: index.books,
        series: index.series || [],
        lastOpenedBookId: created.id,
      });
      await get().openBook(created.id);
      set({ scanPromptBookId: created.id });
    },

    renameBook: async (bookId, newTitle) => {
      const trimmed = newTitle.trim();
      if (!trimmed) return;
      if (get().currentBookId === bookId) {
        set({ bookTitle: trimmed });
        await get().flushSave();
      } else {
        const book = await bookStorageBridge.loadBook(bookId);
        if (!book) return;
        await bookStorageBridge.saveBook({ ...book, bookTitle: trimmed });
      }
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books });
    },

    duplicateBook: async (bookId) => {
      await bookStorageBridge.duplicateBook(bookId);
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books });
    },

    deleteBook: async (bookId) => {
      const existingUndo = get().deletedBookUndo;
      if (existingUndo) {
        window.clearTimeout(existingUndo.timerId);
      }

      const snapshot = await bookStorageBridge.loadBook(bookId);
      await bookStorageBridge.deleteBook(bookId);
      const index = await bookStorageBridge.listBooks();

      if (snapshot) {
        const timerId = window.setTimeout(() => {
          set({ deletedBookUndo: null });
        }, 10000);
        set({
          books: index.books,
          lastOpenedBookId: index.lastOpenedBookId,
          deletedBookUndo: { book: snapshot, timerId },
        });
      } else {
        set({ books: index.books, lastOpenedBookId: index.lastOpenedBookId });
      }
    },

    undoDeleteBook: async () => {
      const undo = get().deletedBookUndo;
      if (!undo) return;
      window.clearTimeout(undo.timerId);
      await bookStorageBridge.saveBook(undo.book);
      const index = await bookStorageBridge.listBooks();
      set({
        books: index.books,
        deletedBookUndo: null,
      });
    },

    exportBook: async (bookId, format) => {
      if (get().currentBookId === bookId) {
        await get().flushSave();
      }
      await bookStorageBridge.exportBook(bookId, format);
    },

    openSampleBook: async () => {
      const sample = await bookStorageBridge.seedSampleBook();
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books, lastOpenedBookId: sample.id });
      await get().openBook(sample.id);
    },

    flushSave: async () => {
      if (autosaveTimer !== null) {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = null;
      }
      const state = get();
      const record = buildCurrentBookRecord(state);
      if (!record) return;

      const res = await bookStorageBridge.saveBook(record);
      const totalWords = Object.values(record.scenes).reduce(
        (sum, s) => sum + (s.wordCount || 0),
        0
      );

      set((s) => ({
        isSaving: false,
        lastSavedAt: 'Saved',
        currentBookUpdatedAt: res.savedAt,
        books: s.books.map((b) =>
          b.id === record.id
            ? {
                ...b,
                title: record.bookTitle,
                wordCount: totalWords,
                chapterCount: record.totalChapters,
                updatedAt: res.savedAt,
              }
            : b
        ),
      }));
    },

    setActiveTab: (tab) => set({ activeTab: tab }),

    toggleTheme: () => {
      const current = get().theme;
      const next: ThemeMode = current === 'paper' ? 'matte' : 'paper';
      get().setThemeMode(next, get().bookTypographyOverride ? 'book' : 'global');
    },

    setThemeMode: (mode, scope) => {
      const state = get();
      const targetScope =
        scope || (state.currentBookId && state.bookTypographyOverride ? 'book' : 'global');

      if (targetScope === 'book' && state.currentBookId) {
        set({ theme: mode, bookThemeOverride: mode });
        scheduleAutosave();
      } else {
        const nextGlobal: GlobalSettings = {
          ...state.globalSettings,
          theme: mode,
        };
        set({
          theme: mode,
          globalSettings: nextGlobal,
          bookThemeOverride: null,
        });
        bookStorageBridge.saveSettings(nextGlobal);
        if (state.currentBookId) scheduleAutosave();
      }
    },

    updateTypography: (patch, scope) => {
      const state = get();
      const targetScope =
        scope || (state.bookTypographyOverride ? 'book' : 'global');

      if (targetScope === 'book' && state.currentBookId) {
        const base = state.bookTypographyOverride || state.globalSettings.typography;
        set({
          bookTypographyOverride: { ...base, ...patch },
        });
        scheduleAutosave();
      } else {
        const nextGlobal: GlobalSettings = {
          ...state.globalSettings,
          typography: { ...state.globalSettings.typography, ...patch },
        };
        set({ globalSettings: nextGlobal });
        bookStorageBridge.saveSettings(nextGlobal);
      }
    },

    setUseBookTypography: (useForBookOnly) => {
      const state = get();
      if (!state.currentBookId) return;
      if (useForBookOnly) {
        set({
          bookTypographyOverride: { ...state.globalSettings.typography },
          bookThemeOverride: state.theme,
        });
      } else {
        set({
          bookTypographyOverride: null,
          bookThemeOverride: null,
          theme: state.globalSettings.theme,
        });
      }
      scheduleAutosave();
    },

    updateSpellGrammarSettings: async (patch) => {
      const state = get();
      const prev: SpellGrammarSettings = state.globalSettings.spellGrammar ?? {
        dictionaryLocale: 'en-US',
        languageToolEnabled: false,
        allowFragmentsInFiction: true,
      };
      const nextGlobal: GlobalSettings = {
        ...state.globalSettings,
        spellGrammar: {
          ...prev,
          ...patch,
        },
      };
      set({ globalSettings: nextGlobal });
      await bookStorageBridge.saveSettings(nextGlobal);
      if (state.currentBookId && state.activeSceneId) {
        const updated = await writingBridge.recheckScene(
          state.currentBookId,
          state.activeSceneId
        );
        if (updated) {
          get().setSceneWritingIssues(
            state.currentBookId,
            state.activeSceneId,
            updated
          );
        }
      }
    },

    setAnalysisMode: async (mode) => {
      const state = get();
      const nextGlobal: GlobalSettings = {
        ...state.globalSettings,
        analysisMode: mode,
      };
      set({ globalSettings: nextGlobal });
      await bookStorageBridge.saveSettings(nextGlobal);
    },

    setEditorMode: (mode) => set({ editorMode: mode }),

    toggleFocusMode: () => set((s) => ({ focusMode: !s.focusMode })),
    toggleBinder: () => set((s) => ({ binderOpen: !s.binderOpen })),
    toggleLoreDrawer: () => set((s) => ({ loreDrawerOpen: !s.loreDrawerOpen })),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    setBinderWidth: (w) => set({ binderWidth: Math.max(200, Math.min(340, w)) }),
    setLoreDrawerWidth: (w) => set({ loreDrawerWidth: Math.max(280, Math.min(460, w)) }),

    setScrubChapter: (ch) =>
      set((s) => ({
        scrubChapter: Math.max(1, Math.min(s.totalChapters, ch)),
      })),

    toggleBinderNode: (nodeId) => {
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
      });
      scheduleAutosave();
    },

    setSelectedBinderNodeId: (nodeId) => set({ selectedBinderNodeId: nodeId }),

    addBinderNode: (kind, afterNodeId) => {
      const state = get();
      const nextBinder = cloneBinder(state.binder);
      const nextScenes = { ...state.scenes };
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      const makeScene = (parentId: string, title: string): { node: BinderNode; scene: SceneItem } => {
        const sceneId = `scene-${stamp}`;
        const scene: SceneItem = {
          id: sceneId,
          parentId,
          type: 'scene',
          title,
          chapterNumber: 1,
          sequenceIndex: Object.keys(nextScenes).length,
          povCharacterId: '',
          dateline: '',
          beatSummary: 'New scene.',
          locationId: '',
          castIds: [],
          contentHtml: '<p></p>',
          wordCount: 0,
          spellingIssues: [],
        };
        return {
          scene,
          node: {
            id: `b-${sceneId}`,
            title,
            type: 'scene',
            sceneId,
          },
        };
      };

      const makeChapter = (title: string): BinderNode => {
        const chId = `ch-${stamp}`;
        const { node: scNode, scene } = makeScene(chId, 'Scene 1');
        nextScenes[scene.id] = scene;
        return {
          id: chId,
          title,
          type: 'chapter',
          isExpanded: true,
          children: [scNode],
        };
      };

      const targetId = afterNodeId ?? state.selectedBinderNodeId;
      const targetLoc = targetId ? findNodeLocation(nextBinder, targetId) : null;
      let createdSceneId: string | null = null;
      let createdNodeId: string | null = null;

      if (kind === 'part') {
        const partCount = nextBinder.filter((n) => n.type === 'part').length + 1;
        const ch = makeChapter(`Chapter ${state.totalChapters + 1}`);
        createdSceneId = ch.children?.[0]?.sceneId || null;
        const newPart: BinderNode = {
          id: `part-${stamp}`,
          title: `Part ${partCount}`,
          type: 'part',
          isExpanded: true,
          children: [ch],
        };
        createdNodeId = newPart.id;
        if (targetLoc && targetLoc.node.type === 'part') {
          nextBinder.splice(targetLoc.index + 1, 0, newPart);
        } else {
          const backIdx = nextBinder.findIndex((n) => n.type === 'back-matter');
          if (backIdx >= 0) nextBinder.splice(backIdx, 0, newPart);
          else nextBinder.push(newPart);
        }
      } else if (kind === 'chapter') {
        const ch = makeChapter(`Chapter ${state.totalChapters + 1}`);
        createdSceneId = ch.children?.[0]?.sceneId || null;
        createdNodeId = ch.id;

        if (targetLoc && targetLoc.node.type === 'chapter') {
          targetLoc.list.splice(targetLoc.index + 1, 0, ch);
        } else if (targetLoc && targetLoc.node.type === 'part') {
          targetLoc.node.isExpanded = true;
          targetLoc.node.children = [...(targetLoc.node.children || []), ch];
        } else if (targetLoc && targetLoc.node.type === 'scene' && targetLoc.parent?.type === 'chapter') {
          const chLoc = findNodeLocation(nextBinder, targetLoc.parent.id);
          if (chLoc) chLoc.list.splice(chLoc.index + 1, 0, ch);
        } else {
          const lastPart = [...nextBinder].reverse().find((n) => n.type === 'part');
          if (lastPart) {
            lastPart.isExpanded = true;
            lastPart.children = [...(lastPart.children || []), ch];
          } else {
            nextBinder.push(ch);
          }
        }
      } else {
        // Scene
        if (targetLoc && targetLoc.node.type === 'scene') {
          const parentId = targetLoc.parent?.id || 'root';
          const { node: scNode, scene } = makeScene(parentId, 'New Scene');
          nextScenes[scene.id] = scene;
          targetLoc.list.splice(targetLoc.index + 1, 0, scNode);
          createdSceneId = scene.id;
          createdNodeId = scNode.id;
        } else if (targetLoc && (targetLoc.node.type === 'chapter' || targetLoc.node.type === 'front-matter' || targetLoc.node.type === 'back-matter')) {
          const { node: scNode, scene } = makeScene(targetLoc.node.id, 'New Scene');
          nextScenes[scene.id] = scene;
          targetLoc.node.isExpanded = true;
          targetLoc.node.children = [...(targetLoc.node.children || []), scNode];
          createdSceneId = scene.id;
          createdNodeId = scNode.id;
        } else {
          // Fallback: add to active scene's chapter or first chapter
          const activeSc = state.scenes[state.activeSceneId];
          const chLoc = activeSc ? findNodeLocation(nextBinder, activeSc.parentId) : null;
          if (chLoc) {
            const { node: scNode, scene } = makeScene(chLoc.node.id, 'New Scene');
            nextScenes[scene.id] = scene;
            chLoc.node.isExpanded = true;
            chLoc.node.children = [...(chLoc.node.children || []), scNode];
            createdSceneId = scene.id;
            createdNodeId = scNode.id;
          }
        }
      }

      const reconciled = reconcileBookStructure(
        nextBinder,
        nextScenes,
        state.entities,
        state.conflicts,
        state.causalLinks
      );

      set({
        ...reconciled,
        activeSceneId: createdSceneId || state.activeSceneId,
        selectedBinderNodeId: createdNodeId || state.selectedBinderNodeId,
      });
      void get().flushSave();
    },

    renameBinderNode: (nodeId, newTitle) => {
      const trimmed = newTitle.trim();
      if (!trimmed) return;
      const state = get();
      const nextBinder = cloneBinder(state.binder);
      const nextScenes = { ...state.scenes };
      const loc = findNodeLocation(nextBinder, nodeId);
      if (!loc) return;

      loc.node.title = trimmed;
      if (loc.node.sceneId && nextScenes[loc.node.sceneId]) {
        nextScenes[loc.node.sceneId] = {
          ...nextScenes[loc.node.sceneId],
          title: trimmed,
        };
      }

      const reconciled = reconcileBookStructure(
        nextBinder,
        nextScenes,
        state.entities,
        state.conflicts,
        state.causalLinks
      );
      set({ ...reconciled });
      scheduleAutosave();
    },

    duplicateBinderNode: (nodeId) => {
      const state = get();
      const nextBinder = cloneBinder(state.binder);
      const nextScenes = { ...state.scenes };
      const loc = findNodeLocation(nextBinder, nodeId);
      if (!loc) return;

      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      const cloneRecursive = (node: BinderNode, newParentId: string): BinderNode => {
        const newId = `${node.id}-copy-${stamp}-${Math.random().toString(36).slice(2, 4)}`;
        if (node.type === 'scene' && node.sceneId && nextScenes[node.sceneId]) {
          const orig = nextScenes[node.sceneId];
          const newSceneId = `scene-${stamp}-${Math.random().toString(36).slice(2, 5)}`;
          nextScenes[newSceneId] = {
            ...JSON.parse(JSON.stringify(orig)),
            id: newSceneId,
            parentId: newParentId,
            title: `${orig.title} (Copy)`,
          };
          return {
            id: `b-${newSceneId}`,
            title: `${orig.title} (Copy)`,
            type: 'scene',
            sceneId: newSceneId,
          };
        }
        return {
          ...node,
          id: newId,
          title: `${node.title} (Copy)`,
          children: node.children
            ? node.children.map((c) => cloneRecursive(c, newId))
            : undefined,
        };
      };

      const duplicated = cloneRecursive(loc.node, loc.parent?.id || 'root');
      loc.list.splice(loc.index + 1, 0, duplicated);

      const reconciled = reconcileBookStructure(
        nextBinder,
        nextScenes,
        state.entities,
        state.conflicts,
        state.causalLinks
      );
      set({ ...reconciled, selectedBinderNodeId: duplicated.id });
      scheduleAutosave();
    },

    moveBinderNode: (nodeId, direction) => {
      const state = get();
      const nextBinder = cloneBinder(state.binder);
      const loc = findNodeLocation(nextBinder, nodeId);
      if (!loc) return;

      const targetIndex = direction === 'up' ? loc.index - 1 : loc.index + 1;
      if (targetIndex < 0 || targetIndex >= loc.list.length) return;

      const [moved] = loc.list.splice(loc.index, 1);
      loc.list.splice(targetIndex, 0, moved);

      const reconciled = reconcileBookStructure(
        nextBinder,
        state.scenes,
        state.entities,
        state.conflicts,
        state.causalLinks
      );
      set({ ...reconciled });
      scheduleAutosave();
    },

    reorderBinderNode: (draggedNodeId, targetNodeId) => {
      if (draggedNodeId === targetNodeId) return;
      const state = get();
      const nextBinder = cloneBinder(state.binder);
      const draggedLoc = findNodeLocation(nextBinder, draggedNodeId);
      const targetLoc = findNodeLocation(nextBinder, targetNodeId);
      if (!draggedLoc || !targetLoc) return;

      const dType = draggedLoc.node.type;
      const tType = targetLoc.node.type;

      // Scene -> Scene (within or across chapters)
      if (dType === 'scene' && tType === 'scene') {
        const [moved] = draggedLoc.list.splice(draggedLoc.index, 1);
        const updatedTarget = findNodeLocation(nextBinder, targetNodeId);
        if (!updatedTarget) return;
        updatedTarget.list.splice(updatedTarget.index, 0, moved);
      }
      // Scene -> Chapter / Front / Back folder (drop inside)
      else if (
        dType === 'scene' &&
        (tType === 'chapter' || tType === 'front-matter' || tType === 'back-matter')
      ) {
        const [moved] = draggedLoc.list.splice(draggedLoc.index, 1);
        targetLoc.node.isExpanded = true;
        targetLoc.node.children = [...(targetLoc.node.children || []), moved];
      }
      // Chapter -> Chapter (within or across parts)
      else if (dType === 'chapter' && tType === 'chapter') {
        const [moved] = draggedLoc.list.splice(draggedLoc.index, 1);
        const updatedTarget = findNodeLocation(nextBinder, targetNodeId);
        if (!updatedTarget) return;
        updatedTarget.list.splice(updatedTarget.index, 0, moved);
      }
      // Chapter -> Part (drop inside part)
      else if (dType === 'chapter' && tType === 'part') {
        const [moved] = draggedLoc.list.splice(draggedLoc.index, 1);
        targetLoc.node.isExpanded = true;
        targetLoc.node.children = [...(targetLoc.node.children || []), moved];
      }
      // Part -> Part
      else if (dType === 'part' && tType === 'part') {
        const [moved] = draggedLoc.list.splice(draggedLoc.index, 1);
        const updatedTarget = findNodeLocation(nextBinder, targetNodeId);
        if (!updatedTarget) return;
        updatedTarget.list.splice(updatedTarget.index, 0, moved);
      } else {
        return;
      }

      const reconciled = reconcileBookStructure(
        nextBinder,
        state.scenes,
        state.entities,
        state.conflicts,
        state.causalLinks
      );
      set({ ...reconciled });
      scheduleAutosave();
    },

    deleteBinderNode: (nodeId) => {
      const state = get();
      const prevUndo = state.deletedStructureUndo;
      if (prevUndo) window.clearTimeout(prevUndo.timerId);

      const snapshotBinder = cloneBinder(state.binder);
      const snapshotScenes = JSON.parse(JSON.stringify(state.scenes)) as Record<string, SceneItem>;
      const snapshotEntities = JSON.parse(JSON.stringify(state.entities)) as Record<string, EntityRecord>;
      const snapshotConflicts = JSON.parse(JSON.stringify(state.conflicts)) as CanonConflict[];
      const snapshotLinks = JSON.parse(JSON.stringify(state.causalLinks)) as CausalLink[];

      const nextBinder = cloneBinder(state.binder);
      const loc = findNodeLocation(nextBinder, nodeId);
      if (!loc) return;

      const label = loc.node.title;
      const removedSceneIds = new Set(collectSceneIdsFromNode(loc.node));
      loc.list.splice(loc.index, 1);

      const nextScenes = { ...state.scenes };
      removedSceneIds.forEach((sid) => delete nextScenes[sid]);

      const reconciled = reconcileBookStructure(
        nextBinder,
        nextScenes,
        state.entities,
        state.conflicts,
        state.causalLinks
      );

      let nextActiveSceneId = state.activeSceneId;
      if (!reconciled.scenes[nextActiveSceneId]) {
        const remaining = Object.values(reconciled.scenes).sort(
          (a, b) => a.sequenceIndex - b.sequenceIndex
        );
        nextActiveSceneId = remaining[0]?.id || '';
      }

      const timerId = window.setTimeout(() => {
        set({ deletedStructureUndo: null });
      }, 10000);

      set({
        ...reconciled,
        activeSceneId: nextActiveSceneId,
        selectedBinderNodeId: null,
        deletedStructureUndo: {
          label,
          binder: snapshotBinder,
          scenes: snapshotScenes,
          entities: snapshotEntities,
          conflicts: snapshotConflicts,
          causalLinks: snapshotLinks,
          activeSceneId: state.activeSceneId,
          timerId,
        },
      });
      scheduleAutosave();
    },

    undoDeleteBinderNode: () => {
      const undo = get().deletedStructureUndo;
      if (!undo) return;
      window.clearTimeout(undo.timerId);
      set({
        binder: undo.binder,
        scenes: undo.scenes,
        entities: undo.entities,
        conflicts: undo.conflicts,
        causalLinks: undo.causalLinks,
        activeSceneId: undo.activeSceneId,
        deletedStructureUndo: null,
      });
      scheduleAutosave();
    },

    setTimelineFilters: (patch) => {
      const nextFilters: TimelineFilterState = {
        ...get().timelineFilters,
        ...patch,
      };
      set({ timelineFilters: nextFilters });
      syncTimelineFiltersToHash(get().currentBookId, nextFilters);
      scheduleAutosave();
    },

    clearTimelineFilters: () => {
      const reset: TimelineFilterState = {
        ...DEFAULT_TIMELINE_FILTERS,
        chapterTo: Math.max(1, get().totalChapters),
      };
      set({ timelineFilters: reset });
      syncTimelineFiltersToHash(get().currentBookId, reset);
      scheduleAutosave();
    },

    addTimelineEvent: async (input) => {
      const bookId = get().currentBookId;
      if (bookId && window.electronAPI?.timeline?.addManualEvent) {
        const created = await timelineGraphBridge.addManualEvent(bookId, {
          chapterNumber: Math.max(0, input.chapterNumber),
          title: input.title.trim() || 'Untitled event',
          summary: input.summary.trim() || 'Timeline event.',
          track: input.track?.trim() || 'Manual event',
          sceneId: input.sceneId,
          locationId: input.locationId,
          participantIds: input.participantIds,
        });
        if (created) {
          set((s) => ({
            worldEvents: [
              ...s.worldEvents,
              {
                id: created.id,
                chapterNumber: created.chapterNumber,
                title: created.title,
                summary: created.summary,
                track: created.track,
                color: created.color,
                sceneId: created.sceneId ?? undefined,
                orderIndex: created.orderIndex,
              },
            ],
            projectDeltaNonce: s.projectDeltaNonce + 1,
          }));
          return;
        }
      }

      const nextEvent: WorldEventBeat = {
        id: `we-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        chapterNumber: Math.max(0, input.chapterNumber),
        title: input.title.trim() || 'Untitled event',
        summary: input.summary.trim() || 'Timeline event.',
        track: input.track?.trim() || 'Manual event',
        color: '#2F5D62',
        sceneId: input.sceneId,
        orderIndex: get().worldEvents.length,
      };
      set((s) => ({
        worldEvents: [...s.worldEvents, nextEvent],
        projectDeltaNonce: s.projectDeltaNonce + 1,
      }));
      scheduleAutosave();
    },

    updateTimelineEvent: async (eventId, patch) => {
      const bookId = get().currentBookId;
      if (bookId && window.electronAPI?.timeline?.updateEvent) {
        const updated = await timelineGraphBridge.updateEvent(
          bookId,
          eventId,
          patch
        );
        if (updated) {
          set((s) => ({
            worldEvents: s.worldEvents.map((e) =>
              e.id === eventId
                ? {
                    ...e,
                    chapterNumber: updated.chapterNumber,
                    title: updated.title,
                    summary: updated.summary,
                    track: updated.track,
                    sceneId: updated.sceneId ?? undefined,
                    orderIndex: updated.orderIndex,
                  }
                : e
            ),
            projectDeltaNonce: s.projectDeltaNonce + 1,
          }));
          return;
        }
      }

      set((s) => ({
        worldEvents: s.worldEvents.map((e) =>
          e.id === eventId
            ? {
                ...e,
                ...(patch.chapterNumber !== undefined
                  ? { chapterNumber: patch.chapterNumber }
                  : {}),
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
                ...(patch.track !== undefined ? { track: patch.track } : {}),
                ...(patch.sceneId !== undefined
                  ? { sceneId: patch.sceneId ?? undefined }
                  : {}),
              }
            : e
        ),
        projectDeltaNonce: s.projectDeltaNonce + 1,
      }));
      scheduleAutosave();
    },

    reorderTimelineEvents: async (draggedId, targetId) => {
      if (draggedId === targetId) return;
      const scenesMap = get().scenes;
      if (scenesMap[draggedId] && scenesMap[targetId]) {
        get().reorderScenesTimeline(draggedId, targetId);
        return;
      }

      const bookId = get().currentBookId;
      const orderMode = get().timelineFilters.orderMode || 'story';
      if (bookId && window.electronAPI?.timeline?.reorderEvents) {
        const reordered = await timelineGraphBridge.reorderEvents(
          bookId,
          draggedId,
          targetId,
          orderMode
        );
        if (reordered) {
          set((s) => ({
            worldEvents: reordered.map((ev) => ({
              id: ev.id,
              chapterNumber: ev.chapterNumber,
              title: ev.title,
              summary: ev.summary,
              track: ev.track,
              color: ev.color,
              sceneId: ev.sceneId ?? undefined,
              orderIndex: ev.orderIndex,
            })),
            projectDeltaNonce: s.projectDeltaNonce + 1,
          }));
          return;
        }
      }

      const events = [...get().worldEvents];
      const fromIdx = events.findIndex((e) => e.id === draggedId);
      const toIdx = events.findIndex((e) => e.id === targetId);
      if (fromIdx === -1 || toIdx === -1) return;

      const [moved] = events.splice(fromIdx, 1);
      moved.chapterNumber = events[toIdx]?.chapterNumber ?? moved.chapterNumber;
      events.splice(toIdx, 0, moved);
      events.forEach((ev, idx) => {
        ev.orderIndex = idx;
      });
      set((s) => ({
        worldEvents: events,
        projectDeltaNonce: s.projectDeltaNonce + 1,
      }));
      scheduleAutosave();
    },

    applyProjectDelta: (delta) => {
      const state = get();
      if (!delta || state.currentBookId !== delta.bookId) return;

      let nextEntities = state.entities;
      if (delta.entities && Object.keys(delta.entities).length > 0) {
        nextEntities = { ...state.entities, ...delta.entities };
      }

      let nextEvents = state.worldEvents;
      const removedEventSet = new Set(delta.removedIds?.events || []);
      if (removedEventSet.size > 0 || (delta.events && delta.events.length > 0)) {
        const byId = new Map<string, WorldEventBeat>();
        for (const ev of state.worldEvents) {
          if (!removedEventSet.has(ev.id)) byId.set(ev.id, ev);
        }
        for (const ev of delta.events || []) {
          byId.set(ev.id, ev);
        }
        nextEvents = Array.from(byId.values());
      }

      let nextRels = state.relationships;
      const removedRelSet = new Set(delta.removedIds?.relationships || []);
      if (
        removedRelSet.size > 0 ||
        (delta.relationships && delta.relationships.length > 0)
      ) {
        const byId = new Map<string, RelationshipEdge>();
        for (const r of state.relationships) {
          if (!removedRelSet.has(r.id)) byId.set(r.id, r);
        }
        for (const r of delta.relationships || []) {
          byId.set(r.id, r);
        }
        nextRels = Array.from(byId.values());
      }

      let nextConflicts = state.conflicts;
      const removedIssueSet = new Set(delta.removedIds?.issues || []);
      if (removedIssueSet.size > 0 || (delta.issues && delta.issues.length > 0)) {
        const byId = new Map<string, CanonConflict>();
        for (const c of state.conflicts) {
          if (!removedIssueSet.has(c.id)) byId.set(c.id, c);
        }
        for (const c of delta.issues || []) {
          byId.set(c.id, c);
        }
        nextConflicts = Array.from(byId.values());
      }

      set({
        entities: nextEntities,
        worldEvents: nextEvents,
        relationships: nextRels,
        conflicts: nextConflicts,
        projectDeltaNonce: state.projectDeltaNonce + 1,
      });
    },

    selectScene: (sceneId) => {
      const state = get();
      const prevScene = state.scenes[state.activeSceneId];
      const scene = state.scenes[sceneId];
      if (!scene) return;
      if (
        state.currentBookId &&
        prevScene &&
        prevScene.chapterNumber > 0 &&
        prevScene.chapterNumber !== scene.chapterNumber
      ) {
        void jobsBridge
          .flushChapterSummary(state.currentBookId, prevScene.chapterNumber)
          .catch(() => {});
      }
      set({
        activeSceneId: sceneId,
        selectedBinderNodeId: `b-${sceneId}`,
        scrubChapter:
          scene.chapterNumber > 0
            ? Math.min(state.totalChapters, scene.chapterNumber)
            : state.scrubChapter,
      });
    },

    placeSceneTime: async (sceneId, mode, anchor) => {
      const state = get();
      if (!state.scenes[sceneId]) return;

      const bookId = state.currentBookId || 'local';
      const ordered = await storyTimeBridge.placeScene(
        bookId,
        sceneId,
        mode,
        anchor,
        state.scenes
      );

      const nextScenes = { ...state.scenes };
      for (const item of ordered) {
        if (nextScenes[item.sceneId]) {
          nextScenes[item.sceneId] = {
            ...nextScenes[item.sceneId],
            storyTime: item.storyTime,
            timeMode: item.timeMode,
          };
        }
      }

      set({ scenes: nextScenes });
      scheduleAutosave();
    },

    jumpToCitation: (sceneId, paragraphIndex) => {
      const scene = get().scenes[sceneId];
      if (!scene) return;
      set({
        screen: 'editor',
        activeTab: 'write',
        activeSceneId: sceneId,
        selectedBinderNodeId: `b-${sceneId}`,
        scrubChapter: scene.chapterNumber > 0 ? Math.min(get().totalChapters, scene.chapterNumber) : get().scrubChapter,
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

      loreBridge.saveScene(updatedScene);
      scheduleAutosave();
    },

    fixSpellingIssue: (sceneId, issueId, chosenSuggestion) => {
      const scene = get().scenes[sceneId];
      if (!scene) return;
      const issue = scene.spellingIssues.find((i) => i.id === issueId);
      if (!issue) return;

      const replacement = chosenSuggestion ?? issue.suggestion;
      if (!replacement) return;

      const escaped = issue.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex =
        issue.type === 'spelling'
          ? new RegExp(`\\b${escaped}\\b`, 'i')
          : new RegExp(escaped);
      const nextHtml = scene.contentHtml.replace(regex, replacement);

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
      scheduleAutosave();
    },

    setSceneWritingIssues: (bookId, sceneId, issues) => {
      const state = get();
      if (state.currentBookId !== bookId) return;
      const scene = state.scenes[sceneId];
      if (!scene) return;
      set({
        scenes: {
          ...state.scenes,
          [sceneId]: {
            ...scene,
            spellingIssues: issues,
          },
        },
      });
    },

    addWordToDictionary: async (sceneId, issueId, word) => {
      const state = get();
      const scene = state.scenes[sceneId];
      const lower = word.trim().toLowerCase();
      if (scene) {
        const filtered = scene.spellingIssues.filter(
          (i) => i.id !== issueId && i.word.toLowerCase() !== lower
        );
        const updatedScene: SceneItem = {
          ...scene,
          spellingIssues: filtered,
        };
        set((s) => ({
          scenes: { ...s.scenes, [sceneId]: updatedScene },
        }));
      }
      if (state.currentBookId) {
        await writingBridge.addToDictionary(state.currentBookId, word);
      }
    },

    ignoreWritingIssue: async (sceneId, issueId, word, rule) => {
      const state = get();
      const scene = state.scenes[sceneId];
      if (scene) {
        const updatedScene: SceneItem = {
          ...scene,
          spellingIssues: scene.spellingIssues.filter((i) => i.id !== issueId),
        };
        set((s) => ({
          scenes: { ...s.scenes, [sceneId]: updatedScene },
        }));
      }
      if (state.currentBookId) {
        await writingBridge.ignoreIssue(
          state.currentBookId,
          sceneId,
          issueId,
          word,
          rule
        );
      }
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
      scheduleAutosave();
    },

    setConflicts: (bookId, issues) => {
      if (get().currentBookId !== bookId) return;
      set({ conflicts: issues });
    },

    resolveConflictUpdateCanon: async (conflictId) => {
      const state = get();
      const conflict = state.conflicts.find((c) => c.id === conflictId);
      if (!conflict) return;

      const entity = state.entities[conflict.entityId];
      if (entity) {
        const updatedChanges = entity.traitChanges.map((tc) =>
          tc.sceneId === conflict.sceneId && tc.attribute === conflict.attribute
            ? {
                ...tc,
                newValue: conflict.proposedValue,
                verified: true,
                reason: `Author confirmed canon shift from Ch. ${conflict.chapterNumber}.`,
              }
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
          entities: {
            ...state.entities,
            [entity.id]: {
              ...entity,
              traitChanges: updatedChanges,
            },
          },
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
      });

      await loreBridge.updateCanonState({
        bookId: state.currentBookId || undefined,
        entityId: conflict.entityId,
        attribute: conflict.attribute,
        newValue: conflict.proposedValue,
        fromChapter: conflict.chapterNumber,
        sceneId: conflict.sceneId,
        paragraphIndex: conflict.paragraphIndex,
      });
      const res = await loreBridge.resolveConflict({
        bookId: state.currentBookId || undefined,
        conflictId,
        resolution: 'update-canon',
      });
      if (res.issues || res.precisionFeedback) {
        set({
          ...(res.issues ? { conflicts: res.issues } : {}),
          ...(res.precisionFeedback
            ? { precisionFeedback: res.precisionFeedback }
            : {}),
        });
      }
      scheduleAutosave();
    },

    refreshPrecisionFeedback: async () => {
      const bookId = get().currentBookId;
      if (!bookId) return;
      const pf = await loreBridge.getPrecisionFeedback(bookId);
      if (get().currentBookId === bookId) {
        set({ precisionFeedback: pf });
      }
    },

    resolveConflictFixText: async (conflictId) => {
      const state = get();
      const conflict = state.conflicts.find((c) => c.id === conflictId);
      if (!conflict) return;

      set({
        conflicts: state.conflicts.map((c) =>
          c.id === conflictId
            ? { ...c, status: 'resolved', dbStatus: 'resolved' }
            : c
        ),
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

      const res = await loreBridge.resolveConflict({
        bookId: state.currentBookId || undefined,
        conflictId,
        resolution: 'fix-text',
      });
      if (res.issues || res.precisionFeedback) {
        set({
          ...(res.issues ? { conflicts: res.issues } : {}),
          ...(res.precisionFeedback
            ? { precisionFeedback: res.precisionFeedback }
            : {}),
        });
      }
      scheduleAutosave();
    },

    resolveConflictIntentional: async (conflictId, reason) => {
      const state = get();
      const conflict = state.conflicts.find((c) => c.id === conflictId);
      if (!conflict) return;

      const reasonLabels: Record<IntentionalReason, string> = {
        disguise: 'in-universe disguise/lie',
        flashback: 'intentional flashback/time shift',
        unreliable_narrator: 'unreliable narrator claim',
      };

      set({
        conflicts: state.conflicts.map((c) =>
          c.id === conflictId
            ? {
                ...c,
                status: 'disguise',
                dbStatus: 'ignored',
                intentionalKind: reason,
                note: `Marked as ${reasonLabels[reason]}. True canon remains ${conflict.establishedValue}.`,
              }
            : c
        ),
      });

      const res = await loreBridge.resolveConflict({
        bookId: state.currentBookId || undefined,
        conflictId,
        resolution: reason,
      });
      if (res.issues || res.precisionFeedback) {
        set({
          ...(res.issues ? { conflicts: res.issues } : {}),
          ...(res.precisionFeedback
            ? { precisionFeedback: res.precisionFeedback }
            : {}),
        });
      }
      scheduleAutosave();
    },

    resolveConflictDisguise: async (conflictId) => {
      await get().resolveConflictIntentional(conflictId, 'disguise');
    },

    resolveConflictIgnore: async (conflictId) => {
      const state = get();
      const conflict = state.conflicts.find((c) => c.id === conflictId);
      if (!conflict) return;

      set({
        conflicts: state.conflicts.map((c) =>
          c.id === conflictId
            ? { ...c, status: 'disguise', dbStatus: 'ignored' }
            : c
        ),
      });

      const res = await loreBridge.resolveConflict({
        bookId: state.currentBookId || undefined,
        conflictId,
        resolution: 'ignore',
      });
      if (res.issues || res.precisionFeedback) {
        set({
          ...(res.issues ? { conflicts: res.issues } : {}),
          ...(res.precisionFeedback
            ? { precisionFeedback: res.precisionFeedback }
            : {}),
        });
      }
      scheduleAutosave();
    },

    resolveConflictDismissMaybe: async (conflictId) => {
      const state = get();
      set({
        conflicts: state.conflicts.map((c) =>
          c.id === conflictId
            ? { ...c, status: 'resolved', dbStatus: 'ignored' }
            : c
        ),
      });

      const res = await loreBridge.resolveConflict({
        bookId: state.currentBookId || undefined,
        conflictId,
        resolution: 'dismiss-maybe',
      });
      if (res.issues || res.precisionFeedback) {
        set({
          ...(res.issues ? { conflicts: res.issues } : {}),
          ...(res.precisionFeedback
            ? { precisionFeedback: res.precisionFeedback }
            : {}),
        });
      }
      scheduleAutosave();
    },

    createSeries: async (input) => {
      const created = await seriesBridge.create(input);
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books, series: index.series || [] });
      return created;
    },

    assignBookToSeries: async (bookId, seriesId, order) => {
      const updated = await seriesBridge.assignBook(bookId, seriesId, order);
      if (updated) {
        set({ books: updated.books, series: updated.series || [] });
      }
    },

    deleteSeries: async (seriesId) => {
      await seriesBridge.remove(seriesId);
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books, series: index.series || [] });
    },

    reorderSeriesBook: async (seriesId, bookId, direction) => {
      const target = get().series.find((s) => s.id === seriesId);
      if (!target) return;
      const idx = target.bookIds.indexOf(bookId);
      if (idx < 0) return;
      const swapWith = direction === 'up' ? idx - 1 : idx + 1;
      if (swapWith < 0 || swapWith >= target.bookIds.length) return;
      const nextOrder = [...target.bookIds];
      [nextOrder[idx], nextOrder[swapWith]] = [nextOrder[swapWith], nextOrder[idx]];
      await seriesBridge.update(seriesId, { bookIds: nextOrder });
      const index = await bookStorageBridge.listBooks();
      set({ books: index.books, series: index.series || [] });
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
      const queryId = `ask-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      set({
        streamingAskStory: {
          queryId,
          query,
          characterId,
          text: '',
        },
      });

      const unsubscribe = loreBridge.onAskStoryStream((chunk) => {
        if (chunk.queryId !== queryId) return;
        if (chunk.done) return;
        set((s) => {
          if (!s.streamingAskStory || s.streamingAskStory.queryId !== queryId) {
            return s;
          }
          return {
            streamingAskStory: {
              ...s.streamingAskStory,
              text: s.streamingAskStory.text + chunk.token,
            },
          };
        });
      });

      try {
        const entry = await loreBridge.askLore(
          query,
          {
            bookId: state.currentBookId || undefined,
            queryId,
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
          streamingAskStory:
            s.streamingAskStory?.queryId === queryId ? null : s.streamingAskStory,
        }));
        scheduleAutosave();
      } catch (err) {
        set((s) => ({
          streamingAskStory:
            s.streamingAskStory?.queryId === queryId ? null : s.streamingAskStory,
        }));
        throw err;
      } finally {
        unsubscribe();
      }
    },
  };
});
