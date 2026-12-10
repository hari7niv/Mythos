"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const worker_threads_1 = require("worker_threads");
const db_1 = require("./db");
const logger_1 = require("./logging/logger");
const importExport_1 = require("./importExport");
const askStory_1 = require("./pipeline/askStory");
const providers_1 = require("./providers");
const jobQueue_1 = require("./queue/jobQueue");
const writing_1 = require("./writing");
const port = worker_threads_1.parentPort;
if (!port) {
    throw new Error('Backend worker must be started inside a worker thread.');
}
const userDataPath = worker_threads_1.workerData.userDataPath;
const logger = new logger_1.StructuredLogger(userDataPath);
const repo = new db_1.SqliteBookRepository(userDataPath);
const modelsStore = new providers_1.ModelsConfigStore(userDataPath);
(0, providers_1.setGlobalNetworkBlocked)(modelsStore.readConfig().blockAllNetwork);
logger.info('worker', 'startup', { pid: process.pid });
const languageTool = new writing_1.LocalLanguageToolManager({ userDataPath });
let secretsMap = {};
let keychainAvailableFlag = true;
process.on('exit', () => {
    void languageTool.stop();
});
const warmupManager = new providers_1.ExtractionWarmupManager({
    onStatusChanged: (status) => {
        const ev = {
            type: 'event',
            channel: 'models:warmupStatus',
            payload: status,
        };
        port.postMessage(ev);
    },
});
function getRoleProvider(roleName) {
    const cfg = modelsStore.readConfig();
    const role = cfg.roles[roleName];
    if (!role?.providerId)
        return null;
    const providerCfg = cfg.providers.find((p) => p.id === role.providerId);
    if (!providerCfg || !providerCfg.enabled)
        return null;
    return {
        provider: (0, providers_1.createProviderInstance)(providerCfg, secretsMap[providerCfg.id] || null, cfg.localOnly, {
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
        }),
        model: role.model,
        roleConfig: role,
    };
}
async function warmupAssignedExtraction(opts) {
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
const jobQueue = new jobQueue_1.JobQueue({
    repo,
    warmupManager,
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
    onWritingIssuesChanged: (payload) => {
        const ev = {
            type: 'event',
            channel: 'writing:issuesChanged',
            payload,
        };
        port.postMessage(ev);
    },
    onRebuildProgress: (payload) => {
        const ev = {
            type: 'event',
            channel: 'jobs:rebuildProgress',
            payload,
        };
        port.postMessage(ev);
    },
    onScanProgress: (payload) => {
        const ev = {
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
    getSpellGrammarSettings: () => repo.getSettings().spellGrammar ?? {
        dictionaryLocale: 'en-US',
        languageToolEnabled: false,
        allowFragmentsInFiction: true,
    },
    getExtractionProvider: () => getRoleProvider('extraction'),
    getVerificationProvider: () => getRoleProvider('verification'),
    getEmbeddingsProvider: () => getRoleProvider('embeddings'),
    getContradictionThreshold: () => repo.getSettings().contradictionThreshold ?? 0.8,
});
function buildProvider(providerId) {
    const cfg = modelsStore.readConfig();
    const providerCfg = cfg.providers.find((p) => p.id === providerId);
    if (!providerCfg) {
        throw new Error(`Provider "${providerId}" not found.`);
    }
    return (0, providers_1.createProviderInstance)(providerCfg, secretsMap[providerCfg.id] || null, cfg.localOnly, {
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
    });
}
async function dispatch(method, args) {
    switch (method) {
        case 'listBooks':
            return repo.listBooks();
        case 'createBook':
            return repo.createBook(args[0]);
        case 'openBook': {
            const book = await repo.openBookWithBackup(args[0]);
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
        case 'exportBook': {
            const bookId = args[0];
            const format = args[1];
            if (format === 'docx') {
                return repo.exportBookDocx(bookId);
            }
            if (format === 'mythos') {
                return repo.exportBookMythos(bookId);
            }
            return repo.exportBook(bookId, format);
        }
        case 'libraryCheckBookIntegrity':
            return repo.checkBookIntegrity(args[0]);
        case 'libraryListBackups':
            return repo.listBackups(args[0]);
        case 'libraryCreateBackup':
            return repo.createBackup(args[0]);
        case 'libraryRestoreBackup':
            return repo.restoreBackup(args[0], args[1]);
        case 'libraryImportBookPackage':
            return repo.importBookPackage(args[0]);
        case 'libraryParseManuscriptFile': {
            const filePath = args[0];
            const jobId = args[1] || '';
            return (0, importExport_1.parseManuscriptFileToPreview)({
                filePath,
                jobId,
                onProgress: (ev) => {
                    port?.postMessage({
                        type: 'event',
                        channel: 'library:importProgress',
                        payload: ev,
                    });
                },
            });
        }
        case 'libraryParseManuscriptText': {
            const input = args[0];
            return (0, importExport_1.parseManuscriptTextToPreview)({
                kind: input.kind,
                title: input.title,
                text: input.text,
                jobId: input.jobId || '',
                onProgress: (ev) => {
                    port?.postMessage({
                        type: 'event',
                        channel: 'library:importProgress',
                        payload: ev,
                    });
                },
            });
        }
        case 'libraryCommitImportedBook': {
            const input = args[0];
            const jobId = args[1] || '';
            return repo.commitImportedBook(input, jobId, (ev) => {
                port?.postMessage({
                    type: 'event',
                    channel: 'library:importProgress',
                    payload: ev,
                });
            });
        }
        case 'seedSampleBook':
            return repo.seedSampleBook();
        case 'getSettings':
            return repo.getSettings();
        case 'saveSettings': {
            const next = args[0];
            const res = repo.saveSettings(next);
            if (next.spellGrammar) {
                void languageTool.ensureStatus(next.spellGrammar).catch(() => { });
            }
            return res;
        }
        case 'searchParagraphsFts':
            return repo.searchParagraphsFts(args[0], args[1], args[2]);
        // Model Providers & Roles (secrets kept strictly in worker/main memory)
        case 'setSecrets': {
            secretsMap = { ...(args[0] || {}) };
            if (typeof args[1] === 'boolean') {
                keychainAvailableFlag = args[1];
            }
            // Trigger warm-up of the assigned Extraction model on app start
            void warmupAssignedExtraction().catch(() => { });
            return { ok: true };
        }
        case 'modelsGetSettings': {
            return modelsStore.toPublicState(modelsStore.readConfig(), secretsMap, keychainAvailableFlag);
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
            void jobQueue.probeAndResumePausedBooks();
            return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
        }
        case 'modelsDeleteProvider': {
            const config = modelsStore.deleteProvider(args[0]);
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
            (0, providers_1.setGlobalNetworkBlocked)(config.blockAllNetwork);
            if (!blocked) {
                void jobQueue.probeAndResumePausedBooks();
            }
            return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
        }
        case 'modelsGetPrivacyReport': {
            return modelsStore.buildPrivacyReport();
        }
        case 'modelsSetTrustedLanHosts': {
            const hosts = Array.isArray(args[0]) ? args[0] : [];
            const config = modelsStore.setTrustedLanHosts(hosts);
            void jobQueue.probeAndResumePausedBooks();
            return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
        }
        case 'modelsSetOnboardingCompleted': {
            const config = modelsStore.setOnboardingCompleted(Boolean(args[0]));
            return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
        }
        case 'modelsAssignRole': {
            const roleName = args[0];
            const assignment = args[1];
            const config = modelsStore.assignRole(roleName, assignment);
            if (roleName === 'extraction') {
                warmupManager.invalidate();
                warmupManager.syncAssignment(assignment.providerId, assignment.model);
                jobQueue.resumePausedBooks(true);
                void warmupAssignedExtraction({ force: false }).catch(() => { });
            }
            return modelsStore.toPublicState(config, secretsMap, keychainAvailableFlag);
        }
        case 'modelsListModels': {
            const provider = buildProvider(args[0]);
            return provider.listModels();
        }
        case 'modelsTestConnection': {
            const provider = buildProvider(args[0]);
            const res = await provider.health();
            if (res.ok) {
                void jobQueue.probeAndResumePausedBooks();
            }
            return res;
        }
        case 'modelsTestRole': {
            const role = args[0];
            const cfg = modelsStore.readConfig();
            const roleCfg = cfg.roles[role];
            const rp = getRoleProvider(role);
            if (!rp) {
                return (0, providers_1.testRoleAssignment)({
                    role,
                    provider: null,
                    model: roleCfg?.model || '',
                    roleConfig: roleCfg,
                });
            }
            const promptOnlyModels = modelsStore.getPromptOnlyModelsForProvider(roleCfg.providerId);
            return (0, providers_1.testRoleAssignment)({
                role,
                provider: rp.provider,
                model: rp.model,
                roleConfig: rp.roleConfig,
                promptOnlyModels,
            });
        }
        case 'modelsDetectLocalProviders': {
            return (0, providers_1.detectLocalProviders)();
        }
        case 'modelsTestSampleExtraction': {
            const providerId = args[0];
            const model = args[1];
            const cfg = modelsStore.readConfig();
            const provider = buildProvider(providerId);
            const res = await (0, providers_1.runSampleExtractionTest)({
                provider,
                model,
                roleConfig: cfg.roles.extraction,
            });
            if (res.ok &&
                typeof res.tokensPerSec === 'number' &&
                res.tokensPerSec > 0) {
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
            const opts = args[0] || undefined;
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
                const res = await provider.health();
                if (res.ok) {
                    void jobQueue.probeAndResumePausedBooks();
                }
                return res;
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
        case 'jobsRetryJob':
            return jobQueue.retryJob(args[0], args[1]);
        case 'jobsRetryAllFailed':
            return jobQueue.retryAllFailed(args[0]);
        case 'jobsPauseQueue':
            return jobQueue.pauseQueue(args[0]);
        case 'jobsResumeQueue':
            return jobQueue.resumeQueue(args[0]);
        case 'jobsClearCompleted':
            return jobQueue.clearCompleted(args[0]);
        case 'jobsReduceContextAndResume': {
            const bookId = args[0];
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
            return jobQueue.startRebuildAnalysis(args[0]);
        case 'jobsCancelRebuildAnalysis':
            return jobQueue.cancelRebuildAnalysis(args[0]);
        case 'jobsResumeRebuildAnalysis':
            return jobQueue.resumeRebuildAnalysis(args[0]);
        case 'jobsGetRebuildProgress':
            return jobQueue.getRebuildProgress(args[0]);
        case 'jobsGetBookScanEstimate': {
            const cfg = modelsStore.readConfig();
            return repo.getBookScanEstimate(args[0], cfg.measuredTokensPerSec ?? null);
        }
        case 'jobsStartBookScan':
            return jobQueue.startBookScan(args[0], args[1], args[2]);
        case 'jobsPauseBookScan':
            return jobQueue.pauseBookScan(args[0]);
        case 'jobsResumeBookScan':
            return jobQueue.resumeBookScan(args[0]);
        case 'jobsCancelBookScan':
            return jobQueue.cancelBookScan(args[0]);
        case 'jobsGetBookScanProgress':
            return jobQueue.getBookScanProgress(args[0]);
        case 'jobsFinishEntityReview':
            return jobQueue.finishEntityReview(args[0]);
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
        case 'entitiesGetReviewBundle':
            return repo.getEntityReviewBundle(args[0]);
        case 'entitiesBulkResolveSuggested':
            return repo.bulkResolveSuggestedEntities(args[0], args[1]);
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
        case 'canonGetPrecisionFeedback':
            return repo.getPrecisionFeedback(args[0]);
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
            const precisionFeedback = repo.getPrecisionFeedback(payload.bookId);
            return { ok: true, issues, precisionFeedback };
        }
        case 'seriesList':
            return repo.listSeries();
        case 'seriesCreate':
            return repo.createSeries(args[0]);
        case 'seriesUpdate':
            return repo.updateSeries(args[0], args[1]);
        case 'seriesDelete':
            return { ok: repo.deleteSeries(args[0]) };
        case 'seriesAssignBook':
            return repo.assignBookToSeries(args[0], args[1] ?? null, args[2]);
        case 'seriesGetSharedCanon':
            return repo.getSeriesSharedCanon(args[0]);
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
        case 'jobsFlushChapterSummary': {
            await jobQueue.flushChapterSummary(args[0], args[1]);
            return { ok: true };
        }
        case 'aiAskLore': {
            const query = args[0];
            const scope = args[1] || { maxChapter: 999 };
            const bookId = scope.bookId || repo.listBooks().lastOpenedBookId;
            if (!bookId)
                return null;
            const chatPair = getRoleProvider('askStory');
            if (!chatPair)
                return null;
            const embeddingsPair = getRoleProvider('embeddings');
            const queryId = scope.queryId || `qa_${Date.now()}`;
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                const entry = await (0, askStory_1.answerAskStory)({
                    db,
                    query,
                    scope,
                    chatProvider: chatPair.provider,
                    chatModel: chatPair.model,
                    roleConfig: chatPair.roleConfig,
                    embeddingsProvider: embeddingsPair?.provider ?? null,
                    embeddingsModel: embeddingsPair?.model,
                    onToken: (token) => {
                        const ev = {
                            type: 'event',
                            channel: 'askStory:stream',
                            payload: { bookId, queryId, token, done: false },
                        };
                        port?.postMessage(ev);
                    },
                });
                const doneEv = {
                    type: 'event',
                    channel: 'askStory:stream',
                    payload: { bookId, queryId, token: '', done: true, entry },
                };
                port?.postMessage(doneEv);
                return entry;
            }
            finally {
                db.close();
            }
        }
        case 'writingGetSceneIssues': {
            const bookId = args[0];
            const sceneId = args[1];
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                return (0, writing_1.getSceneWritingIssuesFromDb)(db, sceneId);
            }
            finally {
                db.close();
            }
        }
        case 'writingAddToDictionary': {
            const bookId = args[0];
            const word = args[1];
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                (0, writing_1.addWordToBookDictionary)(db, word, 'custom');
                const affectedScenes = db
                    .prepare(`SELECT DISTINCT scene_id AS sceneId FROM paragraph_writing_issues WHERE LOWER(word) = LOWER(?)`)
                    .all(word.trim());
                db.prepare(`DELETE FROM paragraph_writing_issues WHERE LOWER(word) = LOWER(?)`).run(word.trim());
                for (const s of affectedScenes) {
                    const issues = (0, writing_1.getSceneWritingIssuesFromDb)(db, s.sceneId);
                    db.prepare(`UPDATE scenes SET spelling_issues_json = ? WHERE id = ?`).run(JSON.stringify(issues), s.sceneId);
                    port?.postMessage({
                        type: 'event',
                        channel: 'writing:issuesChanged',
                        payload: { bookId, sceneId: s.sceneId, issues },
                    });
                }
                return { ok: true };
            }
            finally {
                db.close();
            }
        }
        case 'writingIgnoreIssue': {
            const bookId = args[0];
            const sceneId = args[1];
            const issueId = args[2];
            const word = args[3];
            const rule = args[4];
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                if (rule && issueId.startsWith('gr_')) {
                    (0, writing_1.addWordToBookDictionary)(db, rule, 'ignored');
                }
                else if (word) {
                    (0, writing_1.addWordToBookDictionary)(db, word, 'ignored');
                }
                db.prepare(`DELETE FROM paragraph_writing_issues WHERE id = ?`).run(issueId);
                const issues = (0, writing_1.getSceneWritingIssuesFromDb)(db, sceneId);
                db.prepare(`UPDATE scenes SET spelling_issues_json = ? WHERE id = ?`).run(JSON.stringify(issues), sceneId);
                port?.postMessage({
                    type: 'event',
                    channel: 'writing:issuesChanged',
                    payload: { bookId, sceneId, issues },
                });
                return { ok: true };
            }
            finally {
                db.close();
            }
        }
        case 'writingRecheckScene': {
            const bookId = args[0];
            const sceneId = args[1];
            const spellSettings = repo.getSettings().spellGrammar ?? {
                dictionaryLocale: 'en-US',
                languageToolEnabled: false,
                allowFragmentsInFiction: true,
            };
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                const issues = await (0, writing_1.recheckSceneWritingIssues)({
                    db,
                    sceneId,
                    settings: spellSettings,
                    languageTool,
                });
                port?.postMessage({
                    type: 'event',
                    channel: 'writing:issuesChanged',
                    payload: { bookId, sceneId, issues },
                });
                return issues;
            }
            finally {
                db.close();
            }
        }
        case 'writingGetBookDictionary': {
            const bookId = args[0];
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                return (0, writing_1.listBookDictionary)(db);
            }
            finally {
                db.close();
            }
        }
        case 'writingRemoveFromDictionary': {
            const bookId = args[0];
            const word = args[1];
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
            try {
                (0, writing_1.removeWordFromBookDictionary)(db, word);
                return { ok: true };
            }
            finally {
                db.close();
            }
        }
        case 'writingGetLanguageToolStatus': {
            const spellSettings = repo.getSettings().spellGrammar ?? {
                dictionaryLocale: 'en-US',
                languageToolEnabled: false,
                allowFragmentsInFiction: true,
            };
            return languageTool.ensureStatus(spellSettings);
        }
        case 'diagnosticsGetReport': {
            const targetBookId = typeof args[0] === 'string' && args[0].trim() ? args[0].trim() : null;
            const cfg = modelsStore.readConfig();
            const pub = modelsStore.toPublicState(cfg, secretsMap, keychainAvailableFlag);
            const privacy = modelsStore.buildPrivacyReport(cfg);
            const providerChecks = await Promise.all(pub.providers.map(async (p) => {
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
                }
                catch (err) {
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
            }));
            const booksList = repo.listBooks().books;
            let totalLibraryBytes = 0;
            for (const b of booksList) {
                try {
                    const fp = repo.bookFilePath(b.id);
                    if (fs_1.default.existsSync(fp)) {
                        totalLibraryBytes += fs_1.default.statSync(fp).size;
                    }
                }
                catch {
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
            let sizeBytes = null;
            let filePath = null;
            let integrityOk = null;
            let quickCheckResult = null;
            let schemaVersion = null;
            if (activeId) {
                filePath = repo.bookFilePath(activeId);
                if (fs_1.default.existsSync(filePath)) {
                    try {
                        sizeBytes = fs_1.default.statSync(filePath).size;
                    }
                    catch {
                        sizeBytes = null;
                    }
                    const integ = (0, db_1.checkBookIntegrityOnDisk)(filePath);
                    integrityOk = integ.ok;
                    quickCheckResult = integ.quickCheckResult;
                    schemaVersion = integ.schemaVersion;
                }
            }
            const report = {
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
                    expectedVersion: db_1.LATEST_SCHEMA_VERSION,
                },
                logFilePath: logger.getLogFilePath(),
                recentErrors: logger.getRecentErrors(50),
            };
            return report;
        }
        case 'jobsResumeBooks': {
            const bookIds = Array.isArray(args[0]) ? args[0] : [];
            for (const id of bookIds) {
                jobQueue.resumeBookQueue(id);
            }
            return { ok: true };
        }
        case 'shutdown': {
            jobQueue.dispose();
            await repo.flushPendingBackups().catch(() => { });
            await languageTool.stop();
            try {
                const index = repo.listBooks();
                for (const b of index.books) {
                    const fp = repo.bookFilePath(b.id);
                    try {
                        const db = (0, db_1.openBookDatabase)(fp);
                        try {
                            db.pragma('wal_checkpoint(TRUNCATE)');
                        }
                        finally {
                            db.close();
                        }
                    }
                    catch {
                        // Skip unreadable DB on shutdown
                    }
                }
            }
            catch {
                // Ignore book list errors on shutdown
            }
            return { ok: true };
        }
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
        logger.error('worker', `rpc_failed:${String(req.method)}`, err, {
            method: req.method,
        });
        const res = {
            type: 'response',
            id: req.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        };
        port.postMessage(res);
    }
});
