import path from 'path';
import { Worker } from 'worker_threads';
import type {
  AskStoryStreamChunk,
  AttributeRegistryConfig,
  BookBackupInfo,
  BookIntegrityReport,
  BookPrecisionFeedback,
  BookRecord,
  BookScanEstimate,
  BookScanProgress,
  BulkEntityReviewInput,
  CanonConflict,
  CommitImportInput,
  ConflictResolutionAction,
  CreateBookInput,
  DerivedRelationshipGraph,
  DetectedLocalProvider,
  DiagnosticsReport,
  EntityDossier,
  EntityReviewBundle,
  EntityStateSnapshot,
  ExportBookResult,
  ExportFormat,
  GlobalSettings,
  ImportProgressEvent,
  JobQueueSnapshot,
  LanguageToolStatus,
  LibraryIndex,
  LoreQAEntry,
  LoreQueryScope,
  ManuscriptImportPreview,
  ModelInfo,
  ModelRole,
  ModelsSettingsState,
  OllamaPullProgress,
  OnboardingExtractionTestResult,
  PrivacyStatusReport,
  ProjectDeltaPayload,
  ProjectPayload,
  ProviderConfigInput,
  ProviderHealth,
  RebuildProgressEvent,
  RoleAssignment,
  RoleTestResult,
  ScanMode,
  SceneItem,
  SceneTimeMode,
  SceneTimeSuggestion,
  SeriesRecord,
  SeriesSharedCanon,
  SpellingIssue,
  StoryTimeAnchor,
  StoryTimeOrderItem,
  SuggestedEntity,
  SyncParagraphsPayload,
  TimelineEventRecord,
  TimelineFilterState,
  TimelineOrderMode,
  UpsertFactInput,
  WarmupStatus,
  WorkerStatusEvent,
} from '../../src/types/studio';
import type { FtsSearchHit } from './db';
import type {
  WorkerEvent,
  WorkerMethod,
  WorkerRequest,
  WorkerResponse,
} from './worker';

export interface BackendClientOptions {
  callTimeoutMs?: number;
  maxRestarts?: number;
  restartBaseDelayMs?: number;
}

const STREAMING_OR_LONG_METHODS = new Set<WorkerMethod>([
  'aiAskLore',
  'modelsPullOllamaModel',
  'writingRecheckScene',
  'libraryParseManuscriptFile',
  'libraryParseManuscriptText',
  'libraryCommitImportedBook',
  'libraryCreateBackup',
  'libraryRestoreBackup',
  'libraryImportBookPackage',
  'exportBook',
  'openBook',
  'shutdown',
]);

