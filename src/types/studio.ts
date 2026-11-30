export type ViewTab = 'write' | 'timeline' | 'graph';
export type AppScreen = 'library' | 'editor';
export type ThemeMode = 'paper' | 'matte' | 'sepia';
export type EditorDisplayMode = 'draft' | 'typeset';

export type ManuscriptFontId =
  | 'newsreader'
  | 'literata'
  | 'lora'
  | 'merriweather'
  | 'source-serif'
  | 'inter'
  | 'jetbrains-mono'
  | 'system';

export type EditorWidthPreset = 'narrow' | 'medium' | 'wide';
export type TextAlignMode = 'left' | 'justify';

export interface TypographySettings {
  fontFamily: ManuscriptFontId;
  fontSize: number; // 14 - 24
  lineHeight: number; // 1.4 - 2.0
  paragraphSpacing: number; // 0.5 - 2.0 em
  textAlign: TextAlignMode;
  firstLineIndent: boolean;
  editorWidth: EditorWidthPreset;
}

export interface GlobalSettings {
  theme: ThemeMode;
  typography: TypographySettings;
}

export interface TimelineFilterState {
  characterIds: string[];
  matchMode: 'any' | 'all';
  chapterFrom: number;
  chapterTo: number;
  locationId: string;
  povOnly: boolean;
  hideNonMatching: boolean;
}

export type BinderSectionType =
  | 'front-matter'
  | 'part'
  | 'chapter'
  | 'scene'
  | 'back-matter';

export type ConflictSeverity = 'contradiction' | 'unverified' | 'resolved' | 'disguise';

export interface SpellingIssue {
  id: string;
  paragraphIndex: number;
  word: string;
  suggestion: string;
  rule: string;
  type: 'spelling' | 'grammar';
}

export interface CanonConflict {
  id: string;
  sceneId: string;
  chapterNumber: number;
  paragraphIndex: number;
  entityId: string;
  entityName: string;
  attribute: string;
  establishedValue: string;
  establishedFromChapter: number;
  establishedUntilChapter: number;
  conflictingText: string;
  proposedValue: string;
  status: ConflictSeverity;
  note?: string;
}

export interface SceneItem {
  id: string;
  parentId: string;
  type: 'scene';
  title: string;
  chapterNumber: number;
  sequenceIndex: number;
  povCharacterId: string;
  dateline: string;
  epigraph?: string;
  beatSummary: string;
  locationId: string;
  castIds: string[];
  contentHtml: string;
  wordCount: number;
  spellingIssues: SpellingIssue[];
}

export interface BinderNode {
  id: string;
  title: string;
  type: BinderSectionType;
  chapterNumber?: number;
  children?: BinderNode[];
  sceneId?: string;
  isExpanded?: boolean;
}

export type EntityCategory = 'character' | 'location' | 'faction' | 'artifact';

export interface TemporalTraitChange {
  chapterNumber: number;
  attribute: string;
  previousValue: string;
  newValue: string;
  sceneId: string;
  paragraphIndex: number;
  reason: string;
  verified: boolean;
}

export interface CharacterAppearance {
  sceneId: string;
  chapterNumber: number;
  sceneTitle: string;
  actionSummary: string;
  locationName: string;
}

export interface EntityRecord {
  id: string;
  name: string;
  category: EntityCategory;
  role: string;
  color: string;
  initials: string;
  statusByChapter: Record<number, 'alive' | 'deceased' | 'missing'>;
  locationByChapter: Record<number, string>;
  baseAttributes: Record<string, string>;
  traitChanges: TemporalTraitChange[];
  inventoryByChapter: Record<number, string[]>;
  secretsKnownByChapter: Record<number, string[]>;
  secretsUnknownByChapter: Record<number, string[]>;
  activeGoalByChapter: Record<number, string>;
  appearances: CharacterAppearance[];
}

export type RelationshipCategory =
  | 'Allies'
  | 'Rivals'
  | 'Bloodline'
  | 'Owes Debt'
  | 'Secretly Betrayed';

export interface RelationshipEdge {
  id: string;
  source: string;
  target: string;
  category: RelationshipCategory;
  label: string;
  activeFromChapter: number;
  brokenAtChapter?: number;
  revealedAtChapter?: number;
  isSecret?: boolean;
}

