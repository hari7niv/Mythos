"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BackendClient = void 0;
const path_1 = __importDefault(require("path"));
const worker_threads_1 = require("worker_threads");
class BackendClient {
    worker;
    nextId = 1;
    pending = new Map();
    pullListeners = new Set();
    jobStatusListeners = new Set();
    timeSuggestionListeners = new Set();
    suggestedEntityListeners = new Set();
    issuesChangedListeners = new Set();
    projectDeltaListeners = new Set();
    askStoryStreamListeners = new Set();
    writingIssuesListeners = new Set();
    constructor(userDataPath, workerScriptPath) {
        const scriptPath = workerScriptPath || path_1.default.join(__dirname, 'worker.js');
        this.worker = new worker_threads_1.Worker(scriptPath, {
            workerData: { userDataPath },
        });
        this.worker.on('message', (msg) => {
            if (msg.type === 'event') {
                if (msg.channel === 'models:pullProgress') {
                    this.pullListeners.forEach((cb) => cb(msg.payload));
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
                return;
            }
            const entry = this.pending.get(msg.id);
            if (!entry)
                return;
            this.pending.delete(msg.id);
            if (msg.ok) {
                entry.resolve(msg.result);
            }
            else {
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
    call(method, ...args) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            const req = { id, method, args };
            this.worker.postMessage(req);
        });
    }
    onPullProgress(cb) {
        this.pullListeners.add(cb);
        return () => {
            this.pullListeners.delete(cb);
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
    setSecrets(secrets) {
        return this.call('setSecrets', secrets);
    }
    listBooks() {
        return this.call('listBooks');
    }
    createBook(input) {
        return this.call('createBook', input);
    }
    openBook(bookId) {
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
        return this.call('deleteBook', bookId);
    }
    duplicateBook(bookId) {
        return this.call('duplicateBook', bookId);
    }
    exportBook(bookId, format) {
        return this.call('exportBook', bookId, format);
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
    modelsAssignRole(role, assignment) {
        return this.call('modelsAssignRole', role, assignment);
    }
    modelsListModels(providerId) {
        return this.call('modelsListModels', providerId);
    }
    modelsTestConnection(providerId) {
        return this.call('modelsTestConnection', providerId);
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
    canonUpdateState(payload) {
        return this.call('canonUpdateState', payload);
    }
    canonResolveConflict(payload) {
        return this.call('canonResolveConflict', payload);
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
    async dispose() {
        await this.worker.terminate();
    }
}
exports.BackendClient = BackendClient;
