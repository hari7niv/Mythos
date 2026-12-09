"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const client_1 = require("./backend/client");
const secrets_1 = require("./backend/secrets");
const devServerUrl = !electron_1.app.isPackaged
    ? process.env.VITE_DEV_SERVER_URL?.trim()
    : undefined;
let mainWindow = null;
let backendClient = null;
let secretsStore = null;
let isQuitting = false;
const gotSingleInstanceLock = electron_1.app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    electron_1.app.quit();
}
else {
    electron_1.app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized())
                mainWindow.restore();
            mainWindow.focus();
        }
    });
}
function getSecretsStore() {
    if (!secretsStore) {
        const cipher = {
            isAvailable: () => electron_1.safeStorage.isEncryptionAvailable(),
            encrypt: (plainText) => electron_1.safeStorage.encryptString(plainText).toString('base64'),
            decrypt: (cipherText) => electron_1.safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
        };
        secretsStore = new secrets_1.SecretsStore(electron_1.app.getPath('userData'), cipher);
    }
    return secretsStore;
}
function getBackend() {
    if (!backendClient) {
        const client = new client_1.BackendClient(electron_1.app.getPath('userData'));
        const secrets = getSecretsStore().getAllDecrypted();
        client
            .setSecrets(secrets, electron_1.safeStorage.isEncryptionAvailable())
            .catch(() => { });
        client.onPullProgress((progress) => {
            mainWindow?.webContents.send('models:pullProgress', progress);
        });
        client.onJobStatusChanged((snapshot) => {
            mainWindow?.webContents.send('jobs:statusChanged', snapshot);
        });
        client.onSceneTimeSuggestion((suggestion) => {
            mainWindow?.webContents.send('storyTime:suggestion', suggestion);
        });
        client.onSuggestedEntitiesChanged((payload) => {
            mainWindow?.webContents.send('entities:suggestedChanged', payload);
        });
        client.onIssuesChanged((payload) => {
            mainWindow?.webContents.send('issues:changed', payload);
        });
        client.onProjectDelta((delta) => {
            mainWindow?.webContents.send('project:delta', delta);
        });
        client.onAskStoryStream((chunk) => {
            mainWindow?.webContents.send('askStory:stream', chunk);
        });
        client.onWritingIssuesChanged((payload) => {
            mainWindow?.webContents.send('writing:issuesChanged', payload);
        });
        client.onWorkerStatus((status) => {
            mainWindow?.webContents.send('worker:status', status);
        });
        backendClient = client;
    }
    return backendClient;
}
function createWindow() {
    const isMac = process.platform === 'darwin';
    mainWindow = new electron_1.BrowserWindow({
        width: 1480,
        height: 920,
        minWidth: 1120,
        minHeight: 700,
        backgroundColor: '#FCFCFB',
        frame: isMac ? true : false,
        titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
        trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
        webPreferences: {
            preload: path_1.default.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    if (devServerUrl) {
        mainWindow.loadURL(devServerUrl);
    }
    else {
        const prodCandidates = [
            path_1.default.resolve(__dirname, '../../dist/index.html'),
            path_1.default.join(electron_1.app.getAppPath(), 'dist/index.html'),
        ];
        const prodHtmlPath = prodCandidates.find((p) => fs_1.default.existsSync(p)) ?? prodCandidates[0];
        mainWindow.loadFile(prodHtmlPath);
    }
    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}
function registerIpcHandlers() {
    const backend = getBackend();
    const secrets = getSecretsStore();
    electron_1.ipcMain.handle('window:minimize', () => {
        mainWindow?.minimize();
    });
    electron_1.ipcMain.handle('window:maximize', () => {
        if (!mainWindow)
            return;
        if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
        }
        else {
            mainWindow.maximize();
        }
    });
    electron_1.ipcMain.handle('window:close', () => {
        mainWindow?.close();
    });
    electron_1.ipcMain.handle('window:isMaximized', () => {
        return mainWindow?.isMaximized() ?? false;
    });
    electron_1.ipcMain.handle('window:getPlatform', () => {
        return process.platform;
    });
    // SQLite Worker-Backed Book Library & Settings IPC
    electron_1.ipcMain.handle('library:listBooks', () => backend.listBooks());
    electron_1.ipcMain.handle('library:createBook', (_event, input) => backend.createBook(input));
    electron_1.ipcMain.handle('library:loadBook', (_event, bookId) => backend.openBook(bookId));
    electron_1.ipcMain.handle('library:saveBook', (_event, book) => backend.saveBook(book));
    electron_1.ipcMain.handle('library:deleteBook', (_event, bookId) => backend.deleteBook(bookId));
    electron_1.ipcMain.handle('library:duplicateBook', (_event, bookId) => backend.duplicateBook(bookId));
    electron_1.ipcMain.handle('library:seedSampleBook', () => backend.seedSampleBook());
    electron_1.ipcMain.handle('library:getSettings', () => backend.getSettings());
    electron_1.ipcMain.handle('library:saveSettings', (_event, settings) => backend.saveSettings(settings));
    electron_1.ipcMain.handle('library:exportBook', async (_event, bookId, format) => {
        const result = await backend.exportBook(bookId, format);
        if (!result.ok || !mainWindow)
            return result;
        const ext = format === 'markdown' ? 'md' : 'json';
        const saveDialogResult = await electron_1.dialog.showSaveDialog(mainWindow, {
            defaultPath: result.filename,
            filters: [
                {
                    name: format === 'markdown' ? 'Markdown' : 'JSON',
                    extensions: [ext],
                },
            ],
        });
        if (saveDialogResult.canceled || !saveDialogResult.filePath) {
            return { ...result, canceled: true };
        }
        await fs_1.default.promises.writeFile(saveDialogResult.filePath, result.content, 'utf-8');
        return {
            ...result,
            filePath: saveDialogResult.filePath,
        };
    });
    // Wired existing project:load & project:saveScene IPC to SQLite worker repository
    electron_1.ipcMain.handle('project:load', () => backend.loadProject());
    electron_1.ipcMain.handle('project:saveScene', (_event, scene) => backend.saveScene(scene));
    // Model Providers & Roles IPC (keys encrypted via safeStorage, never sent to renderer)
    electron_1.ipcMain.handle('models:getSettings', () => backend.modelsGetSettings());
    electron_1.ipcMain.handle('models:saveProvider', async (_event, input) => {
        const providerId = input.id?.trim() ||
            `prov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (input.clearApiKey) {
            secrets.deleteSecret(providerId);
        }
        else if (input.apiKey && input.apiKey.trim().length > 0) {
            secrets.setSecret(providerId, input.apiKey.trim());
        }
        await backend.setSecrets(secrets.getAllDecrypted(), electron_1.safeStorage.isEncryptionAvailable());
        return backend.modelsSaveProvider({
            id: providerId,
            name: input.name,
            type: input.type,
            baseUrl: input.baseUrl,
            enabled: input.enabled,
        });
    });
    electron_1.ipcMain.handle('models:deleteProvider', async (_event, providerId) => {
        secrets.deleteSecret(providerId);
        await backend.setSecrets(secrets.getAllDecrypted(), electron_1.safeStorage.isEncryptionAvailable());
        return backend.modelsDeleteProvider(providerId);
    });
    electron_1.ipcMain.handle('models:setLocalOnly', (_event, localOnly) => backend.modelsSetLocalOnly(localOnly));
    electron_1.ipcMain.handle('models:setTrustedLanHosts', (_event, hosts) => backend.modelsSetTrustedLanHosts(hosts));
    electron_1.ipcMain.handle('models:setOnboardingCompleted', (_event, completed) => backend.modelsSetOnboardingCompleted(completed));
    electron_1.ipcMain.handle('models:assignRole', (_event, role, assignment) => backend.modelsAssignRole(role, assignment));
    electron_1.ipcMain.handle('models:listModels', (_event, providerId) => backend.modelsListModels(providerId));
    electron_1.ipcMain.handle('models:testConnection', (_event, providerId) => backend.modelsTestConnection(providerId));
    electron_1.ipcMain.handle('models:testRole', (_event, role) => backend.modelsTestRole(role));
    electron_1.ipcMain.handle('models:detectLocalProviders', () => backend.modelsDetectLocalProviders());
    electron_1.ipcMain.handle('models:testSampleExtraction', (_event, providerId, model) => backend.modelsTestSampleExtraction(providerId, model));
    electron_1.ipcMain.handle('models:checkActiveHealth', () => backend.modelsCheckActiveHealth());
    electron_1.ipcMain.handle('models:pullOllamaModel', (_event, providerId, model) => backend.modelsPullOllamaModel(providerId, model));
    electron_1.ipcMain.handle('jobs:syncParagraphs', (_event, payload) => backend.jobsSyncParagraphs(payload));
    electron_1.ipcMain.handle('jobs:rescanChapter', (_event, bookId, chapterNumber) => backend.jobsRescanChapter(bookId, chapterNumber));
    electron_1.ipcMain.handle('jobs:rescanBook', (_event, bookId) => backend.jobsRescanBook(bookId));
    electron_1.ipcMain.handle('jobs:getStatus', (_event, bookId) => backend.jobsGetStatus(bookId));
    electron_1.ipcMain.handle('storyTime:placeScene', (_event, bookId, sceneId, mode, anchor) => backend.storyTimePlaceScene(bookId, sceneId, mode, anchor));
    electron_1.ipcMain.handle('storyTime:getOrder', (_event, bookId) => backend.storyTimeGetOrder(bookId));
    electron_1.ipcMain.handle('storyTime:getStateAt', (_event, bookId, entityId, storyTime) => backend.storyTimeGetStateAt(bookId, entityId, storyTime));
    electron_1.ipcMain.handle('entities:getSuggested', (_event, bookId) => backend.entitiesGetSuggested(bookId));
    electron_1.ipcMain.handle('entities:confirmSuggested', (_event, bookId, entityId) => backend.entitiesConfirmSuggested(bookId, entityId));
    electron_1.ipcMain.handle('entities:mergeSuggested', (_event, bookId, suggestedId, targetEntityId) => backend.entitiesMergeSuggested(bookId, suggestedId, targetEntityId));
    electron_1.ipcMain.handle('entities:ignoreSuggested', (_event, bookId, entityId) => backend.entitiesIgnoreSuggested(bookId, entityId));
    electron_1.ipcMain.handle('facts:getRegistry', () => backend.factsGetRegistry());
    electron_1.ipcMain.handle('facts:saveRegistry', (_event, config) => backend.factsSaveRegistry(config));
    electron_1.ipcMain.handle('facts:resetRegistry', () => backend.factsResetRegistry());
    electron_1.ipcMain.handle('facts:getStateAt', (_event, bookId, entityId, storyTime) => backend.factsGetStateAt(bookId, entityId, storyTime));
    electron_1.ipcMain.handle('facts:getEntityDossier', (_event, bookId, entityId, upToStoryTime) => backend.factsGetEntityDossier(bookId, entityId, upToStoryTime));
    electron_1.ipcMain.handle('facts:upsertFact', (_event, bookId, input) => backend.factsUpsertFact(bookId, input));
    electron_1.ipcMain.handle('canon:getIssues', (_event, bookId) => backend.canonGetIssues(bookId));
    electron_1.ipcMain.handle('canon:updateState', (_event, payload) => backend.canonUpdateState(payload));
    electron_1.ipcMain.handle('canon:resolveConflict', (_event, payload) => backend.canonResolveConflict(payload));
    electron_1.ipcMain.handle('timeline:queryEvents', (_event, bookId, filter) => backend.timelineQueryEvents(bookId, filter));
    electron_1.ipcMain.handle('timeline:addManualEvent', (_event, bookId, input) => backend.timelineAddManualEvent(bookId, input));
    electron_1.ipcMain.handle('timeline:updateEvent', (_event, bookId, eventId, patch) => backend.timelineUpdateEvent(bookId, eventId, patch));
    electron_1.ipcMain.handle('timeline:reorderEvents', (_event, bookId, draggedId, targetId, orderMode) => backend.timelineReorderEvents(bookId, draggedId, targetId, orderMode));
    electron_1.ipcMain.handle('graph:getDerived', (_event, bookId, upToStoryTime) => backend.graphGetDerived(bookId, upToStoryTime));
    electron_1.ipcMain.handle('jobs:flushChapterSummary', (_event, bookId, chapterNumber) => backend.jobsFlushChapterSummary(bookId, chapterNumber));
    electron_1.ipcMain.handle('ai:askLore', (_event, query, scope) => backend.aiAskLore(query, scope));
    electron_1.ipcMain.handle('writing:getSceneIssues', (_event, bookId, sceneId) => backend.writingGetSceneIssues(bookId, sceneId));
    electron_1.ipcMain.handle('writing:addToDictionary', (_event, bookId, word) => backend.writingAddToDictionary(bookId, word));
    electron_1.ipcMain.handle('writing:ignoreIssue', (_event, bookId, sceneId, issueId, word, rule) => backend.writingIgnoreIssue(bookId, sceneId, issueId, word, rule));
    electron_1.ipcMain.handle('writing:recheckScene', (_event, bookId, sceneId) => backend.writingRecheckScene(bookId, sceneId));
    electron_1.ipcMain.handle('writing:getBookDictionary', (_event, bookId) => backend.writingGetBookDictionary(bookId));
    electron_1.ipcMain.handle('writing:removeFromDictionary', (_event, bookId, word) => backend.writingRemoveFromDictionary(bookId, word));
    electron_1.ipcMain.handle('writing:getLanguageToolStatus', () => backend.writingGetLanguageToolStatus());
}
if (gotSingleInstanceLock) {
    electron_1.app.whenReady().then(() => {
        registerIpcHandlers();
        createWindow();
        electron_1.app.on('activate', () => {
            if (electron_1.BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    });
}
electron_1.app.on('before-quit', async (event) => {
    if (isQuitting)
        return;
    if (!backendClient)
        return;
    event.preventDefault();
    isQuitting = true;
    try {
        await backendClient.dispose();
    }
    catch {
        // Ignore cleanup error during shutdown
    }
    finally {
        backendClient = null;
        electron_1.app.quit();
    }
});
electron_1.app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        electron_1.app.quit();
    }
});
