export type ViewTab = 'write' | 'timeline' | 'graph' | 'inbox';
export type AppScreen = 'library' | 'editor';
export type ThemeMode = 'paper' | 'matte' | 'sepia';
export type EditorDisplayMode = 'draft' | 'typeset';
export type SceneTimeMode = 'present' | 'flashback' | 'flashforward' | 'dream' | 'unknown';

export type StoryTimeAnchor =
  | { before: string }
  | { after: string }
  | { between: [string, string] };

export interface StoryTimeOrderItem {
  sceneId: string;
  title: string;
  chapterNumber: number;
  sequenceIndex: number;
  storyTime: number;
  timeMode: SceneTimeMode;
}

export interface SceneTimeSuggestion {
  bookId: string;
  sceneId: string;
  mode: SceneTimeMode;
  confidence: number;
  evidence: string;
  relativeHint?: string | null;
}

export type AttributeKind = 'trait' | 'state' | 'mutable';
export type AttributeCardinality = 'single' | 'multi';

export interface AttributeDefinition {
  key: string;
  label: string;
  kind: AttributeKind;
  cardinality: AttributeCardinality;
  aliases: string[];
  synonyms: Record<string, string>;
  terminalValues: string[];
}

export interface AttributeRegistryConfig {
  version: number;
  attributes: AttributeDefinition[];
}

export type FactCertainty = 'stated' | 'implied' | 'claim' | 'belief';
export type FactScope = 'permanent' | 'current' | 'past';
export type FactStatus = 'active' | 'superseded';

export interface UpsertFactInput {
  id?: string;
  entityId: string;
  attribute: string;
  value: string;
  certainty: FactCertainty;
  claimedBy?: string | null;
  paragraphId?: string | null;
  sourceHash?: string;
  storyTime: number;
  scope?: FactScope;
  evidence: string;
  explicitSupersede?: boolean;
}

export interface EntityStateFact {
  id: string;
  attribute: string;
  value: string;
  valueNorm: string;
  certainty: string;
  scope: string;
  storyTime: number;
  evidence: string;
  paragraphId: string | null;
  kind?: AttributeKind;
  cardinality?: AttributeCardinality;
}

export interface EntityStateSnapshot {
  entityId: string;
  storyTime: number;
  attributes: Record<string, EntityStateFact>;
  multiAttributes?: Record<string, EntityStateFact[]>;
  facts: EntityStateFact[];
}

export interface DossierFactItem {
  id: string;
  attribute: string;
  attributeLabel: string;
  kind: AttributeKind;
  cardinality: AttributeCardinality;
  value: string;
  valueNorm: string;
  certainty: FactCertainty;
  claimedById: string | null;
  claimedByName: string | null;
  scope: FactScope;
  status: FactStatus;
  storyTime: number;
  evidence: string;
  sceneId: string | null;
  chapterNumber: number | null;
  sceneTitle: string | null;
  paragraphId: string | null;
  paragraphIndex: number | null;
  isTerminal?: boolean;
}

export interface DossierClaimItem {
  id: string;
  attribute: string;
  attributeLabel: string;
  value: string;
  valueNorm: string;
  certainty: FactCertainty;
  claimedById: string | null;
  claimedByName: string;
  storyTime: number;
  evidence: string;
  sceneId: string | null;
  chapterNumber: number | null;
  sceneTitle: string | null;
  paragraphId: string | null;
  paragraphIndex: number | null;
}

export interface DossierRelationshipItem {
  id: string;
  otherId: string;
  otherName: string;
  otherCategory: EntityCategory;
  type: string;
  label: string;
  directed: boolean;
  isOutgoing: boolean;
  fromStoryTime: number;
  toStoryTime: number | null;
  brokenAtChapter: number | null;
  revealedAtChapter: number | null;
  isBroken: boolean;
  isSecret: boolean;
  evidence: string;
  sceneId: string | null;
  chapterNumber: number | null;
  sceneTitle: string | null;
  paragraphId: string | null;
  paragraphIndex: number | null;
}

export interface DossierAppearanceItem {
  sceneId: string;
  chapterNumber: number;
  sceneTitle: string;
  storyTime: number;
  timeMode: SceneTimeMode;
  summary: string;
  locationName: string | null;
  evidence: string | null;
  paragraphId: string | null;
  paragraphIndex: number | null;
}

