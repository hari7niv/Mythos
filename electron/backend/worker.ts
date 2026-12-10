import fs from 'fs';
import { parentPort, workerData } from 'worker_threads';
import type {
  AskStoryStreamChunk,
  AttributeRegistryConfig,
  BookScanProgress,
  BulkEntityReviewInput,
  CanonConflict,
  CommitImportInput,
  ConflictResolutionAction,
  DiagnosticsReport,
  ImportProgressEvent,
  JobQueueSnapshot,
  LoreQueryScope,
  ModelRole,
  OllamaPullProgress,
  ProjectDeltaPayload,
  ProviderConfigInput,
  RebuildProgressEvent,
  RoleAssignment,
  ScanMode,
  SceneTimeMode,
  SceneTimeSuggestion,
  SpellGrammarSettings,
  SpellingIssue,
  StoryTimeAnchor,
  SuggestedEntity,
  SyncParagraphsPayload,
  TimelineFilterState,
  TimelineOrderMode,
  UpsertFactInput,
  WarmupStatus,
} from '../../src/types/studio';
import {
  LATEST_SCHEMA_VERSION,
  SqliteBookRepository,
  checkBookIntegrityOnDisk,
  openBookDatabase,
} from './db';
import { StructuredLogger } from './logging/logger';
import {
  parseManuscriptFileToPreview,
  parseManuscriptTextToPreview,
} from './importExport';
import { answerAskStory } from './pipeline/askStory';
import {
  ExtractionWarmupManager,
  ModelsConfigStore,
  OllamaProvider,
  createProviderInstance,
  detectLocalProviders,
  runSampleExtractionTest,
  setGlobalNetworkBlocked,
  testRoleAssignment,
} from './providers';
import { JobQueue } from './queue/jobQueue';
import {
  addWordToBookDictionary,
  getSceneWritingIssuesFromDb,
  listBookDictionary,
  LocalLanguageToolManager,
  recheckSceneWritingIssues,
  removeWordFromBookDictionary,
} from './writing';

export type WorkerMethod =
  | 'listBooks'
  | 'createBook'
  | 'openBook'
  | 'saveBook'
  | 'saveScene'
  | 'loadProject'
  | 'deleteBook'
  | 'duplicateBook'
  | 'exportBook'
  | 'libraryCheckBookIntegrity'
  | 'libraryListBackups'
  | 'libraryCreateBackup'
  | 'libraryRestoreBackup'
  | 'libraryImportBookPackage'
  | 'libraryParseManuscriptFile'
  | 'libraryParseManuscriptText'
  | 'libraryCommitImportedBook'
  | 'seedSampleBook'
  | 'getSettings'
  | 'saveSettings'
  | 'searchParagraphsFts'
  | 'setSecrets'
  | 'modelsGetSettings'
  | 'modelsSaveProvider'
  | 'modelsDeleteProvider'
  | 'modelsSetLocalOnly'
  | 'modelsSetBlockAllNetwork'
  | 'modelsGetPrivacyReport'
  | 'modelsSetTrustedLanHosts'
  | 'modelsSetOnboardingCompleted'
  | 'modelsAssignRole'
  | 'modelsListModels'
  | 'modelsTestConnection'
  | 'modelsTestRole'
  | 'modelsDetectLocalProviders'
  | 'modelsTestSampleExtraction'
  | 'modelsCheckActiveHealth'
  | 'modelsPullOllamaModel'
  | 'modelsWarmupExtraction'
  | 'modelsBypassWarmup'
  | 'modelsGetWarmupStatus'
  | 'jobsSyncParagraphs'
  | 'jobsRescanChapter'
  | 'jobsRescanBook'
  | 'jobsRetryJob'
  | 'jobsRetryAllFailed'
  | 'jobsPauseQueue'
  | 'jobsResumeQueue'
  | 'jobsClearCompleted'
  | 'jobsReduceContextAndResume'
  | 'jobsRebuildAnalysis'
  | 'jobsCancelRebuildAnalysis'
  | 'jobsResumeRebuildAnalysis'
  | 'jobsGetRebuildProgress'
  | 'jobsGetBookScanEstimate'
  | 'jobsStartBookScan'
  | 'jobsPauseBookScan'
  | 'jobsResumeBookScan'
  | 'jobsCancelBookScan'
  | 'jobsGetBookScanProgress'
  | 'jobsFinishEntityReview'
  | 'jobsGetStatus'
  | 'storyTimePlaceScene'
  | 'storyTimeGetOrder'
  | 'storyTimeGetStateAt'
  | 'entitiesGetSuggested'
  | 'entitiesGetReviewBundle'
  | 'entitiesBulkResolveSuggested'
  | 'entitiesConfirmSuggested'
  | 'entitiesMergeSuggested'
  | 'entitiesIgnoreSuggested'
  | 'factsGetRegistry'
  | 'factsSaveRegistry'
  | 'factsResetRegistry'
  | 'factsGetStateAt'
  | 'factsGetEntityDossier'
  | 'factsUpsertFact'
  | 'canonGetIssues'
  | 'canonGetPrecisionFeedback'
  | 'canonUpdateState'
  | 'canonResolveConflict'
  | 'seriesList'
  | 'seriesCreate'
  | 'seriesUpdate'
  | 'seriesDelete'
  | 'seriesAssignBook'
  | 'seriesGetSharedCanon'
  | 'timelineQueryEvents'
  | 'timelineAddManualEvent'
  | 'timelineUpdateEvent'
  | 'timelineReorderEvents'
  | 'graphGetDerived'
  | 'jobsFlushChapterSummary'
  | 'aiAskLore'
  | 'writingGetSceneIssues'
  | 'writingAddToDictionary'
  | 'writingIgnoreIssue'
  | 'writingRecheckScene'
  | 'writingGetBookDictionary'
  | 'writingRemoveFromDictionary'
  | 'writingGetLanguageToolStatus'
  | 'diagnosticsGetReport'
  | 'jobsResumeBooks'
  | 'shutdown';

