import path from 'path';
import { Worker } from 'worker_threads';
import type {
  AskStoryStreamChunk,
  AttributeRegistryConfig,
  BookRecord,
  CanonConflict,
  CreateBookInput,
  DerivedRelationshipGraph,
  EntityDossier,
  EntityStateSnapshot,
  ExportBookResult,
  ExportFormat,
  GlobalSettings,
  JobQueueSnapshot,
  LanguageToolStatus,
  LibraryIndex,
  LoreQAEntry,
  LoreQueryScope,
  ModelInfo,
  ModelRole,
  ModelsSettingsState,
  OllamaPullProgress,
  ProjectDeltaPayload,
  ProjectPayload,
  ProviderConfigInput,
  ProviderHealth,
  RoleAssignment,
  SceneItem,
  SceneTimeMode,
  SceneTimeSuggestion,
  SpellingIssue,
  StoryTimeAnchor,
  StoryTimeOrderItem,
  SuggestedEntity,
  SyncParagraphsPayload,
  TimelineEventRecord,
  TimelineFilterState,
  TimelineOrderMode,
  UpsertFactInput,
} from '../../src/types/studio';
import type { FtsSearchHit } from './db';
import type {
  WorkerEvent,
  WorkerMethod,
  WorkerRequest,
  WorkerResponse,
} from './worker';

