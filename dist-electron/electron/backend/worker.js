"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const worker_threads_1 = require("worker_threads");
const db_1 = require("./db");
const providers_1 = require("./providers");
const jobQueue_1 = require("./queue/jobQueue");
const port = worker_threads_1.parentPort;
if (!port) {
    throw new Error('Backend worker must be started inside a worker thread.');
}
const userDataPath = worker_threads_1.workerData.userDataPath;
const repo = new db_1.SqliteBookRepository(userDataPath);
const modelsStore = new providers_1.ModelsConfigStore(userDataPath);
let secretsMap = {};
const jobQueue = new jobQueue_1.JobQueue({
    repo,
    onStatusChanged: (snapshot) => {
        const ev = {
            type: 'event',
            channel: 'jobs:statusChanged',
            payload: snapshot,
        };
        port.postMessage(ev);
    },
    onSceneTimeSuggestion: (suggestion) => {
        const ev = {
            type: 'event',
            channel: 'storyTime:suggestion',
            payload: suggestion,
        };
        port.postMessage(ev);
    },
    onSuggestedEntitiesChanged: (payload) => {
        const ev = {
            type: 'event',
            channel: 'entities:suggestedChanged',
            payload,
        };
        port.postMessage(ev);
    },
    onIssuesChanged: (payload) => {
        const ev = {
            type: 'event',
            channel: 'issues:changed',
            payload,
        };
        port.postMessage(ev);
    },
    onProjectDelta: (delta) => {
        const ev = {
            type: 'event',
            channel: 'project:delta',
            payload: delta,
        };
        port.postMessage(ev);
    },
    getExtractionProvider: () => {
        const cfg = modelsStore.readConfig();
        const role = cfg.roles.extraction;
        if (!role?.providerId)
            return null;
        const providerCfg = cfg.providers.find((p) => p.id === role.providerId);
        if (!providerCfg || !providerCfg.enabled)
            return null;
        return {
            provider: (0, providers_1.createProviderInstance)(providerCfg, secretsMap[providerCfg.id] || null, cfg.localOnly),
            model: role.model,
        };
    },
    getVerificationProvider: () => {
        const cfg = modelsStore.readConfig();
        const role = cfg.roles.verification;
        if (!role?.providerId)
            return null;
        const providerCfg = cfg.providers.find((p) => p.id === role.providerId);
        if (!providerCfg || !providerCfg.enabled)
            return null;
        return {
            provider: (0, providers_1.createProviderInstance)(providerCfg, secretsMap[providerCfg.id] || null, cfg.localOnly),
            model: role.model,
        };
    },
    getContradictionThreshold: () => repo.getSettings().contradictionThreshold ?? 0.8,
});
function buildProvider(providerId) {
    const cfg = modelsStore.readConfig();
    const providerCfg = cfg.providers.find((p) => p.id === providerId);
    if (!providerCfg) {
        throw new Error(`Provider "${providerId}" not found.`);
    }
    return (0, providers_1.createProviderInstance)(providerCfg, secretsMap[providerCfg.id] || null, cfg.localOnly);
}
async function dispatch(method, args) {
    switch (method) {
        case 'listBooks':
            return repo.listBooks();
        case 'createBook':
            return repo.createBook(args[0]);
        case 'openBook': {
            const book = repo.openBook(args[0]);
            if (book) {
                jobQueue.resumeBookQueue(book.id);
            }
            return book;
        }
        case 'saveBook':
            return repo.saveBook(args[0]);
        case 'saveScene':
            return repo.saveScene(args[0], args[1]);
        case 'loadProject':
            return repo.loadProject(args[0]);
        case 'deleteBook':
            return repo.deleteBook(args[0]);
        case 'duplicateBook':
            return repo.duplicateBook(args[0]);
        case 'exportBook':
            return repo.exportBook(args[0], args[1]);
        case 'seedSampleBook':
            return repo.seedSampleBook();
        case 'getSettings':
            return repo.getSettings();
        case 'saveSettings':
            return repo.saveSettings(args[0]);
        case 'searchParagraphsFts':
            return repo.searchParagraphsFts(args[0], args[1], args[2]);
        // Model Providers & Roles (secrets kept strictly in worker/main memory)
        case 'setSecrets': {
            secretsMap = { ...(args[0] || {}) };
            return { ok: true };
        }
        case 'modelsGetSettings': {
            return modelsStore.toPublicState(modelsStore.readConfig(), secretsMap);
        }
        case 'modelsSaveProvider': {
            const input = args[0];
            // Never persist raw apiKey in modelsStore
            const sanitized = {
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
            const config = modelsStore.deleteProvider(args[0]);
            return modelsStore.toPublicState(config, secretsMap);
        }
        case 'modelsSetLocalOnly': {
            const config = modelsStore.setLocalOnly(Boolean(args[0]));
            return modelsStore.toPublicState(config, secretsMap);
        }
        case 'modelsAssignRole': {
            const config = modelsStore.assignRole(args[0], args[1]);
            return modelsStore.toPublicState(config, secretsMap);
        }
        case 'modelsListModels': {
            const provider = buildProvider(args[0]);
            return provider.listModels();
        }
        case 'modelsTestConnection': {
            const provider = buildProvider(args[0]);
            return provider.health();
        }
        case 'modelsCheckActiveHealth': {
            const cfg = modelsStore.readConfig();
            const targetId = cfg.roles.extraction?.providerId || cfg.providers[0]?.id;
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
            }
            catch (err) {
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
            const providerId = args[0];
            const model = args[1];
            const provider = buildProvider(providerId);
            if (!(provider instanceof providers_1.OllamaProvider)) {
                return { ok: false, error: 'Selected provider is not an Ollama endpoint.' };
            }
            try {
                await provider.pullModel(model, (progress) => {
                    const ev = {
                        type: 'event',
                        channel: 'models:pullProgress',
                        payload: progress,
                    };
                    port.postMessage(ev);
                });
                return { ok: true };
            }
            catch (err) {
                const errorMsg = err instanceof Error ? err.message : String(err);
                const ev = {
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
                port.postMessage(ev);
                return { ok: false, error: errorMsg };
            }
        }
        case 'jobsSyncParagraphs':
            return jobQueue.syncParagraphs(args[0]);
        case 'jobsRescanChapter':
            return jobQueue.rescanChapter(args[0], args[1]);
        case 'jobsRescanBook':
            return jobQueue.rescanBook(args[0]);
        case 'jobsGetStatus':
            return jobQueue.getStatusSnapshot(args[0]);
        case 'storyTimePlaceScene':
            return repo.placeScene(args[0], args[1], args[2], args[3]);
        case 'storyTimeGetOrder':
            return repo.getStoryTimeOrder(args[0]);
        case 'storyTimeGetStateAt':
            return repo.getStateAt(args[0], args[1], args[2]);
        case 'entitiesGetSuggested':
            return repo.getSuggestedEntities(args[0]);
        case 'entitiesConfirmSuggested':
            return repo.confirmSuggestedEntity(args[0], args[1]);
        case 'entitiesMergeSuggested':
            return repo.mergeSuggestedEntity(args[0], args[1], args[2]);
        case 'entitiesIgnoreSuggested':
            return repo.ignoreSuggestedEntity(args[0], args[1]);
        case 'factsGetRegistry':
            return repo.getAttributeRegistry();
        case 'factsSaveRegistry':
            return repo.saveAttributeRegistry(args[0]);
        case 'factsResetRegistry':
            return repo.resetAttributeRegistry();
        case 'factsGetStateAt':
            return repo.getStateAt(args[0], args[1], args[2]);
        case 'factsGetEntityDossier':
            return repo.getEntityDossier(args[0], args[1], args[2]);
        case 'factsUpsertFact': {
            const res = repo.upsertFact(args[0], args[1]);
            return { id: res.id };
        }
        case 'canonGetIssues':
            return repo.getIssues(args[0]);
        case 'canonUpdateState': {
            const payload = args[0];
            if (!payload.bookId)
                return { ok: true };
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
            const payload = args[0];
            if (!payload.bookId)
                return { ok: true };
            const issues = repo.resolveConflict(payload.bookId, payload.conflictId, payload.resolution);
            return { ok: true, issues };
        }
        case 'timelineQueryEvents':
            return repo.queryTimelineEvents(args[0], args[1]);
        case 'timelineAddManualEvent':
            return repo.addManualEvent(args[0], args[1]);
        case 'timelineUpdateEvent':
            return repo.updateTimelineEvent(args[0], args[1], args[2]);
        case 'timelineReorderEvents':
            return repo.reorderTimelineEvents(args[0], args[1], args[2], args[3]);
        case 'graphGetDerived':
            return repo.getDerivedRelationshipGraph(args[0], args[1]);
        default:
            throw new Error(`Unknown worker method: ${String(method)}`);
    }
}
port.on('message', async (req) => {
    try {
        const result = await dispatch(req.method, req.args || []);
        const res = {
            type: 'response',
            id: req.id,
            ok: true,
            result,
        };
        port.postMessage(res);
    }
    catch (err) {
        const res = {
            type: 'response',
            id: req.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        };
        port.postMessage(res);
    }
});
