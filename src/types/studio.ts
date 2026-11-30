export type ViewTab = 'write' | 'timeline' | 'graph';
export type ThemeMode = 'paper' | 'matte';
export type EditorDisplayMode = 'draft' | 'typeset';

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