export class BackendClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  private pullListeners = new Set<(progress: OllamaPullProgress) => void>();
  private jobStatusListeners = new Set<(snapshot: JobQueueSnapshot) => void>();
  private timeSuggestionListeners = new Set<(suggestion: SceneTimeSuggestion) => void>();
  private suggestedEntityListeners = new Set<
    (payload: { bookId: string; suggested: SuggestedEntity[] }) => void
  >();
  private issuesChangedListeners = new Set<
    (payload: { bookId: string; issues: CanonConflict[] }) => void
  >();
  private projectDeltaListeners = new Set<
    (delta: ProjectDeltaPayload) => void
  >();
  private askStoryStreamListeners = new Set<
    (chunk: AskStoryStreamChunk) => void
  >();
  private writingIssuesListeners = new Set<
    (payload: { bookId: string; sceneId: string; issues: SpellingIssue[] }) => void
  >();

  constructor(userDataPath: string, workerScriptPath?: string) {
    const scriptPath = workerScriptPath || path.join(__dirname, 'worker.js');
    this.worker = new Worker(scriptPath, {
      workerData: { userDataPath },
    });

    this.worker.on('message', (msg: WorkerResponse | WorkerEvent) => {
      if (msg.type === 'event') {
        if (msg.channel === 'models:pullProgress') {
          this.pullListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'jobs:statusChanged') {
          this.jobStatusListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'storyTime:suggestion') {
          this.timeSuggestionListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'entities:suggestedChanged') {
          this.suggestedEntityListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'issues:changed') {
          this.issuesChangedListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'project:delta') {
          this.projectDeltaListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'askStory:stream') {
          this.askStoryStreamListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'writing:issuesChanged') {
          this.writingIssuesListeners.forEach((cb) => cb(msg.payload));
        }
        return;
      }

      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Backend worker error'));
      }
    });

    this.worker.on('error', (err) => {
      for (const [, entry] of this.pending) {
        entry.reject(err);
      }
      this.pending.clear();
    });
  }

  private call<T>(method: WorkerMethod, ...args: unknown[]): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req: WorkerRequest = { id, method, args };
      this.worker.postMessage(req);
    });
  }

  onPullProgress(cb: (progress: OllamaPullProgress) => void): () => void {
    this.pullListeners.add(cb);
    return () => {
      this.pullListeners.delete(cb);
    };
  }

  onJobStatusChanged(cb: (snapshot: JobQueueSnapshot) => void): () => void {
    this.jobStatusListeners.add(cb);
    return () => {
      this.jobStatusListeners.delete(cb);
    };
  }

  onSceneTimeSuggestion(cb: (suggestion: SceneTimeSuggestion) => void): () => void {
    this.timeSuggestionListeners.add(cb);
    return () => {
      this.timeSuggestionListeners.delete(cb);
    };
  }

  onSuggestedEntitiesChanged(
    cb: (payload: { bookId: string; suggested: SuggestedEntity[] }) => void
  ): () => void {
    this.suggestedEntityListeners.add(cb);
    return () => {
      this.suggestedEntityListeners.delete(cb);
    };
  }

  onIssuesChanged(
    cb: (payload: { bookId: string; issues: CanonConflict[] }) => void
  ): () => void {
    this.issuesChangedListeners.add(cb);
    return () => {
      this.issuesChangedListeners.delete(cb);
    };
  }

  onProjectDelta(cb: (delta: ProjectDeltaPayload) => void): () => void {
    this.projectDeltaListeners.add(cb);
    return () => {
      this.projectDeltaListeners.delete(cb);
    };
  }

  onAskStoryStream(cb: (chunk: AskStoryStreamChunk) => void): () => void {
    this.askStoryStreamListeners.add(cb);
    return () => {
      this.askStoryStreamListeners.delete(cb);
    };
  }

  onWritingIssuesChanged(
    cb: (payload: { bookId: string; sceneId: string; issues: SpellingIssue[] }) => void
  ): () => void {
    this.writingIssuesListeners.add(cb);
    return () => {
      this.writingIssuesListeners.delete(cb);
    };
  }

  setSecrets(secrets: Record<string, string>): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>('setSecrets', secrets);
  }

  listBooks(): Promise<LibraryIndex> {
    return this.call<LibraryIndex>('listBooks');
  }

  createBook(input: CreateBookInput): Promise<BookRecord> {
    return this.call<BookRecord>('createBook', input);
  }

  openBook(bookId: string): Promise<BookRecord | null> {
    return this.call<BookRecord | null>('openBook', bookId);
  }

  saveBook(book: BookRecord): Promise<{ ok: boolean; savedAt: string }> {
    return this.call<{ ok: boolean; savedAt: string }>('saveBook', book);
  }

  saveScene(
    scene: SceneItem,
    bookId?: string | null
  ): Promise<{ ok: boolean; savedAt: string }> {
    return this.call<{ ok: boolean; savedAt: string }>('saveScene', scene, bookId);
  }

  loadProject(bookId?: string | null): Promise<ProjectPayload> {
    return this.call<ProjectPayload>('loadProject', bookId);
  }

  deleteBook(bookId: string): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>('deleteBook', bookId);
  }

  duplicateBook(bookId: string): Promise<BookRecord | null> {
    return this.call<BookRecord | null>('duplicateBook', bookId);
  }

  exportBook(bookId: string, format: ExportFormat): Promise<ExportBookResult> {
    return this.call<ExportBookResult>('exportBook', bookId, format);
  }

  seedSampleBook(): Promise<BookRecord> {
    return this.call<BookRecord>('seedSampleBook');
  }

  getSettings(): Promise<GlobalSettings> {
    return this.call<GlobalSettings>('getSettings');
  }

  saveSettings(settings: GlobalSettings): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>('saveSettings', settings);
  }

  searchParagraphsFts(
    bookId: string,
    query: string,
    limit?: number
  ): Promise<FtsSearchHit[]> {
    return this.call<FtsSearchHit[]>('searchParagraphsFts', bookId, query, limit);
  }

  modelsGetSettings(): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>('modelsGetSettings');
  }

  modelsSaveProvider(input: ProviderConfigInput): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>('modelsSaveProvider', input);
  }

  modelsDeleteProvider(providerId: string): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>('modelsDeleteProvider', providerId);
  }

  modelsSetLocalOnly(localOnly: boolean): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>('modelsSetLocalOnly', localOnly);
  }

  modelsAssignRole(
    role: ModelRole,
    assignment: RoleAssignment
  ): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>('modelsAssignRole', role, assignment);
  }

  modelsListModels(providerId: string): Promise<ModelInfo[]> {
    return this.call<ModelInfo[]>('modelsListModels', providerId);
  }

  modelsTestConnection(providerId: string): Promise<ProviderHealth> {
    return this.call<ProviderHealth>('modelsTestConnection', providerId);
  }

  modelsCheckActiveHealth(): Promise<ProviderHealth> {
    return this.call<ProviderHealth>('modelsCheckActiveHealth');
  }

  modelsPullOllamaModel(
    providerId: string,
    model: string
  ): Promise<{ ok: boolean; error?: string }> {
    return this.call<{ ok: boolean; error?: string }>(
      'modelsPullOllamaModel',
      providerId,
      model
    );
  }

  jobsSyncParagraphs(payload: SyncParagraphsPayload): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsSyncParagraphs', payload);
  }

  jobsRescanChapter(bookId: string, chapterNumber: number): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsRescanChapter', bookId, chapterNumber);
  }

  jobsRescanBook(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsRescanBook', bookId);
  }

  jobsGetStatus(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsGetStatus', bookId);
  }

  storyTimePlaceScene(
    bookId: string,
    sceneId: string,
    mode: SceneTimeMode,
    anchor?: StoryTimeAnchor
  ): Promise<StoryTimeOrderItem[]> {
    return this.call<StoryTimeOrderItem[]>(
      'storyTimePlaceScene',
      bookId,
      sceneId,
      mode,
      anchor
    );
  }

  storyTimeGetOrder(bookId: string): Promise<StoryTimeOrderItem[]> {
    return this.call<StoryTimeOrderItem[]>('storyTimeGetOrder', bookId);
  }

  storyTimeGetStateAt(
    bookId: string,
    entityId: string,
    storyTime: number
  ): Promise<EntityStateSnapshot> {
    return this.call<EntityStateSnapshot>(
      'storyTimeGetStateAt',
      bookId,
      entityId,
      storyTime
    );
  }

  entitiesGetSuggested(bookId: string): Promise<SuggestedEntity[]> {
    return this.call<SuggestedEntity[]>('entitiesGetSuggested', bookId);
  }

  entitiesConfirmSuggested(
    bookId: string,
    entityId: string
  ): Promise<SuggestedEntity[]> {
    return this.call<SuggestedEntity[]>('entitiesConfirmSuggested', bookId, entityId);
  }

  entitiesMergeSuggested(
    bookId: string,
    suggestedId: string,
    targetEntityId: string
  ): Promise<SuggestedEntity[]> {
    return this.call<SuggestedEntity[]>(
      'entitiesMergeSuggested',
      bookId,
      suggestedId,
      targetEntityId
    );
  }

  entitiesIgnoreSuggested(
    bookId: string,
    entityId: string
  ): Promise<SuggestedEntity[]> {
    return this.call<SuggestedEntity[]>('entitiesIgnoreSuggested', bookId, entityId);
  }

  factsGetRegistry(): Promise<AttributeRegistryConfig> {
    return this.call<AttributeRegistryConfig>('factsGetRegistry');
  }

  factsSaveRegistry(
    config: AttributeRegistryConfig
  ): Promise<AttributeRegistryConfig> {
    return this.call<AttributeRegistryConfig>('factsSaveRegistry', config);
  }

  factsResetRegistry(): Promise<AttributeRegistryConfig> {
    return this.call<AttributeRegistryConfig>('factsResetRegistry');
  }

  factsGetStateAt(
    bookId: string,
    entityId: string,
    storyTime: number
  ): Promise<EntityStateSnapshot> {
    return this.call<EntityStateSnapshot>(
      'factsGetStateAt',
      bookId,
      entityId,
      storyTime
    );
  }

  factsGetEntityDossier(
    bookId: string,
    entityId: string,
    upToStoryTime: number
  ): Promise<EntityDossier | null> {
    return this.call<EntityDossier | null>(
      'factsGetEntityDossier',
      bookId,
      entityId,
      upToStoryTime
    );
  }

  factsUpsertFact(
    bookId: string,
    input: UpsertFactInput
  ): Promise<{ id: string }> {
    return this.call<{ id: string }>('factsUpsertFact', bookId, input);
  }

  canonGetIssues(bookId: string): Promise<CanonConflict[]> {
    return this.call<CanonConflict[]>('canonGetIssues', bookId);
  }

  canonUpdateState(payload: {
    bookId?: string;
    entityId: string;
    attribute: string;
    newValue: string;
    fromChapter: number;
    sceneId: string;
    paragraphIndex: number;
  }): Promise<{ ok: boolean; issues?: CanonConflict[] }> {
    return this.call<{ ok: boolean; issues?: CanonConflict[] }>(
      'canonUpdateState',
      payload
    );
  }

  canonResolveConflict(payload: {
    bookId?: string;
    conflictId: string;
    resolution: 'update-canon' | 'fix-text' | 'disguise' | 'ignore' | 'dismiss-maybe';
  }): Promise<{ ok: boolean; issues?: CanonConflict[] }> {
    return this.call<{ ok: boolean; issues?: CanonConflict[] }>(
      'canonResolveConflict',
      payload
    );
  }

  timelineQueryEvents(
    bookId: string,
    filter?: Partial<TimelineFilterState>
  ): Promise<TimelineEventRecord[]> {
    return this.call<TimelineEventRecord[]>(
      'timelineQueryEvents',
      bookId,
      filter
    );
  }

  timelineAddManualEvent(
    bookId: string,
    input: {
      chapterNumber: number;
      title: string;
      summary: string;
      track?: string;
      sceneId?: string | null;
      paragraphId?: string | null;
      locationId?: string | null;
      participantIds?: string[];
    }
  ): Promise<TimelineEventRecord> {
    return this.call<TimelineEventRecord>(
      'timelineAddManualEvent',
      bookId,
      input
    );
  }

  timelineUpdateEvent(
    bookId: string,
    eventId: string,
    patch: {
      chapterNumber?: number;
      title?: string;
      summary?: string;
      track?: string;
      sceneId?: string | null;
      locationId?: string | null;
      storyTime?: number;
      participantIds?: string[];
    }
  ): Promise<TimelineEventRecord | null> {
    return this.call<TimelineEventRecord | null>(
      'timelineUpdateEvent',
      bookId,
      eventId,
      patch
    );
  }

  timelineReorderEvents(
    bookId: string,
    draggedId: string,
    targetId: string,
    orderMode?: TimelineOrderMode
  ): Promise<TimelineEventRecord[]> {
    return this.call<TimelineEventRecord[]>(
      'timelineReorderEvents',
      bookId,
      draggedId,
      targetId,
      orderMode
    );
  }

  graphGetDerived(
    bookId: string,
    upToStoryTime: number
  ): Promise<DerivedRelationshipGraph> {
    return this.call<DerivedRelationshipGraph>(
      'graphGetDerived',
      bookId,
      upToStoryTime
    );
  }

  jobsFlushChapterSummary(
    bookId: string,
    chapterNumber: number
  ): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>(
      'jobsFlushChapterSummary',
      bookId,
      chapterNumber
    );
  }

  aiAskLore(query: string, scope: LoreQueryScope): Promise<LoreQAEntry | null> {
    return this.call<LoreQAEntry | null>('aiAskLore', query, scope);
  }

  writingGetSceneIssues(bookId: string, sceneId: string): Promise<SpellingIssue[]> {
    return this.call<SpellingIssue[]>('writingGetSceneIssues', bookId, sceneId);
  }

  writingAddToDictionary(bookId: string, word: string): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>('writingAddToDictionary', bookId, word);
  }

  writingIgnoreIssue(
    bookId: string,
    sceneId: string,
    issueId: string,
    word: string,
    rule?: string
  ): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>(
      'writingIgnoreIssue',
      bookId,
      sceneId,
      issueId,
      word,
      rule
    );
  }

  writingRecheckScene(bookId: string, sceneId: string): Promise<SpellingIssue[]> {
    return this.call<SpellingIssue[]>('writingRecheckScene', bookId, sceneId);
  }

  writingGetBookDictionary(
    bookId: string
  ): Promise<Array<{ word: string; kind: 'custom' | 'ignored'; createdAt: string }>> {
    return this.call<
      Array<{ word: string; kind: 'custom' | 'ignored'; createdAt: string }>
    >('writingGetBookDictionary', bookId);
  }

  writingRemoveFromDictionary(
    bookId: string,
    word: string
  ): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>('writingRemoveFromDictionary', bookId, word);
  }

  writingGetLanguageToolStatus(): Promise<LanguageToolStatus> {
    return this.call<LanguageToolStatus>('writingGetLanguageToolStatus');
  }

  async dispose(): Promise<void> {
    await this.worker.terminate();
  }
}