export interface WorkerRequest {
  id: number;
  method: WorkerMethod;
  args: unknown[];
}

export interface WorkerResponse {
  type?: 'response';
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export type WorkerEvent =
  | {
      type: 'event';
      channel: 'models:pullProgress';
      payload: OllamaPullProgress;
    }
  | {
      type: 'event';
      channel: 'jobs:statusChanged';
      payload: JobQueueSnapshot;
    }
  | {
      type: 'event';
      channel: 'storyTime:suggestion';
      payload: SceneTimeSuggestion;
    }
  | {
      type: 'event';
      channel: 'entities:suggestedChanged';
      payload: { bookId: string; suggested: SuggestedEntity[] };
    }
  | {
      type: 'event';
      channel: 'issues:changed';
      payload: { bookId: string; issues: CanonConflict[] };
    }
  | {
      type: 'event';
      channel: 'project:delta';
      payload: ProjectDeltaPayload;
    }
  | {
      type: 'event';
      channel: 'askStory:stream';
      payload: AskStoryStreamChunk;
    }
  | {
      type: 'event';
      channel: 'writing:issuesChanged';
      payload: { bookId: string; sceneId: string; issues: SpellingIssue[] };
    }
  | {
      type: 'event';
      channel: 'library:importProgress';
      payload: ImportProgressEvent;
    }
  | {
      type: 'event';
      channel: 'jobs:rebuildProgress';
      payload: RebuildProgressEvent;
    }
  | {
      type: 'event';
      channel: 'jobs:scanProgress';
      payload: BookScanProgress;
    }
  | {
      type: 'event';
      channel: 'models:warmupStatus';
      payload: WarmupStatus;
    };

const port = parentPort;
if (!port) {
  throw new Error('Backend worker must be started inside a worker thread.');
}

const userDataPath = (workerData as { userDataPath: string }).userDataPath;
const logger = new StructuredLogger(userDataPath);
const repo = new SqliteBookRepository(userDataPath);
const modelsStore = new ModelsConfigStore(userDataPath);
setGlobalNetworkBlocked(modelsStore.readConfig().blockAllNetwork);
logger.info('worker', 'startup', { pid: process.pid });
const languageTool = new LocalLanguageToolManager({ userDataPath });
let secretsMap: Record<string, string> = {};
let keychainAvailableFlag = true;

process.on('exit', () => {
  void languageTool.stop();
});

const warmupManager = new ExtractionWarmupManager({
  onStatusChanged: (status) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'models:warmupStatus',
      payload: status,
    };
    port.postMessage(ev);
  },
});

function getRoleProvider(roleName: ModelRole) {
  const cfg = modelsStore.readConfig();
  const role = cfg.roles[roleName];
  if (!role?.providerId) return null;
  const providerCfg = cfg.providers.find((p) => p.id === role.providerId);
  if (!providerCfg || !providerCfg.enabled) return null;
  return {
    provider: createProviderInstance(
      providerCfg,
      secretsMap[providerCfg.id] || null,
      cfg.localOnly,
      {
        trustedLanHosts: cfg.trustedLanHosts,
        promptOnlyModels: modelsStore.getPromptOnlyModelsForProvider(providerCfg.id),
        onStructuredOutputFallback: (pid, model) => {
          modelsStore.recordStructuredOutputFallback(pid, model);
        },
        onReasoningDetected: (pid, model) => {
          modelsStore.recordReasoningDetected(pid, model);
        },
        onTokensPerSec: (pid, model, tokPerSec) => {
          warmupManager.recordTokenRate(pid, model, tokPerSec);
          modelsStore.recordMeasuredTokensPerSec(tokPerSec);
        },
      }
    ),
    model: role.model,
    roleConfig: role,
  };
}

async function warmupAssignedExtraction(opts?: {
  force?: boolean;
}): Promise<WarmupStatus> {
  const rp = getRoleProvider('extraction');
  if (!rp || !rp.model.trim()) {
    return warmupManager.syncAssignment(rp?.provider.id || '', rp?.model || '');
  }
  const status = await warmupManager.ensureWarm({
    provider: rp.provider,
    model: rp.model,
    roleConfig: rp.roleConfig,
    force: opts?.force,
  });
  if (status.status === 'ready' || status.status === 'bypassed') {
    jobQueue.resumePausedBooks(false);
  }
  return status;
}

