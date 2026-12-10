"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const electronAPI = {
    window: {
        minimize: () => electron_1.ipcRenderer.invoke('window:minimize'),
        maximize: () => electron_1.ipcRenderer.invoke('window:maximize'),
        close: () => electron_1.ipcRenderer.invoke('window:close'),
        isMaximized: () => electron_1.ipcRenderer.invoke('window:isMaximized'),
        getPlatform: () => electron_1.ipcRenderer.invoke('window:getPlatform'),
    },
    library: {
        listBooks: () => electron_1.ipcRenderer.invoke('library:listBooks'),
        createBook: (input) => electron_1.ipcRenderer.invoke('library:createBook', input),
        loadBook: (bookId) => electron_1.ipcRenderer.invoke('library:loadBook', bookId),
        saveBook: (book) => electron_1.ipcRenderer.invoke('library:saveBook', book),
        deleteBook: (bookId) => electron_1.ipcRenderer.invoke('library:deleteBook', bookId),
        duplicateBook: (bookId) => electron_1.ipcRenderer.invoke('library:duplicateBook', bookId),
        exportBook: (bookId, format) => electron_1.ipcRenderer.invoke('library:exportBook', bookId, format),
        pickAndParseManuscript: (opts) => electron_1.ipcRenderer.invoke('library:pickAndParseManuscript', opts),
        parseManuscriptText: (input) => electron_1.ipcRenderer.invoke('library:parseManuscriptText', input),
        commitImportedBook: (input, jobId) => electron_1.ipcRenderer.invoke('library:commitImportedBook', input, jobId),
        onImportProgress: (cb) => {
            const listener = (_event, ev) => cb(ev);
            electron_1.ipcRenderer.on('library:importProgress', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('library:importProgress', listener);
            };
        },
        checkBookIntegrity: (bookId) => electron_1.ipcRenderer.invoke('library:checkBookIntegrity', bookId),
        listBackups: (bookId) => electron_1.ipcRenderer.invoke('library:listBackups', bookId),
        createBackup: (bookId) => electron_1.ipcRenderer.invoke('library:createBackup', bookId),
        restoreBackup: (bookId, filename) => electron_1.ipcRenderer.invoke('library:restoreBackup', bookId, filename),
        pickAndImportBookPackage: () => electron_1.ipcRenderer.invoke('library:pickAndImportBookPackage'),
        seedSampleBook: () => electron_1.ipcRenderer.invoke('library:seedSampleBook'),
        getSettings: () => electron_1.ipcRenderer.invoke('library:getSettings'),
        saveSettings: (settings) => electron_1.ipcRenderer.invoke('library:saveSettings', settings),
    },
    project: {
        load: () => electron_1.ipcRenderer.invoke('project:load'),
        saveScene: (scene) => electron_1.ipcRenderer.invoke('project:saveScene', scene),
    },
    models: {
        getSettings: () => electron_1.ipcRenderer.invoke('models:getSettings'),
        saveProvider: (input) => electron_1.ipcRenderer.invoke('models:saveProvider', input),
        deleteProvider: (providerId) => electron_1.ipcRenderer.invoke('models:deleteProvider', providerId),
        setLocalOnly: (localOnly) => electron_1.ipcRenderer.invoke('models:setLocalOnly', localOnly),
        setBlockAllNetwork: (blockAllNetwork) => electron_1.ipcRenderer.invoke('models:setBlockAllNetwork', blockAllNetwork),
        getPrivacyReport: () => electron_1.ipcRenderer.invoke('models:getPrivacyReport'),
        setTrustedLanHosts: (hosts) => electron_1.ipcRenderer.invoke('models:setTrustedLanHosts', hosts),
        setOnboardingCompleted: (completed) => electron_1.ipcRenderer.invoke('models:setOnboardingCompleted', completed),
        assignRole: (role, assignment) => electron_1.ipcRenderer.invoke('models:assignRole', role, assignment),
        listModels: (providerId) => electron_1.ipcRenderer.invoke('models:listModels', providerId),
        testConnection: (providerId) => electron_1.ipcRenderer.invoke('models:testConnection', providerId),
        testRole: (role) => electron_1.ipcRenderer.invoke('models:testRole', role),
        detectLocalProviders: () => electron_1.ipcRenderer.invoke('models:detectLocalProviders'),
        testSampleExtraction: (providerId, model) => electron_1.ipcRenderer.invoke('models:testSampleExtraction', providerId, model),
        checkActiveHealth: () => electron_1.ipcRenderer.invoke('models:checkActiveHealth'),
        pullOllamaModel: (providerId, model) => electron_1.ipcRenderer.invoke('models:pullOllamaModel', providerId, model),
        onPullProgress: (cb) => {
            const listener = (_event, progress) => cb(progress);
            electron_1.ipcRenderer.on('models:pullProgress', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('models:pullProgress', listener);
            };
        },
        warmupExtraction: (opts) => electron_1.ipcRenderer.invoke('models:warmupExtraction', opts),
        bypassWarmup: () => electron_1.ipcRenderer.invoke('models:bypassWarmup'),
        getWarmupStatus: () => electron_1.ipcRenderer.invoke('models:getWarmupStatus'),
        onWarmupStatus: (cb) => {
            const listener = (_event, status) => cb(status);
            electron_1.ipcRenderer.on('models:warmupStatus', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('models:warmupStatus', listener);
            };
        },
    },
    jobs: {
        syncParagraphs: (payload) => electron_1.ipcRenderer.invoke('jobs:syncParagraphs', payload),
        rescanChapter: (bookId, chapterNumber) => electron_1.ipcRenderer.invoke('jobs:rescanChapter', bookId, chapterNumber),
        rescanBook: (bookId) => electron_1.ipcRenderer.invoke('jobs:rescanBook', bookId),
        retryJob: (bookId, jobId) => electron_1.ipcRenderer.invoke('jobs:retryJob', bookId, jobId),
        retryAllFailed: (bookId) => electron_1.ipcRenderer.invoke('jobs:retryAllFailed', bookId),
        pauseQueue: (bookId) => electron_1.ipcRenderer.invoke('jobs:pauseQueue', bookId),
        resumeQueue: (bookId) => electron_1.ipcRenderer.invoke('jobs:resumeQueue', bookId),
        clearCompleted: (bookId) => electron_1.ipcRenderer.invoke('jobs:clearCompleted', bookId),
        reduceContextAndResume: (bookId) => electron_1.ipcRenderer.invoke('jobs:reduceContextAndResume', bookId),
        getBookScanEstimate: (bookId) => electron_1.ipcRenderer.invoke('jobs:getBookScanEstimate', bookId),
        startBookScan: (bookId, mode, opts) => electron_1.ipcRenderer.invoke('jobs:startBookScan', bookId, mode, opts),
        pauseBookScan: (bookId) => electron_1.ipcRenderer.invoke('jobs:pauseBookScan', bookId),
        resumeBookScan: (bookId) => electron_1.ipcRenderer.invoke('jobs:resumeBookScan', bookId),
        cancelBookScan: (bookId) => electron_1.ipcRenderer.invoke('jobs:cancelBookScan', bookId),
        getBookScanProgress: (bookId) => electron_1.ipcRenderer.invoke('jobs:getBookScanProgress', bookId),
        finishEntityReview: (bookId) => electron_1.ipcRenderer.invoke('jobs:finishEntityReview', bookId),
        onScanProgress: (cb) => {
            const listener = (_event, ev) => cb(ev);
            electron_1.ipcRenderer.on('jobs:scanProgress', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('jobs:scanProgress', listener);
            };
        },
        rebuildAnalysis: (bookId) => electron_1.ipcRenderer.invoke('jobs:rebuildAnalysis', bookId),
        cancelRebuildAnalysis: (bookId) => electron_1.ipcRenderer.invoke('jobs:cancelRebuildAnalysis', bookId),
        resumeRebuildAnalysis: (bookId) => electron_1.ipcRenderer.invoke('jobs:resumeRebuildAnalysis', bookId),
        getRebuildProgress: (bookId) => electron_1.ipcRenderer.invoke('jobs:getRebuildProgress', bookId),
        onRebuildProgress: (cb) => {
            const listener = (_event, ev) => cb(ev);
            electron_1.ipcRenderer.on('jobs:rebuildProgress', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('jobs:rebuildProgress', listener);
            };
        },
        flushChapterSummary: (bookId, chapterNumber) => electron_1.ipcRenderer.invoke('jobs:flushChapterSummary', bookId, chapterNumber),
        getStatus: (bookId) => electron_1.ipcRenderer.invoke('jobs:getStatus', bookId),
        onStatusChanged: (cb) => {
            const listener = (_event, snapshot) => cb(snapshot);
            electron_1.ipcRenderer.on('jobs:statusChanged', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('jobs:statusChanged', listener);
            };
        },
    },
    storyTime: {
        placeScene: (bookId, sceneId, mode, anchor) => electron_1.ipcRenderer.invoke('storyTime:placeScene', bookId, sceneId, mode, anchor),
        getStoryTimeOrder: (bookId) => electron_1.ipcRenderer.invoke('storyTime:getOrder', bookId),
        getStateAt: (bookId, entityId, storyTime) => electron_1.ipcRenderer.invoke('storyTime:getStateAt', bookId, entityId, storyTime),
        onTimeSuggestion: (cb) => {
            const listener = (_event, suggestion) => cb(suggestion);
            electron_1.ipcRenderer.on('storyTime:suggestion', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('storyTime:suggestion', listener);
            };
        },
    },
    entities: {
        getSuggested: (bookId) => electron_1.ipcRenderer.invoke('entities:getSuggested', bookId),
        getReviewBundle: (bookId) => electron_1.ipcRenderer.invoke('entities:getReviewBundle', bookId),
        bulkResolveSuggested: (bookId, input) => electron_1.ipcRenderer.invoke('entities:bulkResolveSuggested', bookId, input),
        confirmSuggested: (bookId, entityId) => electron_1.ipcRenderer.invoke('entities:confirmSuggested', bookId, entityId),
        mergeSuggested: (bookId, suggestedId, targetEntityId) => electron_1.ipcRenderer.invoke('entities:mergeSuggested', bookId, suggestedId, targetEntityId),
        ignoreSuggested: (bookId, entityId) => electron_1.ipcRenderer.invoke('entities:ignoreSuggested', bookId, entityId),
        onSuggestedChanged: (cb) => {
            const listener = (_event, payload) => cb(payload);
            electron_1.ipcRenderer.on('entities:suggestedChanged', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('entities:suggestedChanged', listener);
            };
        },
    },
    facts: {
        getRegistry: () => electron_1.ipcRenderer.invoke('facts:getRegistry'),
        saveRegistry: (config) => electron_1.ipcRenderer.invoke('facts:saveRegistry', config),
        resetRegistry: () => electron_1.ipcRenderer.invoke('facts:resetRegistry'),
        getStateAt: (bookId, entityId, storyTime) => electron_1.ipcRenderer.invoke('facts:getStateAt', bookId, entityId, storyTime),
        getEntityDossier: (bookId, entityId, upToStoryTime) => electron_1.ipcRenderer.invoke('facts:getEntityDossier', bookId, entityId, upToStoryTime),
        upsertFact: (bookId, input) => electron_1.ipcRenderer.invoke('facts:upsertFact', bookId, input),
    },
    canon: {
        getIssues: (bookId) => electron_1.ipcRenderer.invoke('canon:getIssues', bookId),
        getPrecisionFeedback: (bookId) => electron_1.ipcRenderer.invoke('canon:getPrecisionFeedback', bookId),
        updateState: (payload) => electron_1.ipcRenderer.invoke('canon:updateState', payload),
        resolveConflict: (payload) => electron_1.ipcRenderer.invoke('canon:resolveConflict', payload),
        onIssuesChanged: (cb) => {
            const listener = (_event, payload) => cb(payload);
            electron_1.ipcRenderer.on('issues:changed', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('issues:changed', listener);
            };
        },
    },
    series: {
        list: () => electron_1.ipcRenderer.invoke('series:list'),
        create: (input) => electron_1.ipcRenderer.invoke('series:create', input),
        update: (seriesId, patch) => electron_1.ipcRenderer.invoke('series:update', seriesId, patch),
        delete: (seriesId) => electron_1.ipcRenderer.invoke('series:delete', seriesId),
        assignBook: (bookId, seriesId, order) => electron_1.ipcRenderer.invoke('series:assignBook', bookId, seriesId, order),
        getSharedCanon: (seriesId) => electron_1.ipcRenderer.invoke('series:getSharedCanon', seriesId),
    },
    timeline: {
        queryEvents: (bookId, filter) => electron_1.ipcRenderer.invoke('timeline:queryEvents', bookId, filter),
        addManualEvent: (bookId, input) => electron_1.ipcRenderer.invoke('timeline:addManualEvent', bookId, input),
        updateEvent: (bookId, eventId, patch) => electron_1.ipcRenderer.invoke('timeline:updateEvent', bookId, eventId, patch),
        reorderEvents: (bookId, draggedId, targetId, orderMode) => electron_1.ipcRenderer.invoke('timeline:reorderEvents', bookId, draggedId, targetId, orderMode),
    },
    graph: {
        getDerived: (bookId, upToStoryTime) => electron_1.ipcRenderer.invoke('graph:getDerived', bookId, upToStoryTime),
    },
    delta: {
        onProjectDelta: (cb) => {
            const listener = (_event, delta) => cb(delta);
            electron_1.ipcRenderer.on('project:delta', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('project:delta', listener);
            };
        },
    },
    writing: {
        getSceneIssues: (bookId, sceneId) => electron_1.ipcRenderer.invoke('writing:getSceneIssues', bookId, sceneId),
        addToDictionary: (bookId, word) => electron_1.ipcRenderer.invoke('writing:addToDictionary', bookId, word),
        ignoreIssue: (bookId, sceneId, issueId, word, rule) => electron_1.ipcRenderer.invoke('writing:ignoreIssue', bookId, sceneId, issueId, word, rule),
        recheckScene: (bookId, sceneId) => electron_1.ipcRenderer.invoke('writing:recheckScene', bookId, sceneId),
        getBookDictionary: (bookId) => electron_1.ipcRenderer.invoke('writing:getBookDictionary', bookId),
        removeFromDictionary: (bookId, word) => electron_1.ipcRenderer.invoke('writing:removeFromDictionary', bookId, word),
        getLanguageToolStatus: () => electron_1.ipcRenderer.invoke('writing:getLanguageToolStatus'),
        onIssuesChanged: (cb) => {
            const listener = (_event, payload) => cb(payload);
            electron_1.ipcRenderer.on('writing:issuesChanged', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('writing:issuesChanged', listener);
            };
        },
    },
    worker: {
        onStatus: (cb) => {
            const listener = (_event, status) => cb(status);
            electron_1.ipcRenderer.on('worker:status', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('worker:status', listener);
            };
        },
    },
    diagnostics: {
        getReport: (bookId) => electron_1.ipcRenderer.invoke('diagnostics:getReport', bookId ?? null),
    },
    ai: {
        askLore: (query, scope) => ipcMainFallback(query, scope),
        onAskStoryStream: (cb) => {
            const listener = (_event, chunk) => cb(chunk);
            electron_1.ipcRenderer.on('askStory:stream', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('askStory:stream', listener);
            };
        },
    },
};
function ipcMainFallback(query, scope) {
    return electron_1.ipcRenderer.invoke('ai:askLore', query, scope);
}
electron_1.contextBridge.exposeInMainWorld('electronAPI', electronAPI);