export interface EntityDossier {
  entityId: string;
  entityName: string;
  category: EntityCategory;
  role: string;
  initials: string;
  upToStoryTime: number;
  traits: DossierFactItem[];
  states: DossierFactItem[];
  claims: DossierClaimItem[];
  relationships: DossierRelationshipItem[];
  appearances: DossierAppearanceItem[];
}

export interface SuggestedEntity {
  id: string;
  name: string;
  category: EntityCategory;
  sourceParagraphId: string | null;
  aliases: string[];
}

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

export type SpellingLocale = 'en-US' | 'en-GB';

export interface SpellGrammarSettings {
  dictionaryLocale: SpellingLocale;
  languageToolEnabled: boolean;
  allowFragmentsInFiction: boolean;
  languageToolJarPath?: string;
}

export interface LanguageToolStatus {
  enabled: boolean;
  state: 'disabled' | 'starting' | 'ready' | 'missing-java' | 'missing-jar' | 'error';
  javaAvailable: boolean;
  javaVersion?: string;
  jarFound: boolean;
  jarPath?: string;
  port?: number;
  message: string;
  downloadHint?: string;
}

export type AnalysisMode = 'live' | 'on-chapter-save';

export interface GlobalSettings {
  theme: ThemeMode;
  typography: TypographySettings;
  contradictionThreshold?: number;
  spellGrammar?: SpellGrammarSettings;
  analysisMode?: AnalysisMode;
}

export type TimelineOrderMode = 'story' | 'reading';

export interface TimelineFilterState {
  characterIds: string[];
  matchMode: 'any' | 'all';
  chapterFrom: number;
  chapterTo: number;
  locationId: string;
  povOnly: boolean;
  hideNonMatching: boolean;
  orderMode?: TimelineOrderMode;
}

export interface TimelineEventRecord {
  id: string;
  title: string;
  summary: string;
  storyTime: number;
  chapterNumber: number;
  sequenceIndex: number;
  sceneId: string | null;
  sceneTitle: string | null;
  timeMode: SceneTimeMode;
  paragraphId: string | null;
  paragraphIndex: number | null;
  locationId: string | null;
  locationName: string | null;
  povEntityId: string | null;
  povName: string | null;
  participantIds: string[];
  participantNames: string[];
  track: string;
  color: string;
  orderIndex: number;
  origin: 'extracted' | 'user';
  hasConflict: boolean;
}

export interface DerivedGraphNode {
  id: string;
  name: string;
  initials: string;
  role: string;
  category: EntityCategory;
  appearanceCount: number;
  nodeScale: number;
  status: string;
  hasOpenIssue: boolean;
}

export interface DerivedGraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  label: string;
  directed: boolean;
  fromStoryTime: number;
  toStoryTime: number | null;
  activeFromChapter: number;
  brokenAtChapter: number | null;
  revealedAtChapter: number | null;
  isBroken: boolean;
  isSecret: boolean;
  isRevealed: boolean;
  coOccurrenceCount: number;
  strength: number;
  hasOpenIssue: boolean;
  openIssueIds: string[];
}

export interface DerivedRelationshipGraph {
  upToStoryTime: number;
  nodes: DerivedGraphNode[];
  edges: DerivedGraphEdge[];
}

export interface ProjectDeltaPayload {
  bookId: string;
  changedIds: {
    entities: string[];
    facts: string[];
    events: string[];
    relationships: string[];
    issues: string[];
  };
  removedIds?: {
    events?: string[];
    relationships?: string[];
    issues?: string[];
  };
  entities?: Record<string, EntityRecord>;
  events?: WorldEventBeat[];
  relationships?: RelationshipEdge[];
  issues?: CanonConflict[];
  suggestedEntities?: SuggestedEntity[];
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
  paragraphId?: string;
  word: string;
  suggestion: string;
  suggestions?: string[];
  offset?: number;
  length?: number;
  rule: string;
  message?: string;
  type: 'spelling' | 'grammar';
}

export type VerificationVerdict =
  | 'true_contradiction'
  | 'legit_change'
  | 'different_entity'
  | 'figurative'
  | 'unclear';

export type IntentionalReason = 'disguise' | 'flashback' | 'unreliable_narrator';

export type ConflictResolutionAction =
  | 'update-canon'
  | 'fix-text'
  | 'disguise'
  | 'flashback'
  | 'unreliable_narrator'
  | 'ignore'
  | 'dismiss-maybe';

export type ConflictRuleKind =
  | 'trait_conflict'
  | 'state_conflict'
  | 'terminal_presence'
  | 'impossible_transition';