const jobQueue = new JobQueue({
  repo,
  warmupManager,
  onStatusChanged: (snapshot) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'jobs:statusChanged',
      payload: snapshot,
    };
    port.postMessage(ev);
  },
  onSceneTimeSuggestion: (suggestion) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'storyTime:suggestion',
      payload: suggestion,
    };
    port.postMessage(ev);
  },
  onSuggestedEntitiesChanged: (payload) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'entities:suggestedChanged',
      payload,
    };
    port.postMessage(ev);
  },
  onIssuesChanged: (payload) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'issues:changed',
      payload,
    };
    port.postMessage(ev);
  },
  onProjectDelta: (delta) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'project:delta',
      payload: delta,
    };
    port.postMessage(ev);
  },
  onWritingIssuesChanged: (payload) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'writing:issuesChanged',
      payload,
    };
    port.postMessage(ev);
  },
  onRebuildProgress: (payload) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'jobs:rebuildProgress',
      payload,
    };
    port.postMessage(ev);
  },
  onScanProgress: (payload) => {
    const ev: WorkerEvent = {
      type: 'event',
      channel: 'jobs:scanProgress',
      payload,
    };
    port.postMessage(ev);
  },
  onMeasuredTokensPerSec: (tps) => {
    modelsStore.recordMeasuredTokensPerSec(tps);
  },
  logger,
  languageTool,
  getSpellGrammarSettings: () =>
    repo.getSettings().spellGrammar ?? {
      dictionaryLocale: 'en-US',
      languageToolEnabled: false,
      allowFragmentsInFiction: true,
    },
  getExtractionProvider: () => getRoleProvider('extraction'),
  getVerificationProvider: () => getRoleProvider('verification'),
  getEmbeddingsProvider: () => getRoleProvider('embeddings'),
  getContradictionThreshold: () => repo.getSettings().contradictionThreshold ?? 0.8,
});

function buildProvider(providerId: string) {
  const cfg = modelsStore.readConfig();
  const providerCfg = cfg.providers.find((p) => p.id === providerId);
  if (!providerCfg) {
    throw new Error(`Provider "${providerId}" not found.`);
  }
  return createProviderInstance(
    providerCfg,
    secretsMap[providerCfg.id] || null,
    cfg.localOnly,
    {
      trustedLanHosts: cfg.trustedLanHosts,
      promptOnlyModels: modelsStore.getPromptOnlyModelsForProvider(providerCfg.id),
      onStructuredOutputFallback: (pid, model) => {
        modelsStore.recordStructuredOutputFallback(pid, model);
      },
      onReasoningDetected: (pid, model) => {
        modelsStore.recordReasoningDetected(pid, model);
      },
      onTokensPerSec: (pid, model, tokPerSec) => {
        warmupManager.recordTokenRate(pid, model, tokPerSec);
        modelsStore.recordMeasuredTokensPerSec(tokPerSec);
      },
    }
  );
}

