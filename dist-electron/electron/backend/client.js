"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BackendClient = void 0;
const path_1 = __importDefault(require("path"));
const worker_threads_1 = require("worker_threads");
const STREAMING_OR_LONG_METHODS = new Set([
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
class BackendClient {
    userDataPath;
    scriptPath;
    callTimeoutMs;
    maxRestarts;
    restartBaseDelayMs;
    worker;
    workerAlive = false;
    nextId = 1;
    disposed = false;
    restartAttempts = 0;
    totalRestarts = 0;
    lastRestartAt = null;
    lastRestartReason = null;
    restartTimer = null;
    healthyResetTimer = null;
    secrets = {};
    keychainAvailable = true;
    activeBookIds = new Set();
    pending = new Map();
    pullListeners = new Set();
    warmupListeners = new Set();
    jobStatusListeners = new Set();
    timeSuggestionListeners = new Set();
    suggestedEntityListeners = new Set();
    issuesChangedListeners = new Set();
    projectDeltaListeners = new Set();
    askStoryStreamListeners = new Set();
    writingIssuesListeners = new Set();
    importProgressListeners = new Set();
    rebuildProgressListeners = new Set();
    scanProgressListeners = new Set();
    workerStatusListeners = new Set();
    constructor(userDataPath, workerScriptPath, options) {
        this.userDataPath = userDataPath;
        this.scriptPath = workerScriptPath || path_1.default.join(__dirname, 'worker.js');
        this.callTimeoutMs = options?.callTimeoutMs ?? 30_000;
        this.maxRestarts = options?.maxRestarts ?? 5;
        this.restartBaseDelayMs = options?.restartBaseDelayMs ?? 500;
        this.spawnWorker();
    }
    emitWorkerStatus(status) {
        this.workerStatusListeners.forEach((cb) => cb(status));
    }
    rejectAllPending(err) {
        for (const [, entry] of this.pending) {
            if (entry.timer)
                clearTimeout(entry.timer);
            entry.reject(err);
        }
        this.pending.clear();
    }
    spawnWorker() {
        const w = new worker_threads_1.Worker(this.scriptPath, {
            workerData: { userDataPath: this.userDataPath },
        });
        this.worker = w;
        this.workerAlive = true;
        w.on('message', (msg) => {
            if (w !== this.worker)
                return;
            if (msg.type === 'event') {
                if (msg.channel === 'models:pullProgress') {
                    this.pullListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'models:warmupStatus') {
                    this.warmupListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'jobs:statusChanged') {
                    this.jobStatusListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'storyTime:suggestion') {
                    this.timeSuggestionListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'entities:suggestedChanged') {
                    this.suggestedEntityListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'issues:changed') {
                    this.issuesChangedListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'project:delta') {
                    this.projectDeltaListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'askStory:stream') {
                    this.askStoryStreamListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'writing:issuesChanged') {
                    this.writingIssuesListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'library:importProgress') {
                    this.importProgressListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'jobs:rebuildProgress') {
                    this.rebuildProgressListeners.forEach((cb) => cb(msg.payload));
                }
                else if (msg.channel === 'jobs:scanProgress') {
                    this.scanProgressListeners.forEach((cb) => cb(msg.payload));
                }
                return;
            }
            const entry = this.pending.get(msg.id);
            if (!entry)
                return;
            this.pending.delete(msg.id);
            if (entry.timer)
                clearTimeout(entry.timer);
            if (msg.ok) {
                entry.resolve(msg.result);
            }
            else {
                entry.reject(new Error(msg.error || 'Backend worker error'));
            }
        });
        const handleCrash = (reason) => {
            if (w !== this.worker)
                return;
            this.workerAlive = false;
            if (this.healthyResetTimer) {
                clearTimeout(this.healthyResetTimer);
                this.healthyResetTimer = null;
            }
            this.rejectAllPending(new Error(reason));
            if (this.disposed)
                return;
            if (this.restartAttempts >= this.maxRestarts) {
                this.emitWorkerStatus({
                    state: 'failed',
                    attempt: this.restartAttempts,
                    maxAttempts: this.maxRestarts,
                    message: 'Background engine stopped repeatedly and could not restart. Please restart Mythos.',
                    fatal: true,
                });
                return;
            }
            this.restartAttempts += 1;
            this.totalRestarts += 1;
            this.lastRestartAt = new Date().toISOString();
            this.lastRestartReason = reason;
            const attempt = this.restartAttempts;
            const delayMs = Math.min(16_000, this.restartBaseDelayMs * Math.pow(2, attempt - 1));
            this.emitWorkerStatus({
                state: 'restarting',
                attempt,
                maxAttempts: this.maxRestarts,
                message: `Restarting background engine (${attempt}/${this.maxRestarts})…`,
            });
            this.restartTimer = setTimeout(() => {
                this.restartTimer = null;
                if (this.disposed)
                    return;
                this.spawnWorker();
                void this.recoverAfterRestart(attempt);
            }, delayMs);
        };
        w.on('error', (err) => {
            handleCrash(`Background worker error: ${err instanceof Error ? err.message : String(err)}`);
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
    async recoverAfterRestart(attempt) {
        try {
            await this.callWithTimeout('setSecrets', 5000, this.secrets, this.keychainAvailable);
            if (this.activeBookIds.size > 0) {
                await this.callWithTimeout('jobsResumeBooks', 5000, Array.from(this.activeBookIds));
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
        }
        catch {
            // If recovery fails, exit/error handler or next call will report
        }
    }
    callWithTimeout(method, timeoutMs, ...args) {
        if (this.disposed && method !== 'shutdown') {
            return Promise.reject(new Error('Background worker is disposed.'));
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            let timer = null;
            if (timeoutMs !== null && timeoutMs > 0) {
                timer = setTimeout(() => {
                    if (!this.pending.has(id))
                        return;
                    this.pending.delete(id);
                    reject(new Error(`Worker call "${method}" timed out after ${timeoutMs}ms`));
                }, timeoutMs);
            }
            this.pending.set(id, { resolve, reject, timer });
            try {
                const req = { id, method, args };
                this.worker.postMessage(req);
            }
            catch (err) {
                this.pending.delete(id);
                if (timer)
                    clearTimeout(timer);
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }
    call(method, ...args) {
        const timeout = STREAMING_OR_LONG_METHODS.has(method)
            ? null
            : this.callTimeoutMs;
        return this.callWithTimeout(method, timeout, ...args);
    }
    onPullProgress(cb) {
        this.pullListeners.add(cb);
        return () => {
            this.pullListeners.delete(cb);
        };
    }
    onWarmupStatus(cb) {
        this.warmupListeners.add(cb);
        return () => {
            this.warmupListeners.delete(cb);
        };
    }
    onJobStatusChanged(cb) {
        this.jobStatusListeners.add(cb);
        return () => {
            this.jobStatusListeners.delete(cb);
        };
    }
    onSceneTimeSuggestion(cb) {
        this.timeSuggestionListeners.add(cb);
        return () => {
            this.timeSuggestionListeners.delete(cb);
        };
    }
    onSuggestedEntitiesChanged(cb) {
        this.suggestedEntityListeners.add(cb);
        return () => {
            this.suggestedEntityListeners.delete(cb);
        };
    }
    onIssuesChanged(cb) {
        this.issuesChangedListeners.add(cb);
        return () => {
            this.issuesChangedListeners.delete(cb);
        };
    }
    onProjectDelta(cb) {
        this.projectDeltaListeners.add(cb);
        return () => {
            this.projectDeltaListeners.delete(cb);
        };
    }
    onAskStoryStream(cb) {
        this.askStoryStreamListeners.add(cb);
        return () => {
            this.askStoryStreamListeners.delete(cb);
        };
    }
    onWritingIssuesChanged(cb) {
        this.writingIssuesListeners.add(cb);
        return () => {
            this.writingIssuesListeners.delete(cb);
        };
    }
    onWorkerStatus(cb) {
        this.workerStatusListeners.add(cb);
        return () => {
            this.workerStatusListeners.delete(cb);
        };
    }
    onImportProgress(cb) {
        this.importProgressListeners.add(cb);
        return () => {
            this.importProgressListeners.delete(cb);
        };
    }
    onRebuildProgress(cb) {
        this.rebuildProgressListeners.add(cb);
        return () => {
            this.rebuildProgressListeners.delete(cb);
        };
    }
    onScanProgress(cb) {
        this.scanProgressListeners.add(cb);
        return () => {
            this.scanProgressListeners.delete(cb);
        };
    }
    setSecrets(secrets, keychainAvailable = true) {
        this.secrets = { ...(secrets || {}) };
        this.keychainAvailable = keychainAvailable;
        return this.call('setSecrets', this.secrets, this.keychainAvailable);
    }
    listBooks() {
        return this.call('listBooks');
    }
    createBook(input) {
        return this.call('createBook', input).then((b) => {
            if (b?.id)
                this.activeBookIds.add(b.id);
            return b;
        });
    }
    openBook(bookId) {
        this.activeBookIds.add(bookId);
        return this.call('openBook', bookId);
    }
    saveBook(book) {
        return this.call('saveBook', book);
    }
    saveScene(scene, bookId) {
        return this.call('saveScene', scene, bookId);
    }
    loadProject(bookId) {
        return this.call('loadProject', bookId);
    }
    deleteBook(bookId) {
        this.activeBookIds.delete(bookId);
        return this.call('deleteBook', bookId);
    }
    duplicateBook(bookId) {
        return this.call('duplicateBook', bookId);
    }
    exportBook(bookId, format) {
        return this.call('exportBook', bookId, format);
    }
    libraryCheckBookIntegrity(bookId) {
        return this.call('libraryCheckBookIntegrity', bookId);
    }
    libraryListBackups(bookId) {
        return this.call('libraryListBackups', bookId);
    }
    libraryCreateBackup(bookId) {
        return this.call('libraryCreateBackup', bookId);
    }
    libraryRestoreBackup(bookId, filename) {
        return this.call('libraryRestoreBackup', bookId, filename);
    }
    libraryImportBookPackage(filePath) {
        return this.call('libraryImportBookPackage', filePath).then((b) => {
            if (b?.id)
                this.activeBookIds.add(b.id);
            return b;
        });
    }
    libraryParseManuscriptFile(filePath, jobId) {
        return this.call('libraryParseManuscriptFile', filePath, jobId);
    }
    libraryParseManuscriptText(input) {
        return this.call('libraryParseManuscriptText', input);
    }
    libraryCommitImportedBook(input, jobId) {
        return this.call('libraryCommitImportedBook', input, jobId).then((b) => {
            if (b?.id)
                this.activeBookIds.add(b.id);
            return b;
        });
    }
    seedSampleBook() {
        return this.call('seedSampleBook');
    }
    getSettings() {
        return this.call('getSettings');
    }
    saveSettings(settings) {
        return this.call('saveSettings', settings);
    }
    searchParagraphsFts(bookId, query, limit) {
        return this.call('searchParagraphsFts', bookId, query, limit);
    }
    modelsGetSettings() {
        return this.call('modelsGetSettings');
    }
    modelsSaveProvider(input) {
        return this.call('modelsSaveProvider', input);
    }
    modelsDeleteProvider(providerId) {
        return this.call('modelsDeleteProvider', providerId);
    }
    modelsSetLocalOnly(localOnly) {
        return this.call('modelsSetLocalOnly', localOnly);
    }
    modelsSetBlockAllNetwork(blockAllNetwork) {
        return this.call('modelsSetBlockAllNetwork', blockAllNetwork);
    }
    modelsGetPrivacyReport() {
        return this.call('modelsGetPrivacyReport');
    }
    modelsSetTrustedLanHosts(hosts) {
        return this.call('modelsSetTrustedLanHosts', hosts);
    }
    modelsSetOnboardingCompleted(completed) {
        return this.call('modelsSetOnboardingCompleted', completed);
    }
    modelsAssignRole(role, assignment) {
        return this.call('modelsAssignRole', role, assignment);
    }
    modelsListModels(providerId) {
        return this.call('modelsListModels', providerId);
    }
    modelsTestConnection(providerId) {
        return this.call('modelsTestConnection', providerId);
    }
    modelsTestRole(role) {
        return this.callWithTimeout('modelsTestRole', Math.max(this.callTimeoutMs, 60_000), role);
    }
    modelsDetectLocalProviders() {
        return this.call('modelsDetectLocalProviders');
    }
    modelsTestSampleExtraction(providerId, model) {
        return this.callWithTimeout('modelsTestSampleExtraction', Math.max(this.callTimeoutMs, 195_000), providerId, model);
    }
    modelsWarmupExtraction(opts) {
        return this.callWithTimeout('modelsWarmupExtraction', Math.max(this.callTimeoutMs, 195_000), opts);
    }
    modelsBypassWarmup() {
        return this.call('modelsBypassWarmup');
    }
    modelsGetWarmupStatus() {
        return this.call('modelsGetWarmupStatus');
    }
    modelsCheckActiveHealth() {
        return this.call('modelsCheckActiveHealth');
    }
    modelsPullOllamaModel(providerId, model) {
        return this.call('modelsPullOllamaModel', providerId, model);
    }
    jobsSyncParagraphs(payload) {
        return this.call('jobsSyncParagraphs', payload);
    }
    jobsRescanChapter(bookId, chapterNumber) {
        return this.call('jobsRescanChapter', bookId, chapterNumber);
    }
    jobsRescanBook(bookId) {
        return this.call('jobsRescanBook', bookId);
    }
    jobsRetryJob(bookId, jobId) {
        return this.call('jobsRetryJob', bookId, jobId);
    }
    jobsRetryAllFailed(bookId) {
        return this.call('jobsRetryAllFailed', bookId);
    }
    jobsPauseQueue(bookId) {
        return this.call('jobsPauseQueue', bookId);
    }
    jobsResumeQueue(bookId) {
        return this.call('jobsResumeQueue', bookId);
    }
    jobsClearCompleted(bookId) {
        return this.call('jobsClearCompleted', bookId);
    }
    jobsReduceContextAndResume(bookId) {
        return this.call('jobsReduceContextAndResume', bookId);
    }
    jobsRebuildAnalysis(bookId) {
        return this.call('jobsRebuildAnalysis', bookId);
    }
    jobsCancelRebuildAnalysis(bookId) {
        return this.call('jobsCancelRebuildAnalysis', bookId);
    }
    jobsResumeRebuildAnalysis(bookId) {
        return this.call('jobsResumeRebuildAnalysis', bookId);
    }
    jobsGetRebuildProgress(bookId) {
        return this.call('jobsGetRebuildProgress', bookId);
    }
    jobsGetBookScanEstimate(bookId) {
        return this.call('jobsGetBookScanEstimate', bookId);
    }
    jobsStartBookScan(bookId, mode, opts) {
        return this.call('jobsStartBookScan', bookId, mode, opts);
    }
    jobsPauseBookScan(bookId) {
        return this.call('jobsPauseBookScan', bookId);
    }
    jobsResumeBookScan(bookId) {
        return this.call('jobsResumeBookScan', bookId);
    }
    jobsCancelBookScan(bookId) {
        return this.call('jobsCancelBookScan', bookId);
    }
    jobsGetBookScanProgress(bookId) {
        return this.call('jobsGetBookScanProgress', bookId);
    }
    jobsFinishEntityReview(bookId) {
        return this.call('jobsFinishEntityReview', bookId);
    }
    jobsGetStatus(bookId) {
        return this.call('jobsGetStatus', bookId);
    }
    storyTimePlaceScene(bookId, sceneId, mode, anchor) {
        return this.call('storyTimePlaceScene', bookId, sceneId, mode, anchor);
    }
    storyTimeGetOrder(bookId) {
        return this.call('storyTimeGetOrder', bookId);
    }
    storyTimeGetStateAt(bookId, entityId, storyTime) {
        return this.call('storyTimeGetStateAt', bookId, entityId, storyTime);
    }
    entitiesGetSuggested(bookId) {
        return this.call('entitiesGetSuggested', bookId);
    }
    entitiesGetReviewBundle(bookId) {
        return this.call('entitiesGetReviewBundle', bookId);
    }
    entitiesBulkResolveSuggested(bookId, input) {
        return this.call('entitiesBulkResolveSuggested', bookId, input);
    }
    entitiesConfirmSuggested(bookId, entityId) {
        return this.call('entitiesConfirmSuggested', bookId, entityId);
    }
    entitiesMergeSuggested(bookId, suggestedId, targetEntityId) {
        return this.call('entitiesMergeSuggested', bookId, suggestedId, targetEntityId);
    }
    entitiesIgnoreSuggested(bookId, entityId) {
        return this.call('entitiesIgnoreSuggested', bookId, entityId);
    }
    factsGetRegistry() {
        return this.call('factsGetRegistry');
    }
    factsSaveRegistry(config) {
        return this.call('factsSaveRegistry', config);
    }
    factsResetRegistry() {
        return this.call('factsResetRegistry');
    }
    factsGetStateAt(bookId, entityId, storyTime) {
        return this.call('factsGetStateAt', bookId, entityId, storyTime);
    }
    factsGetEntityDossier(bookId, entityId, upToStoryTime) {
        return this.call('factsGetEntityDossier', bookId, entityId, upToStoryTime);
    }
    factsUpsertFact(bookId, input) {
        return this.call('factsUpsertFact', bookId, input);
    }
    canonGetIssues(bookId) {
        return this.call('canonGetIssues', bookId);
    }
    canonGetPrecisionFeedback(bookId) {
        return this.call('canonGetPrecisionFeedback', bookId);
    }
    canonUpdateState(payload) {
        return this.call('canonUpdateState', payload);
    }
    canonResolveConflict(payload) {
        return this.call('canonResolveConflict', payload);
    }
    seriesList() {
        return this.call('seriesList');
    }
    seriesCreate(input) {
        return this.call('seriesCreate', input);
    }
    seriesUpdate(seriesId, patch) {
        return this.call('seriesUpdate', seriesId, patch);
    }
    seriesDelete(seriesId) {
        return this.call('seriesDelete', seriesId);
    }
    seriesAssignBook(bookId, seriesId, order) {
        return this.call('seriesAssignBook', bookId, seriesId, order);
    }
    seriesGetSharedCanon(seriesId) {
        return this.call('seriesGetSharedCanon', seriesId);
    }
    timelineQueryEvents(bookId, filter) {
        return this.call('timelineQueryEvents', bookId, filter);
    }
    timelineAddManualEvent(bookId, input) {
        return this.call('timelineAddManualEvent', bookId, input);
    }
    timelineUpdateEvent(bookId, eventId, patch) {
        return this.call('timelineUpdateEvent', bookId, eventId, patch);
    }
    timelineReorderEvents(bookId, draggedId, targetId, orderMode) {
        return this.call('timelineReorderEvents', bookId, draggedId, targetId, orderMode);
    }
    graphGetDerived(bookId, upToStoryTime) {
        return this.call('graphGetDerived', bookId, upToStoryTime);
    }
    jobsFlushChapterSummary(bookId, chapterNumber) {
        return this.call('jobsFlushChapterSummary', bookId, chapterNumber);
    }
    aiAskLore(query, scope) {
        return this.call('aiAskLore', query, scope);
    }
    writingGetSceneIssues(bookId, sceneId) {
        return this.call('writingGetSceneIssues', bookId, sceneId);
    }
    writingAddToDictionary(bookId, word) {
        return this.call('writingAddToDictionary', bookId, word);
    }
    writingIgnoreIssue(bookId, sceneId, issueId, word, rule) {
        return this.call('writingIgnoreIssue', bookId, sceneId, issueId, word, rule);
    }
    writingRecheckScene(bookId, sceneId) {
        return this.call('writingRecheckScene', bookId, sceneId);
    }
    writingGetBookDictionary(bookId) {
        return this.call('writingGetBookDictionary', bookId);
    }
    writingRemoveFromDictionary(bookId, word) {
        return this.call('writingRemoveFromDictionary', bookId, word);
    }
    writingGetLanguageToolStatus() {
        return this.call('writingGetLanguageToolStatus');
    }
    async diagnosticsGetReport(bookId) {
        const workerReport = await this.call('diagnosticsGetReport', bookId ?? null);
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
    async dispose() {
        if (this.disposed)
            return;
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
            }
            catch {
                // Proceed to terminate even if worker shutdown timed out
            }
        }
        this.rejectAllPending(new Error('Background worker disposed.'));
        await this.worker.terminate();
    }
}
exports.BackendClient = BackendClient;
