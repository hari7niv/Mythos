import { parentPort, workerData } from 'worker_threads';
import type {
  AttributeRegistryConfig,
  CanonConflict,
  JobQueueSnapshot,
  ModelRole,
  OllamaPullProgress,
  ProjectDeltaPayload,
  ProviderConfigInput,
  RoleAssignment,
  SceneTimeMode,
  SceneTimeSuggestion,
  StoryTimeAnchor,
  SuggestedEntity,
  SyncParagraphsPayload,
  TimelineFilterState,
  TimelineOrderMode,
  UpsertFactInput,
} from '../../src/types/studio';
import { SqliteBookRepository } from './db';
import {
  ModelsConfigStore,
  OllamaProvider,
  createProviderInstance,
} from './providers';
import { JobQueue } from './queue/jobQueue';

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
  | 'seedSampleBook'
  | 'getSettings'
  | 'saveSettings'
  | 'searchParagraphsFts'
  | 'setSecrets'
  | 'modelsGetSettings'
  | 'modelsSaveProvider'
  | 'modelsDeleteProvider'
  | 'modelsSetLocalOnly'
  | 'modelsAssignRole'
  | 'modelsListModels'
  | 'modelsTestConnection'
  | 'modelsCheckActiveHealth'
  | 'modelsPullOllamaModel'
  | 'jobsSyncParagraphs'
  | 'jobsRescanChapter'
  | 'jobsRescanBook'
  | 'jobsGetStatus'
  | 'storyTimePlaceScene'
  | 'storyTimeGetOrder'
  | 'storyTimeGetStateAt'
  | 'entitiesGetSuggested'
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
  | 'canonUpdateState'
  | 'canonResolveConflict'
  | 'timelineQueryEvents'
  | 'timelineAddManualEvent'
  | 'timelineUpdateEvent'
  | 'timelineReorderEvents'
  | 'graphGetDerived';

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
    };

const port = parentPort;
if (!port) {
  throw new Error('Backend worker must be started inside a worker thread.');
}

const userDataPath = (workerData as { userDataPath: string }).userDataPath;
const repo = new SqliteBookRepository(userDataPath);
const modelsStore = new ModelsConfigStore(userDataPath);
let secretsMap: Record<string, string> = {};

const jobQueue = new JobQueue({
  repo,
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
  getExtractionProvider: () => {
    const cfg = modelsStore.readConfig();
    const role = cfg.roles.extraction;
    if (!role?.providerId) return null;
    const providerCfg = cfg.providers.find((p) => p.id === role.providerId);
    if (!providerCfg || !providerCfg.enabled) return null;
    return {
      provider: createProviderInstance(
        providerCfg,
        secretsMap[providerCfg.id] || null,
        cfg.localOnly
      ),
      model: role.model,
    };
  },
  getVerificationProvider: () => {
    const cfg = modelsStore.readConfig();
    const role = cfg.roles.verification;
    if (!role?.providerId) return null;
    const providerCfg = cfg.providers.find((p) => p.id === role.providerId);
    if (!providerCfg || !providerCfg.enabled) return null;
    return {
      provider: createProviderInstance(
        providerCfg,
        secretsMap[providerCfg.id] || null,
        cfg.localOnly
      ),
      model: role.model,
    };
  },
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
    cfg.localOnly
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
      const book = repo.openBook(args[0] as string);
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
    case 'exportBook':
      return repo.exportBook(
        args[0] as string,
        args[1] as Parameters<SqliteBookRepository['exportBook']>[1]
      );
    case 'seedSampleBook':
      return repo.seedSampleBook();
    case 'getSettings':
      return repo.getSettings();
    case 'saveSettings':
      return repo.saveSettings(
        args[0] as Parameters<SqliteBookRepository['saveSettings']>[0]
      );
    case 'searchParagraphsFts':
      return repo.searchParagraphsFts(
        args[0] as string,
        args[1] as string,
        args[2] as number | undefined
      );

    // Model Providers & Roles (secrets kept strictly in worker/main memory)
    case 'setSecrets': {
      secretsMap = { ...((args[0] as Record<string, string>) || {}) };
      return { ok: true };
    }
    case 'modelsGetSettings': {
      return modelsStore.toPublicState(modelsStore.readConfig(), secretsMap);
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
      return modelsStore.toPublicState(config, secretsMap);
    }
    case 'modelsDeleteProvider': {
      const config = modelsStore.deleteProvider(args[0] as string);
      return modelsStore.toPublicState(config, secretsMap);
    }
    case 'modelsSetLocalOnly': {
      const config = modelsStore.setLocalOnly(Boolean(args[0]));
      return modelsStore.toPublicState(config, secretsMap);
    }
    case 'modelsAssignRole': {
      const config = modelsStore.assignRole(
        args[0] as ModelRole,
        args[1] as RoleAssignment
      );
      return modelsStore.toPublicState(config, secretsMap);
    }
    case 'modelsListModels': {
      const provider = buildProvider(args[0] as string);
      return provider.listModels();
    }
    case 'modelsTestConnection': {
      const provider = buildProvider(args[0] as string);
      return provider.health();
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
        return await provider.health();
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
        resolution: 'update-canon' | 'fix-text' | 'disguise' | 'ignore' | 'dismiss-maybe';
      };
      if (!payload.bookId) return { ok: true };
      const issues = repo.resolveConflict(
        payload.bookId,
        payload.conflictId,
        payload.resolution
      );
      return { ok: true, issues };
    }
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
    const res: WorkerResponse = {
      type: 'response',
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    port.postMessage(res);
  }
});