async function dispatch(method: WorkerMethod, args: unknown[]): Promise<unknown> {
  switch (method) {
    case 'listBooks':
      return repo.listBooks();
    case 'createBook':
      return repo.createBook(
        args[0] as Parameters<SqliteBookRepository['createBook']>[0]
      );
    case 'openBook': {
      const book = await repo.openBookWithBackup(args[0] as string);
      if (book) {
        jobQueue.resumeBookQueue(book.id);
      }
      return book;
    }
    case 'saveBook':
      return repo.saveBook(
        args[0] as Parameters<SqliteBookRepository['saveBook']>[0]
      );
    case 'saveScene':
      return repo.saveScene(
        args[0] as Parameters<SqliteBookRepository['saveScene']>[0],
        args[1] as string | null | undefined
      );
    case 'loadProject':
      return repo.loadProject(args[0] as string | null | undefined);
    case 'deleteBook':
      return repo.deleteBook(args[0] as string);
    case 'duplicateBook':
      return repo.duplicateBook(args[0] as string);
    case 'exportBook': {
      const bookId = args[0] as string;
      const format = args[1] as Parameters<SqliteBookRepository['exportBook']>[1];
      if (format === 'docx') {
        return repo.exportBookDocx(bookId);
      }
      if (format === 'mythos') {
        return repo.exportBookMythos(bookId);
      }
      return repo.exportBook(bookId, format);
    }
    case 'libraryCheckBookIntegrity':
      return repo.checkBookIntegrity(args[0] as string);
    case 'libraryListBackups':
      return repo.listBackups(args[0] as string);
    case 'libraryCreateBackup':
      return repo.createBackup(args[0] as string);
    case 'libraryRestoreBackup':
      return repo.restoreBackup(args[0] as string, args[1] as string);
    case 'libraryImportBookPackage':
      return repo.importBookPackage(args[0] as string);
    case 'libraryParseManuscriptFile': {
      const filePath = args[0] as string;
      const jobId = (args[1] as string | undefined) || '';
      return parseManuscriptFileToPreview({
        filePath,
        jobId,
        onProgress: (ev) => {
          port?.postMessage({
            type: 'event',
            channel: 'library:importProgress',
            payload: ev,
          } satisfies WorkerEvent);
        },
      });
    }
    case 'libraryParseManuscriptText': {
      const input = args[0] as {
        kind: 'md' | 'txt' | 'paste';
        title?: string;
        text: string;
        jobId?: string;
      };
      return parseManuscriptTextToPreview({
        kind: input.kind,
        title: input.title,
        text: input.text,
        jobId: input.jobId || '',
        onProgress: (ev) => {
          port?.postMessage({
            type: 'event',
            channel: 'library:importProgress',
            payload: ev,
          } satisfies WorkerEvent);
        },
      });
    }
    case 'libraryCommitImportedBook': {
      const input = args[0] as CommitImportInput;
      const jobId = (args[1] as string | undefined) || '';
      return repo.commitImportedBook(input, jobId, (ev) => {
        port?.postMessage({
          type: 'event',
          channel: 'library:importProgress',
          payload: ev,
        } satisfies WorkerEvent);
      });
    }
    case 'seedSampleBook':
      return repo.seedSampleBook();
    case 'getSettings':
      return repo.getSettings();
    case 'saveSettings': {
      const next = args[0] as Parameters<SqliteBookRepository['saveSettings']>[0];
      const res = repo.saveSettings(next);
      if (next.spellGrammar) {
        void languageTool.ensureStatus(next.spellGrammar).catch(() => {});
      }
      return res;
    }
    case 'searchParagraphsFts':
      return repo.searchParagraphsFts(
        args[0] as string,
        args[1] as string,
        args[2] as number | undefined
      );

    // Model Providers & Roles (secrets kept strictly in worker/main memory)
    case 'setSecrets': {
      secretsMap = { ...((args[0] as Record<string, string>) || {}) };
      if (typeof args[1] === 'boolean') {
        keychainAvailableFlag = args[1];
      }
      // Trigger warm-up of the assigned Extraction model on app start
      void warmupAssignedExtraction().catch(() => {});
      return { ok: true };
    }
    case 'modelsGetSettings': {
      return modelsStore.toPublicState(
        modelsStore.readConfig(),
        secretsMap,
        keychainAvailableFlag
      );
    }
    case 'modelsSaveProvider': {
      const input = args[0] as ProviderConfigInput;
      // Never persist raw apiKey in modelsStore
      const sanitized: ProviderConfigInput = {
        id: input.id,
        name: input.name,
        type: input.type,
        baseUrl: input.baseUrl,
        enabled: input.enabled,
      };
      const { config } = modelsStore.upsertProvider(sanitized);
      void jobQueue.probeAndResumePausedBooks();
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsDeleteProvider': {
      const config = modelsStore.deleteProvider(args[0] as string);
      jobQueue.resumePausedBooks();
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsSetLocalOnly': {
      const config = modelsStore.setLocalOnly(Boolean(args[0]));
      void jobQueue.probeAndResumePausedBooks();
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsSetBlockAllNetwork': {
      const blocked = Boolean(args[0]);
      const config = modelsStore.setBlockAllNetwork(blocked);
      setGlobalNetworkBlocked(config.blockAllNetwork);
      if (!blocked) {
        void jobQueue.probeAndResumePausedBooks();
      }
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsGetPrivacyReport': {
      return modelsStore.buildPrivacyReport();
    }
    case 'modelsSetTrustedLanHosts': {
      const hosts = Array.isArray(args[0]) ? (args[0] as string[]) : [];
      const config = modelsStore.setTrustedLanHosts(hosts);
      void jobQueue.probeAndResumePausedBooks();
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsSetOnboardingCompleted': {
      const config = modelsStore.setOnboardingCompleted(Boolean(args[0]));
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsAssignRole': {
      const roleName = args[0] as ModelRole;
      const assignment = args[1] as RoleAssignment;
      const config = modelsStore.assignRole(roleName, assignment);
      if (roleName === 'extraction') {
        warmupManager.invalidate();
        warmupManager.syncAssignment(assignment.providerId, assignment.model);
        jobQueue.resumePausedBooks(true);
        void warmupAssignedExtraction({ force: false }).catch(() => {});
      }
      return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
    }
    case 'modelsListModels': {
      const provider = buildProvider(args[0] as string);
      return provider.listModels();
    }
    case 'modelsTestConnection': {
      const provider = buildProvider(args[0] as string);
      const res = await provider.health();
      if (res.ok) {
        void jobQueue.probeAndResumePausedBooks();
      }
      return res;
    }
    case 'modelsTestRole': {
      const role = args[0] as ModelRole;
      const cfg = modelsStore.readConfig();
      const roleCfg = cfg.roles[role];
      const rp = getRoleProvider(role);
      if (!rp) {
        return testRoleAssignment({
          role,
          provider: null,
          model: roleCfg?.model || '',
          roleConfig: roleCfg,
        });
      }
      const promptOnlyModels = modelsStore.getPromptOnlyModelsForProvider(
        roleCfg.providerId
      );
      return testRoleAssignment({
        role,
        provider: rp.provider,
        model: rp.model,
        roleConfig: rp.roleConfig,
        promptOnlyModels,
      });
    }
    case 'modelsDetectLocalProviders': {
      return detectLocalProviders();
    }
    case 'modelsTestSampleExtraction': {
      const providerId = args[0] as string;
      const model = args[1] as string;
      const cfg = modelsStore.readConfig();
      const provider = buildProvider(providerId);
      const res = await runSampleExtractionTest({
        provider,
        model,
        roleConfig: cfg.roles.extraction,
      });
      if (
        res.ok &&
        typeof res.tokensPerSec === 'number' &&
        res.tokensPerSec > 0
      ) {
        warmupManager.recordTokenRate(providerId, model, res.tokensPerSec);
        warmupManager.markSucceeded(providerId, model, res.tokensPerSec);
        modelsStore.recordMeasuredTokensPerSec(res.tokensPerSec);
        if (res.speedVerdict === 'too-slow') {
          const curSettings = repo.getSettings();
          if (curSettings.analysisMode !== 'on-chapter-save') {
            repo.saveSettings({
              ...curSettings,
              analysisMode: 'on-chapter-save',
            });
          }
        }
      }
      return res;
    }
    case 'modelsWarmupExtraction': {
      const opts = (args[0] as { force?: boolean } | undefined) || undefined;
      return warmupAssignedExtraction(opts);
    }
    case 'modelsBypassWarmup': {
      const cfg = modelsStore.readConfig();
      const ext = cfg.roles.extraction;
      const status = warmupManager.bypass(ext?.providerId, ext?.model);
      jobQueue.resumePausedBooks(false);
      return status;
    }
    case 'modelsGetWarmupStatus': {
      const cfg = modelsStore.readConfig();
      const ext = cfg.roles.extraction;
      return warmupManager.syncAssignment(ext?.providerId, ext?.model);
    }
    case 'modelsCheckActiveHealth': {
      const cfg = modelsStore.readConfig();
      const targetId =
        cfg.roles.extraction?.providerId || cfg.providers[0]?.id;
      if (!targetId) {
        return {
          ok: false,
          latencyMs: 0,
          error: 'No model provider configured.',
          checkedAt: new Date().toISOString(),
        };
      }
      try {
        const provider = buildProvider(targetId);
        const res = await provider.health();
        if (res.ok) {
          void jobQueue.probeAndResumePausedBooks();
        }
        return res;
      } catch (err) {
        return {
          ok: false,
          providerId: targetId,
          latencyMs: 0,
          error: err instanceof Error ? err.message : String(err),
          checkedAt: new Date().toISOString(),
        };
      }
    }
    case 'modelsPullOllamaModel': {
      const providerId = args[0] as string;
      const model = args[1] as string;
      const provider = buildProvider(providerId);
      if (!(provider instanceof OllamaProvider)) {
        return { ok: false, error: 'Selected provider is not an Ollama endpoint.' };
      }
      try {
        await provider.pullModel(model, (progress) => {
          const ev: WorkerEvent = {
            type: 'event',
            channel: 'models:pullProgress',
            payload: progress,
          };
          port!.postMessage(ev);
        });
        return { ok: true };
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        const ev: WorkerEvent = {
          type: 'event',
          channel: 'models:pullProgress',
          payload: {
            providerId,
            model,
            status: 'error',
            done: true,
            error: errorMsg,
          },
        };
        port!.postMessage(ev);
        return { ok: false, error: errorMsg };
      }
    }
    case 'jobsSyncParagraphs':
      return jobQueue.syncParagraphs(args[0] as SyncParagraphsPayload);
    case 'jobsRescanChapter':
      return jobQueue.rescanChapter(args[0] as string, args[1] as number);
    case 'jobsRescanBook':
      return jobQueue.rescanBook(args[0] as string);
    case 'jobsRetryJob':
      return jobQueue.retryJob(args[0] as string, args[1] as string);
    case 'jobsRetryAllFailed':
      return jobQueue.retryAllFailed(args[0] as string);
    case 'jobsPauseQueue':
      return jobQueue.pauseQueue(args[0] as string);
    case 'jobsResumeQueue':
      return jobQueue.resumeQueue(args[0] as string);
    case 'jobsClearCompleted':
      return jobQueue.clearCompleted(args[0] as string);
    case 'jobsReduceContextAndResume': {
      const bookId = args[0] as string;
      const cfg = modelsStore.readConfig();
      const curExt = cfg.roles.extraction;
      const curCtx = curExt?.contextLength ?? 8192;
      const nextCtx = Math.max(2048, Math.floor(curCtx / 2));
      modelsStore.assignRole('extraction', {
        ...curExt,
        contextLength: nextCtx,
      });
      return jobQueue.resumeQueue(bookId);
    }
    case 'jobsRebuildAnalysis':
      return jobQueue.startRebuildAnalysis(args[0] as string);
    case 'jobsCancelRebuildAnalysis':
      return jobQueue.cancelRebuildAnalysis(args[0] as string);
    case 'jobsResumeRebuildAnalysis':
      return jobQueue.resumeRebuildAnalysis(args[0] as string);
    case 'jobsGetRebuildProgress':
      return jobQueue.getRebuildProgress(args[0] as string);
    case 'jobsGetBookScanEstimate': {
      const cfg = modelsStore.readConfig();
      return repo.getBookScanEstimate(
        args[0] as string,
        cfg.measuredTokensPerSec ?? null
      );
    }
    case 'jobsStartBookScan':
      return jobQueue.startBookScan(
        args[0] as string,
        args[1] as ScanMode,
        args[2] as { reviewEntitiesBeforeChecks?: boolean } | undefined
      );
    case 'jobsPauseBookScan':
      return jobQueue.pauseBookScan(args[0] as string);
    case 'jobsResumeBookScan':
      return jobQueue.resumeBookScan(args[0] as string);
    case 'jobsCancelBookScan':
      return jobQueue.cancelBookScan(args[0] as string);
    case 'jobsGetBookScanProgress':
      return jobQueue.getBookScanProgress(args[0] as string);
    case 'jobsFinishEntityReview':
      return jobQueue.finishEntityReview(args[0] as string);
    case 'jobsGetStatus':
      return jobQueue.getStatusSnapshot(args[0] as string);
    case 'storyTimePlaceScene':
      return repo.placeScene(
        args[0] as string,
        args[1] as string,
        args[2] as SceneTimeMode,
        args[3] as StoryTimeAnchor | undefined
      );
    case 'storyTimeGetOrder':
      return repo.getStoryTimeOrder(args[0] as string);
    case 'storyTimeGetStateAt':
      return repo.getStateAt(
        args[0] as string,
        args[1] as string,
        args[2] as number
      );
    case 'entitiesGetSuggested':
      return repo.getSuggestedEntities(args[0] as string);
    case 'entitiesGetReviewBundle':
      return repo.getEntityReviewBundle(args[0] as string);
    case 'entitiesBulkResolveSuggested':
      return repo.bulkResolveSuggestedEntities(
        args[0] as string,
        args[1] as BulkEntityReviewInput
      );
    case 'entitiesConfirmSuggested':
      return repo.confirmSuggestedEntity(args[0] as string, args[1] as string);
    case 'entitiesMergeSuggested':
      return repo.mergeSuggestedEntity(
        args[0] as string,
        args[1] as string,
        args[2] as string
      );
    case 'entitiesIgnoreSuggested':
      return repo.ignoreSuggestedEntity(args[0] as string, args[1] as string);
    case 'factsGetRegistry':
      return repo.getAttributeRegistry();
    case 'factsSaveRegistry':
      return repo.saveAttributeRegistry(args[0] as AttributeRegistryConfig);
    case 'factsResetRegistry':
      return repo.resetAttributeRegistry();
    case 'factsGetStateAt':
      return repo.getStateAt(
        args[0] as string,
        args[1] as string,
        args[2] as number
      );
    case 'factsGetEntityDossier':
      return repo.getEntityDossier(
        args[0] as string,
        args[1] as string,
        args[2] as number
      );
    case 'factsUpsertFact': {
      const res = repo.upsertFact(args[0] as string, args[1] as UpsertFactInput);
      return { id: res.id };
    }
    case 'canonGetIssues':
      return repo.getIssues(args[0] as string);
    case 'canonGetPrecisionFeedback':
      return repo.getPrecisionFeedback(args[0] as string);
    case 'canonUpdateState': {
      const payload = args[0] as {
        bookId?: string;
        entityId: string;
        attribute: string;
        newValue: string;
        fromChapter: number;
        sceneId: string;
        paragraphIndex: number;
      };
      if (!payload.bookId) return { ok: true };
      const issues = repo.updateCanonStateInBook({
        bookId: payload.bookId,
        entityId: payload.entityId,
        attribute: payload.attribute,
        newValue: payload.newValue,
        fromChapter: payload.fromChapter,
        sceneId: payload.sceneId,
        paragraphIndex: payload.paragraphIndex,
      });
      return { ok: true, issues };
    }
    case 'canonResolveConflict': {
      const payload = args[0] as {
        bookId?: string;
        conflictId: string;
        resolution: ConflictResolutionAction;
      };
      if (!payload.bookId) return { ok: true };
      const issues = repo.resolveConflict(
        payload.bookId,
        payload.conflictId,
        payload.resolution
      );
      const precisionFeedback = repo.getPrecisionFeedback(payload.bookId);
      return { ok: true, issues, precisionFeedback };
    }
    case 'seriesList':
      return repo.listSeries();
    case 'seriesCreate':
      return repo.createSeries(
        args[0] as { name: string; description?: string; bookIds?: string[] }
      );
    case 'seriesUpdate':
      return repo.updateSeries(
        args[0] as string,
        args[1] as { name?: string; description?: string; bookIds?: string[] }
      );
    case 'seriesDelete':
      return { ok: repo.deleteSeries(args[0] as string) };
    case 'seriesAssignBook':
      return repo.assignBookToSeries(
        args[0] as string,
        (args[1] as string | null) ?? null,
        args[2] as number | undefined
      );
    case 'seriesGetSharedCanon':
      return repo.getSeriesSharedCanon(args[0] as string);
    case 'timelineQueryEvents':
      return repo.queryTimelineEvents(
        args[0] as string,
        args[1] as Partial<TimelineFilterState> | undefined
      );
    case 'timelineAddManualEvent':
      return repo.addManualEvent(
        args[0] as string,
        args[1] as Parameters<SqliteBookRepository['addManualEvent']>[1]
      );
    case 'timelineUpdateEvent':
      return repo.updateTimelineEvent(
        args[0] as string,
        args[1] as string,
        args[2] as Parameters<SqliteBookRepository['updateTimelineEvent']>[2]
      );
    case 'timelineReorderEvents':
      return repo.reorderTimelineEvents(
        args[0] as string,
        args[1] as string,
        args[2] as string,
        args[3] as TimelineOrderMode | undefined
      );
    case 'graphGetDerived':
      return repo.getDerivedRelationshipGraph(
        args[0] as string,
        args[1] as number
      );
    case 'jobsFlushChapterSummary': {
      await jobQueue.flushChapterSummary(args[0] as string, args[1] as number);
      return { ok: true };
    }
    case 'aiAskLore': {
      const query = args[0] as string;
      const scope = (args[1] as LoreQueryScope) || { maxChapter: 999 };
      const bookId = scope.bookId || repo.listBooks().lastOpenedBookId;
      if (!bookId) return null;

      const chatPair = getRoleProvider('askStory');
      if (!chatPair) return null;

      const embeddingsPair = getRoleProvider('embeddings');
      const queryId = scope.queryId || `qa_${Date.now()}`;
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        const entry = await answerAskStory({
          db,
          query,
          scope,
          chatProvider: chatPair.provider,
          chatModel: chatPair.model,
          roleConfig: chatPair.roleConfig,
          embeddingsProvider: embeddingsPair?.provider ?? null,
          embeddingsModel: embeddingsPair?.model,
          onToken: (token) => {
            const ev: WorkerEvent = {
              type: 'event',
              channel: 'askStory:stream',
              payload: { bookId, queryId, token, done: false },
            };
            port?.postMessage(ev);
          },
        });
        const doneEv: WorkerEvent = {
          type: 'event',
          channel: 'askStory:stream',
          payload: { bookId, queryId, token: '', done: true, entry },
        };
        port?.postMessage(doneEv);
        return entry;
      } finally {
        db.close();
      }
    }
    case 'writingGetSceneIssues': {
      const bookId = args[0] as string;
      const sceneId = args[1] as string;
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        return getSceneWritingIssuesFromDb(db, sceneId);
      } finally {
        db.close();
      }
    }
    case 'writingAddToDictionary': {
      const bookId = args[0] as string;
      const word = args[1] as string;
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        addWordToBookDictionary(db, word, 'custom');
        const affectedScenes = db
          .prepare(
            `SELECT DISTINCT scene_id AS sceneId FROM paragraph_writing_issues WHERE LOWER(word) = LOWER(?)`
          )
          .all(word.trim()) as Array<{ sceneId: string }>;
        db.prepare(
          `DELETE FROM paragraph_writing_issues WHERE LOWER(word) = LOWER(?)`
        ).run(word.trim());
        for (const s of affectedScenes) {
          const issues = getSceneWritingIssuesFromDb(db, s.sceneId);
          db.prepare(`UPDATE scenes SET spelling_issues_json = ? WHERE id = ?`).run(
            JSON.stringify(issues),
            s.sceneId
          );
          port?.postMessage({
            type: 'event',
            channel: 'writing:issuesChanged',
            payload: { bookId, sceneId: s.sceneId, issues },
          } satisfies WorkerEvent);
        }
        return { ok: true };
      } finally {
        db.close();
      }
    }
    case 'writingIgnoreIssue': {
      const bookId = args[0] as string;
      const sceneId = args[1] as string;
      const issueId = args[2] as string;
      const word = args[3] as string;
      const rule = args[4] as string | undefined;
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        if (rule && issueId.startsWith('gr_')) {
          addWordToBookDictionary(db, rule, 'ignored');
        } else if (word) {
          addWordToBookDictionary(db, word, 'ignored');
        }
        db.prepare(`DELETE FROM paragraph_writing_issues WHERE id = ?`).run(issueId);
        const issues = getSceneWritingIssuesFromDb(db, sceneId);
        db.prepare(`UPDATE scenes SET spelling_issues_json = ? WHERE id = ?`).run(
          JSON.stringify(issues),
          sceneId
        );
        port?.postMessage({
          type: 'event',
          channel: 'writing:issuesChanged',
          payload: { bookId, sceneId, issues },
        } satisfies WorkerEvent);
        return { ok: true };
      } finally {
        db.close();
      }
    }
    case 'writingRecheckScene': {
      const bookId = args[0] as string;
      const sceneId = args[1] as string;
      const spellSettings: SpellGrammarSettings =
        repo.getSettings().spellGrammar ?? {
          dictionaryLocale: 'en-US',
          languageToolEnabled: false,
          allowFragmentsInFiction: true,
        };
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        const issues = await recheckSceneWritingIssues({
          db,
          sceneId,
          settings: spellSettings,
          languageTool,
        });
        port?.postMessage({
          type: 'event',
          channel: 'writing:issuesChanged',
          payload: { bookId, sceneId, issues },
        } satisfies WorkerEvent);
        return issues;
      } finally {
        db.close();
      }
    }
    case 'writingGetBookDictionary': {
      const bookId = args[0] as string;
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        return listBookDictionary(db);
      } finally {
        db.close();
      }
    }
    case 'writingRemoveFromDictionary': {
      const bookId = args[0] as string;
      const word = args[1] as string;
      const db = openBookDatabase(repo.bookFilePath(bookId));
      try {
        removeWordFromBookDictionary(db, word);
        return { ok: true };
      } finally {
        db.close();
      }
    }
    case 'writingGetLanguageToolStatus': {
      const spellSettings: SpellGrammarSettings =
        repo.getSettings().spellGrammar ?? {
          dictionaryLocale: 'en-US',
          languageToolEnabled: false,
          allowFragmentsInFiction: true,
        };
      return languageTool.ensureStatus(spellSettings);
    }
    case 'diagnosticsGetReport': {
      const targetBookId =
        typeof args[0] === 'string' && args[0].trim() ? args[0].trim() : null;
      const cfg = modelsStore.readConfig();
      const pub = modelsStore.toPublicState(cfg, secretsMap, keychainAvailableFlag);
      const privacy = modelsStore.buildPrivacyReport(cfg);

      const providerChecks = await Promise.all(
        pub.providers.map(async (p) => {
          if (!p.enabled) {
            return {
              ...p,
              health: {
                ok: false,
                providerId: p.id,
                latencyMs: 0,
                error: 'Provider is disabled.',
                checkedAt: new Date().toISOString(),
              },
            };
          }
          try {
            const inst = buildProvider(p.id);
            const h = await inst.health();
            return { ...p, health: h };
          } catch (err) {
            return {
              ...p,
              health: {
                ok: false,
                providerId: p.id,
                latencyMs: 0,
                error: err instanceof Error ? err.message : String(err),
                checkedAt: new Date().toISOString(),
              },
            };
          }
        })
      );

      const booksList = repo.listBooks().books;
      let totalLibraryBytes = 0;
      for (const b of booksList) {
        try {
          const fp = repo.bookFilePath(b.id);
          if (fs.existsSync(fp)) {
            totalLibraryBytes += fs.statSync(fp).size;
          }
        } catch {
          // Ignore unreadable size
        }
      }

      const activeId = targetBookId || booksList[0]?.id || null;
      const queueSnap = activeId
        ? jobQueue.getStatusSnapshot(activeId)
        : {
            bookId: null,
            pendingCount: 0,
            runningCount: 0,
            failedCount: 0,
            pausedReason: null,
            pausedMessage: null,
          };

      let sizeBytes: number | null = null;
      let filePath: string | null = null;
      let integrityOk: boolean | null = null;
      let quickCheckResult: string | null = null;
      let schemaVersion: number | null = null;

      if (activeId) {
        filePath = repo.bookFilePath(activeId);
        if (fs.existsSync(filePath)) {
          try {
            sizeBytes = fs.statSync(filePath).size;
          } catch {
            sizeBytes = null;
          }
          const integ = checkBookIntegrityOnDisk(filePath);
          integrityOk = integ.ok;
          quickCheckResult = integ.quickCheckResult;
          schemaVersion = integ.schemaVersion;
        }
      }

      const report: DiagnosticsReport = {
        generatedAt: new Date().toISOString(),
        appVersion: '0.1.0',
        platform: process.platform,
        nodeVersion: process.version,
        workerState: {
          alive: true,
          totalRestarts: 0,
          consecutiveAttempts: 0,
          lastRestartAt: null,
          lastRestartReason: null,
        },
        privacy,
        providers: providerChecks,
        roles: pub.roles,
        structuredOutputWarnings: pub.structuredOutputWarnings || {},
        queueState: {
          bookId: activeId,
          pendingCount: queueSnap.pendingCount,
          runningCount: queueSnap.runningCount,
          failedCount: queueSnap.failedCount,
          pausedReason: queueSnap.pausedReason ?? null,
          pausedMessage: queueSnap.pausedMessage ?? null,
        },
        database: {
          bookId: activeId,
          filePath,
          sizeBytes,
          totalLibraryBytes,
          bookCount: booksList.length,
          integrityOk,
          quickCheckResult,
          schemaVersion,
          expectedVersion: LATEST_SCHEMA_VERSION,
        },
        logFilePath: logger.getLogFilePath(),
        recentErrors: logger.getRecentErrors(50),
      };
      return report;
    }
    case 'jobsResumeBooks': {
      const bookIds = Array.isArray(args[0]) ? (args[0] as string[]) : [];
      for (const id of bookIds) {
        jobQueue.resumeBookQueue(id);
      }
      return { ok: true };
    }
    case 'shutdown': {
      jobQueue.dispose();
      await repo.flushPendingBackups().catch(() => {});
      await languageTool.stop();
      try {
        const index = repo.listBooks();
        for (const b of index.books) {
          const fp = repo.bookFilePath(b.id);
          try {
            const db = openBookDatabase(fp);
            try {
              db.pragma('wal_checkpoint(TRUNCATE)');
            } finally {
              db.close();
            }
          } catch {
            // Skip unreadable DB on shutdown
          }
        }
      } catch {
        // Ignore book list errors on shutdown
      }
      return { ok: true };
    }
    default:
      throw new Error(`Unknown worker method: ${String(method)}`);
  }
}

port.on('message', async (req: WorkerRequest) => {
  try {
    const result = await dispatch(req.method, req.args || []);
    const res: WorkerResponse = {
      type: 'response',
      id: req.id,
      ok: true,
      result,
    };
    port.postMessage(res);
  } catch (err) {
    logger.error('worker', `rpc_failed:${String(req.method)}`, err, {
      method: req.method,
    });
    const res: WorkerResponse = {
      type: 'response',
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    port.postMessage(res);
  }
});