export class BackendClient {
  private readonly userDataPath: string;
  private readonly scriptPath: string;
  private readonly callTimeoutMs: number;
  private readonly maxRestarts: number;
  private readonly restartBaseDelayMs: number;
  private worker!: Worker;
  private workerAlive = false;
  private nextId = 1;
  private disposed = false;
  private restartAttempts = 0;
  private totalRestarts = 0;
  private lastRestartAt: string | null = null;
  private lastRestartReason: string | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private healthyResetTimer: ReturnType<typeof setTimeout> | null = null;
  private secrets: Record<string, string> = {};
  private keychainAvailable = true;
  private activeBookIds = new Set<string>();
  private pending = new Map<
    number,
    {
      resolve: (val: any) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();
  private pullListeners = new Set<(progress: OllamaPullProgress) => void>();
  private warmupListeners = new Set<(status: WarmupStatus) => void>();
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
  private importProgressListeners = new Set<(ev: ImportProgressEvent) => void>();
  private rebuildProgressListeners = new Set<(ev: RebuildProgressEvent) => void>();
  private scanProgressListeners = new Set<(ev: BookScanProgress) => void>();
  private workerStatusListeners = new Set<(status: WorkerStatusEvent) => void>();

  constructor(
    userDataPath: string,
    workerScriptPath?: string,
    options?: BackendClientOptions
  ) {
    this.userDataPath = userDataPath;
    this.scriptPath = workerScriptPath || path.join(__dirname, 'worker.js');
    this.callTimeoutMs = options?.callTimeoutMs ?? 30_000;
    this.maxRestarts = options?.maxRestarts ?? 5;
    this.restartBaseDelayMs = options?.restartBaseDelayMs ?? 500;
    this.spawnWorker();
  }

  private emitWorkerStatus(status: WorkerStatusEvent): void {
    this.workerStatusListeners.forEach((cb) => cb(status));
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  private spawnWorker(): void {
    const w = new Worker(this.scriptPath, {
      workerData: { userDataPath: this.userDataPath },
    });
    this.worker = w;
    this.workerAlive = true;

    w.on('message', (msg: WorkerResponse | WorkerEvent) => {
      if (w !== this.worker) return;
      if (msg.type === 'event') {
        if (msg.channel === 'models:pullProgress') {
          this.pullListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'models:warmupStatus') {
          this.warmupListeners.forEach((cb) => cb(msg.payload));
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
        } else if (msg.channel === 'library:importProgress') {
          this.importProgressListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'jobs:rebuildProgress') {
          this.rebuildProgressListeners.forEach((cb) => cb(msg.payload));
        } else if (msg.channel === 'jobs:scanProgress') {
          this.scanProgressListeners.forEach((cb) => cb(msg.payload));
        }
        return;
      }

      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Backend worker error'));
      }
    });

    const handleCrash = (reason: string) => {
      if (w !== this.worker) return;
      this.workerAlive = false;
      if (this.healthyResetTimer) {
        clearTimeout(this.healthyResetTimer);
        this.healthyResetTimer = null;
      }
      this.rejectAllPending(new Error(reason));
      if (this.disposed) return;

      if (this.restartAttempts >= this.maxRestarts) {
        this.emitWorkerStatus({
          state: 'failed',
          attempt: this.restartAttempts,
          maxAttempts: this.maxRestarts,
          message:
            'Background engine stopped repeatedly and could not restart. Please restart Mythos.',
          fatal: true,
        });
        return;
      }

      this.restartAttempts += 1;
      this.totalRestarts += 1;
      this.lastRestartAt = new Date().toISOString();
      this.lastRestartReason = reason;
      const attempt = this.restartAttempts;
      const delayMs = Math.min(
        16_000,
        this.restartBaseDelayMs * Math.pow(2, attempt - 1)
      );

      this.emitWorkerStatus({
        state: 'restarting',
        attempt,
        maxAttempts: this.maxRestarts,
        message: `Restarting background engine (${attempt}/${this.maxRestarts})…`,
      });

      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (this.disposed) return;
        this.spawnWorker();
        void this.recoverAfterRestart(attempt);
      }, delayMs);
    };

    w.on('error', (err) => {
      handleCrash(
        `Background worker error: ${err instanceof Error ? err.message : String(err)}`
      );
    });