export interface CausalLink {
  id: string;
  setupSceneId: string;
  payoffSceneId: string;
  setupLabel: string;
  payoffLabel: string;
  subplot?: string;
}

export interface WorldEventBeat {
  id: string;
  chapterNumber: number;
  title: string;
  track: string;
  summary: string;
  color: string;
  sceneId?: string;
  orderIndex?: number;
}

export interface LoreCitation {
  chapterNumber: number;
  paragraphIndex: number;
  sceneId: string;
  label: string;
  excerpt: string;
}

export interface LoreQAEntry {
  id: string;
  query: string;
  scopeLabel: string;
  characterScopeId?: string;
  timestamp: string;
  answer: string;
  citations: LoreCitation[];
}

export interface ProjectPayload {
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
}

export type CoverVariant = 'slate' | 'stone' | 'sage' | 'ink' | 'umber';

export interface BookMeta {
  id: string;
  title: string;
  author: string;
  genre?: string;
  coverVariant: CoverVariant;
  wordCount: number;
  chapterCount: number;
  updatedAt: string;
  createdAt: string;
}

export interface BookRecord extends ProjectPayload {
  id: string;
  genre?: string;
  coverVariant: CoverVariant;
  createdAt: string;
  updatedAt: string;
  activeSceneId?: string;
  expandedNodeIds?: string[];
  typographyOverride?: TypographySettings | null;
  themeOverride?: ThemeMode | null;
  timelineFilters?: TimelineFilterState;
}

export interface LibraryIndex {
  books: BookMeta[];
  lastOpenedBookId: string | null;
}

export interface CreateBookInput {
  title: string;
  author: string;
  genre?: string;
  coverVariant?: CoverVariant;
}

export type ExportFormat = 'markdown' | 'json';

export interface ExportBookResult {
  ok: boolean;
  canceled?: boolean;
  filePath?: string;
  filename: string;
  content: string;
}

export interface AnalyzeParagraphPayload {
  sceneId: string;
  chapterNumber: number;
  paragraphIndex: number;
  text: string;
}

export interface AnalyzeParagraphResult {
  spellingIssues: SpellingIssue[];
  conflicts: CanonConflict[];
}

export interface LoreQueryScope {
  maxChapter: number;
  activeSceneId?: string;
  castIds?: string[];
  characterId?: string;
}

export interface ElectronAPI {
  window: {
    minimize: () => Promise<void>;
    maximize: () => Promise<void>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    getPlatform: () => Promise<string>;
  };
  library: {
    listBooks: () => Promise<LibraryIndex>;
    createBook: (input: CreateBookInput) => Promise<BookRecord>;
    loadBook: (bookId: string) => Promise<BookRecord | null>;
    saveBook: (book: BookRecord) => Promise<{ ok: boolean; savedAt: string }>;
    deleteBook: (bookId: string) => Promise<{ ok: boolean }>;
    duplicateBook: (bookId: string) => Promise<BookRecord | null>;
    exportBook: (bookId: string, format: ExportFormat) => Promise<ExportBookResult>;
    seedSampleBook: () => Promise<BookRecord>;
    getSettings: () => Promise<GlobalSettings>;
    saveSettings: (settings: GlobalSettings) => Promise<{ ok: boolean }>;
  };
  project: {
    load: () => Promise<ProjectPayload>;
    saveScene: (scene: SceneItem) => Promise<{ ok: boolean; savedAt: string }>;
  };
  canon: {
    updateState: (payload: {
      entityId: string;
      attribute: string;
      newValue: string;
      fromChapter: number;
      sceneId: string;
      paragraphIndex: number;
    }) => Promise<{ ok: boolean }>;
    resolveConflict: (payload: {
      conflictId: string;
      resolution: 'update-canon' | 'fix-text' | 'disguise';
    }) => Promise<{ ok: boolean }>;
  };
  ai: {
    analyzeParagraph: (payload: AnalyzeParagraphPayload) => Promise<AnalyzeParagraphResult>;
    askLore: (query: string, scope: LoreQueryScope) => Promise<LoreQAEntry>;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