export type ConfidenceLabel = 'High' | 'Medium' | 'Maybe';

export interface BookPrecisionFeedback {
  acceptedCount: number;
  ignoredCount: number;
  intentionalCount: number;
  tunedThreshold: number;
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
  dbStatus?: 'open' | 'resolved' | 'ignored' | 'accepted_as_canon';
  intentionalKind?: IntentionalReason | null;
  ruleTriggered?: ConflictRuleKind | null;
  ruleExplanation?: string | null;
  reviewedAt?: string | null;
  note?: string;
  suggestedFix?: string;
  confidence?: number;
  verdict?: VerificationVerdict;
  isMaybe?: boolean;
  issueSignature?: string;
  evidenceA?: string;
  sceneAId?: string | null;
  paragraphAIndex?: number | null;
  sourceBookId?: string | null;
  sourceBookTitle?: string | null;
  sourceBookOrder?: number | null;
}

export interface SceneItem {
  id: string;
  parentId: string;
  type: 'scene';
  title: string;
  chapterNumber: number;
  sequenceIndex: number;
  storyTime?: number;
  timeMode?: SceneTimeMode;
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
  seriesId?: string | null;
  seriesOrder?: number | null;
  seriesName?: string | null;
}

export interface SeriesRecord {
  id: string;
  name: string;
  description?: string;
  bookIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SeriesCanonEntityEntry {
  name: string;
  category: EntityCategory;
  role: string;
  aliases: string[];
  booksPresent: Array<{
    bookId: string;
    bookTitle: string;
    bookOrder: number;
    entityId: string;
  }>;
  facts: Array<{
    bookId: string;
    bookTitle: string;
    bookOrder: number;
    globalStoryTime: number;
    attribute: string;
    value: string;
    scope: FactScope;
    certainty: FactCertainty;
    evidence: string;
    chapterNumber: number;
  }>;
}

export interface SeriesSharedCanon {
  series: SeriesRecord;
  books: Array<{ bookId: string; title: string; order: number }>;
  entities: SeriesCanonEntityEntry[];
}

export interface BookRecord extends ProjectPayload {
  id: string;
  genre?: string;
  coverVariant: CoverVariant;
  createdAt: string;
  updatedAt: string;
  seriesId?: string | null;
  seriesOrder?: number | null;
  activeSceneId?: string;
  expandedNodeIds?: string[];
  typographyOverride?: TypographySettings | null;
  themeOverride?: ThemeMode | null;
  timelineFilters?: TimelineFilterState;
}

export interface LibraryIndex {
  books: BookMeta[];
  lastOpenedBookId: string | null;
  series?: SeriesRecord[];
}

export interface CreateBookInput {
  title: string;
  author: string;
  genre?: string;
  coverVariant?: CoverVariant;
}

export type ExportFormat = 'markdown' | 'json' | 'docx' | 'mythos';

export type ProviderType = 'ollama' | 'openai-compatible' | 'anthropic';
export type ModelRole = 'extraction' | 'verification' | 'askStory' | 'embeddings';
export type StructuredOutputMode = 'auto' | 'strict-schema' | 'prompt-only';

export type ProviderErrorKind =
  | 'server-not-running'
  | 'model-not-found'
  | 'model-not-loaded'
  | 'context-overflow'
  | 'timeout'
  | 'unsupported-structured-output'
  | 'invalid-output';

export interface ProviderErrorInfo {
  kind: ProviderErrorKind;
  message: string;
  fixSuggestion: string;
  transient: boolean;
  statusCode?: number;
  providerId?: string;
  model?: string;
}

export interface ProviderConfigPublic {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  hasApiKey: boolean;
  maskedApiKey: string | null;
  enabled: boolean;
}

export interface ProviderConfigInput {
  id?: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  enabled?: boolean;
}

export interface RoleAssignment {
  providerId: string;
  model: string;
  contextLength?: number;
  maxOutputTokens?: number;
  temperature?: number;
  requestTimeoutMs?: number;
  coldStartTimeoutMs?: number;
  minTimeoutMs?: number;
  maxTimeoutMs?: number;
  structuredOutputMode?: StructuredOutputMode;
  keepAlive?: string;
}

export interface AllowedHostEntry {
  origin: string;
  kind: 'local' | 'trusted-lan' | 'cloud';
  providerNames: string[];
}

export interface DiagnosticErrorEntry {
  id: string;
  timestamp: string;
  level: 'warn' | 'error';
  scope: string;
  event: string;
  message: string;
  code?: string;
}

export interface DiagnosticsReport {
  generatedAt: string;
  appVersion: string;
  platform: string;
  electronVersion?: string;
  nodeVersion?: string;
  workerState: {
    alive: boolean;
    totalRestarts: number;
    consecutiveAttempts: number;
    lastRestartAt: string | null;
    lastRestartReason: string | null;
  };
  privacy: PrivacyStatusReport;
  providers: Array<
    ProviderConfigPublic & {
      health: ProviderHealth;
    }
  >;
  roles: Record<ModelRole, RoleAssignment>;
  structuredOutputWarnings: Record<string, boolean>;
  queueState: {
    bookId: string | null;
    pendingCount: number;
    runningCount: number;
    failedCount: number;
    pausedReason?: QueuePauseReason | null;
    pausedMessage?: string | null;
  };
  database: {
    bookId: string | null;
    filePath: string | null;
    sizeBytes: number | null;
    totalLibraryBytes: number;
    bookCount: number;
    integrityOk: boolean | null;
    quickCheckResult: string | null;
    schemaVersion: number | null;
    expectedVersion: number;
  };
  logFilePath: string;
  recentErrors: DiagnosticErrorEntry[];
}

export interface PrivacyStatusReport {
  blockAllNetwork: boolean;
  localOnly: boolean;
  hasCloudProviderAssigned: boolean;
  allowedHosts: AllowedHostEntry[];
  statement: string;
  telemetryEnabled: false;
}

export type WarmupStatusState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'not-loaded'
  | 'failed'
  | 'bypassed';

export interface WarmupStatus {
  status: WarmupStatusState;
  providerId: string;
  model: string;
  message: string;
  latencyMs?: number;
  tokensPerSec?: number;
  updatedAt: string;
}

export type ModelSpeedVerdict = 'fast' | 'background' | 'too-slow';

export type QueuePauseReason =
  | 'no-model'
  | 'model-unreachable'
  | 'model-not-loaded'
  | 'user-paused'
  | 'too-slow'
  | 'warmup-required';

export interface ModelsSettingsState {
  localOnly: boolean;
  blockAllNetwork: boolean;
  trustedLanHosts: string[];
  onboardingCompleted: boolean;
  keychainAvailable: boolean;
  providers: ProviderConfigPublic[];
  roles: Record<ModelRole, RoleAssignment>;
  structuredOutputWarnings?: Record<string, boolean>;
  reasoningWarnings?: Record<string, boolean>;
  measuredTokensPerSec?: number;
}

export interface DetectedLocalProvider {
  kind: 'ollama' | 'lmstudio';
  name: string;
  baseUrl: string;
  latencyMs: number;
  models: ModelInfo[];
  recommendedExtractionModel: string | null;
  recommendedEmbeddingsModel: string | null;
}

export interface RoleTestResult {
  role: ModelRole;
  ok: boolean;
  latencyMs: number;
  contextLength?: number;
  loadedContextLength?: number;
  structuredOutputEnforced?: boolean;
  message: string;
  errorInfo?: ProviderErrorInfo;
}

export interface OnboardingExtractionTestResult {
  ok: boolean;
  latencyMs: number;
  tokensPerSec?: number;
  speedVerdict?: ModelSpeedVerdict;
  speedMessage?: string;
  recommendedAnalysisMode?: AnalysisMode;
  isReasoningModel?: boolean;
  reasoningWarning?: string;
  sampleParagraph: string;
  facts: Array<{ entity: string; attribute: string; value: string; evidence: string }>;
  entities: Array<{ surface: string; category: string }>;
  error?: string;
  errorInfo?: ProviderErrorInfo;
}

export interface ModelInfo {
  id: string;
  name: string;
  type?: 'llm' | 'vlm' | 'embeddings' | 'unknown';
  state?: 'loaded' | 'not-loaded' | 'unknown';
  maxContextLength?: number;
  loadedContextLength?: number;
  capabilities?: string[];
}

export interface ProviderHealth {
  ok: boolean;
  providerId?: string;
  latencyMs: number;
  modelsCount?: number;
  error?: string;
  errorInfo?: ProviderErrorInfo;
  checkedAt: string;
}

export interface OllamaPullProgress {
  providerId: string;
  model: string;
  status: string;
  completed?: number;
  total?: number;
  percent?: number;
  done?: boolean;
  error?: string;
}

export interface ParagraphSyncItem {
  pid: string;
  idx: number;
  text: string;
}

export interface SyncParagraphsPayload {
  bookId: string;
  sceneId: string;
  activePid?: string | null;
  paragraphs: ParagraphSyncItem[];
}

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface JobSummary {
  id: string;
  type: string;
  sceneId?: string;
  sceneTitle?: string;
  chapterNumber?: number;
  paragraphId?: string;
  paragraphIdx?: number;
  textPreview?: string;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts?: number;
  error?: string;
  errorReason?: string;
  startedAt?: string;
  createdAt: string;
}

export interface JobQueueSnapshot {
  bookId: string;
  pendingCount: number;
  runningCount: number;
  failedCount: number;
  completedCount?: number;
  pausedReason?: QueuePauseReason | null;
  pausedMessage?: string | null;
  activeModel?: string;
  activeProviderId?: string;
  activeProviderName?: string;
  tokensPerSec?: number | null;
  warmupState?: WarmupStatus;
  consecutiveTimeouts?: number;
  jobs: JobSummary[];
}

export interface WorkerStatusEvent {
  state: 'ready' | 'restarting' | 'restarted' | 'failed';
  attempt: number;
  maxAttempts: number;
  message?: string;
  fatal?: boolean;
}

export interface ExportBookResult {
  ok: boolean;
  canceled?: boolean;
  filePath?: string;
  filename: string;
  content: string;
  contentBase64?: string;
}

export type ImportSourceKind = 'docx' | 'md' | 'txt' | 'paste';

export type ChapterBreakReason =
  | 'heading-keyword'
  | 'h1'
  | 'h2'
  | 'page-break'
  | 'scene-break'
  | 'single-chapter'
  | 'manual';

export interface ImportedSceneDraft {
  id: string;
  title: string;
  contentHtml: string;
  wordCount: number;
  paragraphCount: number;
}

export interface ImportedChapterDraft {
  id: string;
  title: string;
  chapterNumber: number;
  sourceHeading?: string;
  breakReason: ChapterBreakReason;
  scenes: ImportedSceneDraft[];
  wordCount: number;
  previewExcerpt: string;
}

export interface ManuscriptImportPreview {
  sourceKind: ImportSourceKind;
  sourceName: string;
  suggestedTitle: string;
  chapters: ImportedChapterDraft[];
  totalWords: number;
  warnings: string[];
}

export interface ImportProgressEvent {
  jobId: string;
  stage: 'reading' | 'parsing' | 'splitting' | 'saving' | 'done' | 'error';
  percent: number;
  message: string;
  processedBlocks?: number;
  totalBlocks?: number;
}

export interface CommitImportInput {
  title: string;
  author: string;
  genre?: string;
  coverVariant?: CoverVariant;
  chapters: Array<{
    title: string;
    chapterNumber: number;
    scenes: Array<{
      title: string;
      contentHtml: string;
    }>;
  }>;
}

export interface BookBackupInfo {
  id: string;
  filename: string;
  createdAt: string;
  sizeBytes: number;
  integrityOk: boolean;
}

export interface BookIntegrityReport {
  ok: boolean;
  bookId: string;
  quickCheckResult: string;
  schemaVersion: number;
  expectedVersion: number;
  error?: string;
  backups: BookBackupInfo[];
}

export interface RebuildProgressEvent {
  bookId: string;
  state: 'idle' | 'running' | 'paused' | 'cancelled' | 'done' | 'error';
  totalParagraphs: number;
  completedParagraphs: number;
  remainingParagraphs: number;
  failedParagraphs: number;
  percent: number;
  message: string;
}

export type ScanMode = 'quick' | 'full';

export interface BookScanChapterProgress {
  chapterId: string;
  chapterNumber: number;
  title: string;
  totalParagraphs: number;
  completedParagraphs: number;
  status: 'pending' | 'running' | 'done';
}

export interface BookScanEstimate {
  bookId: string;
  totalParagraphs: number;
  pendingParagraphs: number;
  totalWords: number;
  measuredTokensPerSec: number | null;
  quickEstimatedSeconds: number;
  fullEstimatedSeconds: number;
  chapters: Array<{
    chapterNumber: number;
    title: string;
    paragraphCount: number;
    wordCount: number;
  }>;
}

export interface BookScanProgress {
  bookId: string;
  mode: ScanMode;
  state:
    | 'idle'
    | 'scanning'
    | 'paused'
    | 'cancelled'
    | 'entity-review'
    | 'checking-continuity'
    | 'done'
    | 'error';
  totalParagraphs: number;
  completedParagraphs: number;
  percent: number;
  pausedReason?: QueuePauseReason | 'user' | null;
  pausedMessage?: string | null;
  chapters: BookScanChapterProgress[];
  unreviewedEntityCount: number;
  issuesFound?: number;
}

export interface EntityMergeSuggestion {
  suggestedId: string;
  suggestedName: string;
  suggestedCategory: EntityCategory;
  targetEntityId: string;
  targetName: string;
  reason: string;
  confidence: number;
}

export interface EntityReviewBundle {
  suggested: SuggestedEntity[];
  confirmed: Array<{
    id: string;
    name: string;
    category: EntityCategory;
    role: string;
    initials: string;
    aliases: string[];
  }>;
  mergeSuggestions: EntityMergeSuggestion[];
}

export interface BulkEntityReviewInput {
  confirmIds?: string[];
  mergePairs?: Array<{ suggestedId: string; targetEntityId: string }>;
  ignoreIds?: string[];
}

export interface LoreQueryScope {
  bookId?: string;
  maxChapter: number;
  activeSceneId?: string;
  castIds?: string[];
  characterId?: string;
  queryId?: string;
}

export interface AskStoryStreamChunk {
  bookId: string;
  queryId: string;
  token: string;
  done: boolean;
  entry?: LoreQAEntry;
}

export interface ChapterEndState {
  who_is_alive: Array<{ entity: string; status: string }>;
  locations: Array<{ entity: string; location: string }>;
  secrets_known: Array<{ holder: string; secret: string }>;
  open_threads: string[];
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
    pickAndParseManuscript: (opts?: {
      jobId?: string;
    }) => Promise<{ canceled?: boolean; preview?: ManuscriptImportPreview; error?: string }>;
    parseManuscriptText: (input: {
      kind: 'md' | 'txt' | 'paste';
      title?: string;
      text: string;
      jobId?: string;
    }) => Promise<ManuscriptImportPreview>;
    commitImportedBook: (
      input: CommitImportInput,
      jobId?: string
    ) => Promise<BookRecord>;
    onImportProgress: (cb: (ev: ImportProgressEvent) => void) => () => void;
    checkBookIntegrity: (bookId: string) => Promise<BookIntegrityReport>;
    listBackups: (bookId: string) => Promise<BookBackupInfo[]>;
    createBackup: (bookId: string) => Promise<BookBackupInfo | null>;
    restoreBackup: (bookId: string, filename: string) => Promise<BookRecord | null>;
    pickAndImportBookPackage: () => Promise<{
      canceled?: boolean;
      book?: BookRecord;
      error?: string;
    }>;
    seedSampleBook: () => Promise<BookRecord>;
    getSettings: () => Promise<GlobalSettings>;
    saveSettings: (settings: GlobalSettings) => Promise<{ ok: boolean }>;
  };
  project: {
    load: () => Promise<ProjectPayload>;
    saveScene: (scene: SceneItem) => Promise<{ ok: boolean; savedAt: string }>;
  };
  models: {
    getSettings: () => Promise<ModelsSettingsState>;
    saveProvider: (input: ProviderConfigInput) => Promise<ModelsSettingsState>;
    deleteProvider: (providerId: string) => Promise<ModelsSettingsState>;
    setLocalOnly: (localOnly: boolean) => Promise<ModelsSettingsState>;
    setBlockAllNetwork: (blockAllNetwork: boolean) => Promise<ModelsSettingsState>;
    getPrivacyReport: () => Promise<PrivacyStatusReport>;
    setTrustedLanHosts: (hosts: string[]) => Promise<ModelsSettingsState>;
    setOnboardingCompleted: (completed: boolean) => Promise<ModelsSettingsState>;
    assignRole: (role: ModelRole, assignment: RoleAssignment) => Promise<ModelsSettingsState>;
    listModels: (providerId: string) => Promise<ModelInfo[]>;
    testConnection: (providerId: string) => Promise<ProviderHealth>;
    testRole: (role: ModelRole) => Promise<RoleTestResult>;
    detectLocalProviders: () => Promise<DetectedLocalProvider[]>;
    testSampleExtraction: (
      providerId: string,
      model: string
    ) => Promise<OnboardingExtractionTestResult>;
    checkActiveHealth: () => Promise<ProviderHealth>;
    pullOllamaModel: (
      providerId: string,
      model: string
    ) => Promise<{ ok: boolean; error?: string }>;
    onPullProgress: (cb: (progress: OllamaPullProgress) => void) => () => void;
    warmupExtraction: (opts?: { force?: boolean }) => Promise<WarmupStatus>;
    bypassWarmup: () => Promise<WarmupStatus>;
    getWarmupStatus: () => Promise<WarmupStatus>;
    onWarmupStatus: (cb: (status: WarmupStatus) => void) => () => void;
  };
  jobs: {
    syncParagraphs: (payload: SyncParagraphsPayload) => Promise<JobQueueSnapshot>;
    rescanChapter: (bookId: string, chapterNumber: number) => Promise<JobQueueSnapshot>;
    rescanBook: (bookId: string) => Promise<JobQueueSnapshot>;
    retryJob: (bookId: string, jobId: string) => Promise<JobQueueSnapshot>;
    retryAllFailed: (bookId: string) => Promise<JobQueueSnapshot>;
    pauseQueue: (bookId: string) => Promise<JobQueueSnapshot>;
    resumeQueue: (bookId: string) => Promise<JobQueueSnapshot>;
    clearCompleted: (bookId: string) => Promise<JobQueueSnapshot>;
    reduceContextAndResume: (bookId: string) => Promise<JobQueueSnapshot>;
    getBookScanEstimate: (bookId: string) => Promise<BookScanEstimate>;
    startBookScan: (
      bookId: string,
      mode: ScanMode,
      opts?: { reviewEntitiesBeforeChecks?: boolean }
    ) => Promise<BookScanProgress>;
    pauseBookScan: (bookId: string) => Promise<BookScanProgress>;
    resumeBookScan: (bookId: string) => Promise<BookScanProgress>;
    cancelBookScan: (bookId: string) => Promise<BookScanProgress>;
    getBookScanProgress: (bookId: string) => Promise<BookScanProgress>;
    finishEntityReview: (bookId: string) => Promise<BookScanProgress>;
    onScanProgress: (cb: (ev: BookScanProgress) => void) => () => void;
    rebuildAnalysis: (bookId: string) => Promise<RebuildProgressEvent>;
    cancelRebuildAnalysis: (bookId: string) => Promise<RebuildProgressEvent>;
    resumeRebuildAnalysis: (bookId: string) => Promise<RebuildProgressEvent>;
    getRebuildProgress: (bookId: string) => Promise<RebuildProgressEvent>;
    onRebuildProgress: (cb: (ev: RebuildProgressEvent) => void) => () => void;
    flushChapterSummary: (bookId: string, chapterNumber: number) => Promise<{ ok: boolean }>;
    getStatus: (bookId: string) => Promise<JobQueueSnapshot>;
    onStatusChanged: (cb: (snapshot: JobQueueSnapshot) => void) => () => void;
  };
  storyTime: {
    placeScene: (
      bookId: string,
      sceneId: string,
      mode: SceneTimeMode,
      anchor?: StoryTimeAnchor
    ) => Promise<StoryTimeOrderItem[]>;
    getStoryTimeOrder: (bookId: string) => Promise<StoryTimeOrderItem[]>;
    getStateAt: (
      bookId: string,
      entityId: string,
      storyTime: number
    ) => Promise<EntityStateSnapshot>;
    onTimeSuggestion: (cb: (suggestion: SceneTimeSuggestion) => void) => () => void;
  };
  entities: {
    getSuggested: (bookId: string) => Promise<SuggestedEntity[]>;
    getReviewBundle: (bookId: string) => Promise<EntityReviewBundle>;
    bulkResolveSuggested: (
      bookId: string,
      input: BulkEntityReviewInput
    ) => Promise<EntityReviewBundle>;
    confirmSuggested: (bookId: string, entityId: string) => Promise<SuggestedEntity[]>;
    mergeSuggested: (
      bookId: string,
      suggestedId: string,
      targetEntityId: string
    ) => Promise<SuggestedEntity[]>;
    ignoreSuggested: (bookId: string, entityId: string) => Promise<SuggestedEntity[]>;
    onSuggestedChanged: (
      cb: (payload: { bookId: string; suggested: SuggestedEntity[] }) => void
    ) => () => void;
  };
  facts: {
    getRegistry: () => Promise<AttributeRegistryConfig>;
    saveRegistry: (config: AttributeRegistryConfig) => Promise<AttributeRegistryConfig>;
    resetRegistry: () => Promise<AttributeRegistryConfig>;
    getStateAt: (
      bookId: string,
      entityId: string,
      storyTime: number
    ) => Promise<EntityStateSnapshot>;
    getEntityDossier: (
      bookId: string,
      entityId: string,
      upToStoryTime: number
    ) => Promise<EntityDossier | null>;
    upsertFact: (bookId: string, input: UpsertFactInput) => Promise<{ id: string }>;
  };
  canon: {
    getIssues: (bookId: string) => Promise<CanonConflict[]>;
    getPrecisionFeedback: (bookId: string) => Promise<BookPrecisionFeedback>;
    updateState: (payload: {
      bookId?: string;
      entityId: string;
      attribute: string;
      newValue: string;
      fromChapter: number;
      sceneId: string;
      paragraphIndex: number;
    }) => Promise<{ ok: boolean; issues?: CanonConflict[] }>;
    resolveConflict: (payload: {
      bookId?: string;
      conflictId: string;
      resolution: ConflictResolutionAction;
    }) => Promise<{
      ok: boolean;
      issues?: CanonConflict[];
      precisionFeedback?: BookPrecisionFeedback;
    }>;
    onIssuesChanged: (
      cb: (payload: { bookId: string; issues: CanonConflict[] }) => void
    ) => () => void;
  };
  series: {
    list: () => Promise<SeriesRecord[]>;
    create: (input: {
      name: string;
      description?: string;
      bookIds?: string[];
    }) => Promise<SeriesRecord>;
    update: (
      seriesId: string,
      patch: { name?: string; description?: string; bookIds?: string[] }
    ) => Promise<SeriesRecord | null>;
    delete: (seriesId: string) => Promise<{ ok: boolean }>;
    assignBook: (
      bookId: string,
      seriesId: string | null,
      order?: number
    ) => Promise<LibraryIndex>;
    getSharedCanon: (seriesId: string) => Promise<SeriesSharedCanon | null>;
  };
  timeline: {
    queryEvents: (
      bookId: string,
      filter: Partial<TimelineFilterState>
    ) => Promise<TimelineEventRecord[]>;
    addManualEvent: (
      bookId: string,
      input: {
        chapterNumber: number;
        title: string;
        summary: string;
        track?: string;
        sceneId?: string;
        locationId?: string | null;
        participantIds?: string[];
      }
    ) => Promise<TimelineEventRecord>;
    updateEvent: (
      bookId: string,
      eventId: string,
      patch: {
        chapterNumber?: number;
        title?: string;
        summary?: string;
        track?: string;
        sceneId?: string | null;
        locationId?: string | null;
        participantIds?: string[];
      }
    ) => Promise<TimelineEventRecord | null>;
    reorderEvents: (
      bookId: string,
      draggedId: string,
      targetId: string,
      orderMode?: TimelineOrderMode
    ) => Promise<TimelineEventRecord[]>;
  };
  graph: {
    getDerived: (
      bookId: string,
      upToStoryTime: number
    ) => Promise<DerivedRelationshipGraph>;
  };
  delta: {
    onProjectDelta: (cb: (delta: ProjectDeltaPayload) => void) => () => void;
  };
  writing: {
    getSceneIssues: (bookId: string, sceneId: string) => Promise<SpellingIssue[]>;
    addToDictionary: (
      bookId: string,
      word: string
    ) => Promise<{ ok: boolean }>;
    ignoreIssue: (
      bookId: string,
      sceneId: string,
      issueId: string,
      word: string,
      rule?: string
    ) => Promise<{ ok: boolean }>;
    recheckScene: (bookId: string, sceneId: string) => Promise<SpellingIssue[]>;
    getBookDictionary: (
      bookId: string
    ) => Promise<Array<{ word: string; kind: 'custom' | 'ignored'; createdAt: string }>>;
    removeFromDictionary: (bookId: string, word: string) => Promise<{ ok: boolean }>;
    getLanguageToolStatus: () => Promise<LanguageToolStatus>;
    onIssuesChanged: (
      cb: (payload: { bookId: string; sceneId: string; issues: SpellingIssue[] }) => void
    ) => () => void;
  };
  worker: {
    onStatus: (cb: (status: WorkerStatusEvent) => void) => () => void;
  };
  diagnostics: {
    getReport: (bookId?: string | null) => Promise<DiagnosticsReport>;
  };
  ai: {
    askLore: (query: string, scope: LoreQueryScope) => Promise<LoreQAEntry | null>;
    onAskStoryStream: (cb: (chunk: AskStoryStreamChunk) => void) => () => void;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