    w.on('exit', (code) => {
      if (w === this.worker) {
        this.workerAlive = false;
      }
      if (this.disposed) {
        this.rejectAllPending(new Error('Background worker shut down.'));
        return;
      }
      handleCrash(`Background worker exited unexpectedly (code ${code}).`);
    });
  }

  private async recoverAfterRestart(attempt: number): Promise<void> {
    try {
      await this.callWithTimeout(
        'setSecrets',
        5000,
        this.secrets,
        this.keychainAvailable
      );
      if (this.activeBookIds.size > 0) {
        await this.callWithTimeout(
          'jobsResumeBooks',
          5000,
          Array.from(this.activeBookIds)
        );
      }
      this.emitWorkerStatus({
        state: 'restarted',
        attempt,
        maxAttempts: this.maxRestarts,
        message: 'Background engine restarted',
      });
      const graceMs = Math.max(1000, this.restartBaseDelayMs * 4);
      this.healthyResetTimer = setTimeout(() => {
        this.healthyResetTimer = null;
        this.restartAttempts = 0;
      }, graceMs);
    } catch {
      // If recovery fails, exit/error handler or next call will report
    }
  }

  private callWithTimeout<T>(
    method: WorkerMethod,
    timeoutMs: number | null,
    ...args: unknown[]
  ): Promise<T> {
    if (this.disposed && method !== 'shutdown') {
      return Promise.reject(new Error('Background worker is disposed.'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeoutMs !== null && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`Worker call "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, { resolve, reject, timer });
      try {
        const req: WorkerRequest = { id, method, args };
        this.worker.postMessage(req);
      } catch (err) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private call<T>(method: WorkerMethod, ...args: unknown[]): Promise<T> {
    const timeout = STREAMING_OR_LONG_METHODS.has(method)
      ? null
      : this.callTimeoutMs;
    return this.callWithTimeout<T>(method, timeout, ...args);
  }

  onPullProgress(cb: (progress: OllamaPullProgress) => void): () => void {
    this.pullListeners.add(cb);
    return () => {
      this.pullListeners.delete(cb);
    };
  }

  onWarmupStatus(cb: (status: WarmupStatus) => void): () => void {
    this.warmupListeners.add(cb);
    return () => {
      this.warmupListeners.delete(cb);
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

  onWorkerStatus(cb: (status: WorkerStatusEvent) => void): () => void {
    this.workerStatusListeners.add(cb);
    return () => {
      this.workerStatusListeners.delete(cb);
    };
  }

  onImportProgress(cb: (ev: ImportProgressEvent) => void): () => void {
    this.importProgressListeners.add(cb);
    return () => {
      this.importProgressListeners.delete(cb);
    };
  }

  onRebuildProgress(cb: (ev: RebuildProgressEvent) => void): () => void {
    this.rebuildProgressListeners.add(cb);
    return () => {
      this.rebuildProgressListeners.delete(cb);
    };
  }

  onScanProgress(cb: (ev: BookScanProgress) => void): () => void {
    this.scanProgressListeners.add(cb);
    return () => {
      this.scanProgressListeners.delete(cb);
    };
  }

  setSecrets(
    secrets: Record<string, string>,
    keychainAvailable = true
  ): Promise<{ ok: boolean }> {
    this.secrets = { ...(secrets || {}) };
    this.keychainAvailable = keychainAvailable;
    return this.call<{ ok: boolean }>(
      'setSecrets',
      this.secrets,
      this.keychainAvailable
    );
  }

  listBooks(): Promise<LibraryIndex> {
    return this.call<LibraryIndex>('listBooks');
  }

  createBook(input: CreateBookInput): Promise<BookRecord> {
    return this.call<BookRecord>('createBook', input).then((b) => {
      if (b?.id) this.activeBookIds.add(b.id);
      return b;
    });
  }

  openBook(bookId: string): Promise<BookRecord | null> {
    this.activeBookIds.add(bookId);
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
    this.activeBookIds.delete(bookId);
    return this.call<{ ok: boolean }>('deleteBook', bookId);
  }

  duplicateBook(bookId: string): Promise<BookRecord | null> {
    return this.call<BookRecord | null>('duplicateBook', bookId);
  }

  exportBook(bookId: string, format: ExportFormat): Promise<ExportBookResult> {
    return this.call<ExportBookResult>('exportBook', bookId, format);
  }

  libraryCheckBookIntegrity(bookId: string): Promise<BookIntegrityReport> {
    return this.call<BookIntegrityReport>('libraryCheckBookIntegrity', bookId);
  }

  libraryListBackups(bookId: string): Promise<BookBackupInfo[]> {
    return this.call<BookBackupInfo[]>('libraryListBackups', bookId);
  }

  libraryCreateBackup(bookId: string): Promise<BookBackupInfo | null> {
    return this.call<BookBackupInfo | null>('libraryCreateBackup', bookId);
  }

  libraryRestoreBackup(
    bookId: string,
    filename: string
  ): Promise<BookRecord | null> {
    return this.call<BookRecord | null>('libraryRestoreBackup', bookId, filename);
  }

  libraryImportBookPackage(filePath: string): Promise<BookRecord> {
    return this.call<BookRecord>('libraryImportBookPackage', filePath).then(
      (b) => {
        if (b?.id) this.activeBookIds.add(b.id);
        return b;
      }
    );
  }

  libraryParseManuscriptFile(
    filePath: string,
    jobId?: string
  ): Promise<ManuscriptImportPreview> {
    return this.call<ManuscriptImportPreview>(
      'libraryParseManuscriptFile',
      filePath,
      jobId
    );
  }

  libraryParseManuscriptText(input: {
    kind: 'md' | 'txt' | 'paste';
    title?: string;
    text: string;
    jobId?: string;
  }): Promise<ManuscriptImportPreview> {
    return this.call<ManuscriptImportPreview>('libraryParseManuscriptText', input);
  }

  libraryCommitImportedBook(
    input: CommitImportInput,
    jobId?: string
  ): Promise<BookRecord> {
    return this.call<BookRecord>('libraryCommitImportedBook', input, jobId).then(
      (b) => {
        if (b?.id) this.activeBookIds.add(b.id);
        return b;
      }
    );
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

  modelsSetBlockAllNetwork(
    blockAllNetwork: boolean
  ): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>(
      'modelsSetBlockAllNetwork',
      blockAllNetwork
    );
  }

  modelsGetPrivacyReport(): Promise<PrivacyStatusReport> {
    return this.call<PrivacyStatusReport>('modelsGetPrivacyReport');
  }

  modelsSetTrustedLanHosts(hosts: string[]): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>('modelsSetTrustedLanHosts', hosts);
  }

  modelsSetOnboardingCompleted(completed: boolean): Promise<ModelsSettingsState> {
    return this.call<ModelsSettingsState>(
      'modelsSetOnboardingCompleted',
      completed
    );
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

  modelsTestRole(role: ModelRole): Promise<RoleTestResult> {
    return this.callWithTimeout<RoleTestResult>(
      'modelsTestRole',
      Math.max(this.callTimeoutMs, 60_000),
      role
    );
  }

  modelsDetectLocalProviders(): Promise<DetectedLocalProvider[]> {
    return this.call<DetectedLocalProvider[]>('modelsDetectLocalProviders');
  }

  modelsTestSampleExtraction(
    providerId: string,
    model: string
  ): Promise<OnboardingExtractionTestResult> {
    return this.callWithTimeout<OnboardingExtractionTestResult>(
      'modelsTestSampleExtraction',
      Math.max(this.callTimeoutMs, 195_000),
      providerId,
      model
    );
  }

  modelsWarmupExtraction(opts?: { force?: boolean }): Promise<WarmupStatus> {
    return this.callWithTimeout<WarmupStatus>(
      'modelsWarmupExtraction',
      Math.max(this.callTimeoutMs, 195_000),
      opts
    );
  }

  modelsBypassWarmup(): Promise<WarmupStatus> {
    return this.call<WarmupStatus>('modelsBypassWarmup');
  }

  modelsGetWarmupStatus(): Promise<WarmupStatus> {
    return this.call<WarmupStatus>('modelsGetWarmupStatus');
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

  jobsRetryJob(bookId: string, jobId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsRetryJob', bookId, jobId);
  }

  jobsRetryAllFailed(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsRetryAllFailed', bookId);
  }

  jobsPauseQueue(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsPauseQueue', bookId);
  }

  jobsResumeQueue(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsResumeQueue', bookId);
  }

  jobsClearCompleted(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsClearCompleted', bookId);
  }

  jobsReduceContextAndResume(bookId: string): Promise<JobQueueSnapshot> {
    return this.call<JobQueueSnapshot>('jobsReduceContextAndResume', bookId);
  }

  jobsRebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    return this.call<RebuildProgressEvent>('jobsRebuildAnalysis', bookId);
  }

  jobsCancelRebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    return this.call<RebuildProgressEvent>('jobsCancelRebuildAnalysis', bookId);
  }

  jobsResumeRebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    return this.call<RebuildProgressEvent>('jobsResumeRebuildAnalysis', bookId);
  }

  jobsGetRebuildProgress(bookId: string): Promise<RebuildProgressEvent> {
    return this.call<RebuildProgressEvent>('jobsGetRebuildProgress', bookId);
  }

  jobsGetBookScanEstimate(bookId: string): Promise<BookScanEstimate> {
    return this.call<BookScanEstimate>('jobsGetBookScanEstimate', bookId);
  }

  jobsStartBookScan(
    bookId: string,
    mode: ScanMode,
    opts?: { reviewEntitiesBeforeChecks?: boolean }
  ): Promise<BookScanProgress> {
    return this.call<BookScanProgress>('jobsStartBookScan', bookId, mode, opts);
  }

  jobsPauseBookScan(bookId: string): Promise<BookScanProgress> {
    return this.call<BookScanProgress>('jobsPauseBookScan', bookId);
  }

  jobsResumeBookScan(bookId: string): Promise<BookScanProgress> {
    return this.call<BookScanProgress>('jobsResumeBookScan', bookId);
  }

  jobsCancelBookScan(bookId: string): Promise<BookScanProgress> {
    return this.call<BookScanProgress>('jobsCancelBookScan', bookId);
  }

  jobsGetBookScanProgress(bookId: string): Promise<BookScanProgress> {
    return this.call<BookScanProgress>('jobsGetBookScanProgress', bookId);
  }

  jobsFinishEntityReview(bookId: string): Promise<BookScanProgress> {
    return this.call<BookScanProgress>('jobsFinishEntityReview', bookId);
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

  entitiesGetReviewBundle(bookId: string): Promise<EntityReviewBundle> {
    return this.call<EntityReviewBundle>('entitiesGetReviewBundle', bookId);
  }

  entitiesBulkResolveSuggested(
    bookId: string,
    input: BulkEntityReviewInput
  ): Promise<EntityReviewBundle> {
    return this.call<EntityReviewBundle>(
      'entitiesBulkResolveSuggested',
      bookId,
      input
    );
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

  canonGetPrecisionFeedback(bookId: string): Promise<BookPrecisionFeedback> {
    return this.call<BookPrecisionFeedback>('canonGetPrecisionFeedback', bookId);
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
    resolution: ConflictResolutionAction;
  }): Promise<{
    ok: boolean;
    issues?: CanonConflict[];
    precisionFeedback?: BookPrecisionFeedback;
  }> {
    return this.call<{
      ok: boolean;
      issues?: CanonConflict[];
      precisionFeedback?: BookPrecisionFeedback;
    }>('canonResolveConflict', payload);
  }

  seriesList(): Promise<SeriesRecord[]> {
    return this.call<SeriesRecord[]>('seriesList');
  }

  seriesCreate(input: {
    name: string;
    description?: string;
    bookIds?: string[];
  }): Promise<SeriesRecord> {
    return this.call<SeriesRecord>('seriesCreate', input);
  }

  seriesUpdate(
    seriesId: string,
    patch: { name?: string; description?: string; bookIds?: string[] }
  ): Promise<SeriesRecord | null> {
    return this.call<SeriesRecord | null>('seriesUpdate', seriesId, patch);
  }

  seriesDelete(seriesId: string): Promise<{ ok: boolean }> {
    return this.call<{ ok: boolean }>('seriesDelete', seriesId);
  }

  seriesAssignBook(
    bookId: string,
    seriesId: string | null,
    order?: number
  ): Promise<LibraryIndex> {
    return this.call<LibraryIndex>('seriesAssignBook', bookId, seriesId, order);
  }

  seriesGetSharedCanon(seriesId: string): Promise<SeriesSharedCanon | null> {
    return this.call<SeriesSharedCanon | null>('seriesGetSharedCanon', seriesId);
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

  async diagnosticsGetReport(bookId?: string | null): Promise<DiagnosticsReport> {
    const workerReport = await this.call<DiagnosticsReport>(
      'diagnosticsGetReport',
      bookId ?? null
    );
    return {
      ...workerReport,
      workerState: {
        alive: this.workerAlive,
        totalRestarts: this.totalRestarts,
        consecutiveAttempts: this.restartAttempts,
        lastRestartAt: this.lastRestartAt,
        lastRestartReason: this.lastRestartReason,
      },
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.healthyResetTimer) {
      clearTimeout(this.healthyResetTimer);
      this.healthyResetTimer = null;
    }
    if (this.workerAlive) {
      try {
        await this.callWithTimeout('shutdown', 3000);
      } catch {
        // Proceed to terminate even if worker shutdown timed out
      }
    }
    this.rejectAllPending(new Error('Background worker disposed.'));
    await this.worker.terminate();
  }
}
