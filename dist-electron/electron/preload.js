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
    },
    jobs: {
        syncParagraphs: (payload) => electron_1.ipcRenderer.invoke('jobs:syncParagraphs', payload),
        rescanChapter: (bookId, chapterNumber) => electron_1.ipcRenderer.invoke('jobs:rescanChapter', bookId, chapterNumber),
        rescanBook: (bookId) => electron_1.ipcRenderer.invoke('jobs:rescanBook', bookId),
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
