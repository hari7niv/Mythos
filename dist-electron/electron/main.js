"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const client_1 = require("./backend/client");
const providers_1 = require("./backend/providers");
const secrets_1 = require("./backend/secrets");
const security_1 = require("./security");
const devServerUrl = !electron_1.app.isPackaged
    ? process.env.VITE_DEV_SERVER_URL?.trim()
    : undefined;
if (process.env.MYTHOS_USER_DATA_DIR?.trim()) {
    electron_1.app.setPath('userData', path_1.default.resolve(process.env.MYTHOS_USER_DATA_DIR.trim()));
}
let mainWindow = null;
let backendClient = null;
let secretsStore = null;
let isQuitting = false;
let guardsInstalled = false;
let networkGuardState = {
    localOnly: true,
    blockAllNetwork: false,
    allowedProviderOrigins: [],
};
function getProdHtmlPath() {
    const prodCandidates = [
        path_1.default.resolve(__dirname, '../../dist/index.html'),
        path_1.default.join(electron_1.app.getAppPath(), 'dist/index.html'),
    ];
    return prodCandidates.find((p) => fs_1.default.existsSync(p)) ?? prodCandidates[0];
}
function getAppRootDir() {
    const htmlPath = getProdHtmlPath();
    // prod html is <appRoot>/dist/index.html -> parent of dist is <appRoot>
    return path_1.default.dirname(path_1.default.dirname(htmlPath));
}
function syncNetworkGuardFromStore() {
    try {
        const cfg = new providers_1.ModelsConfigStore(electron_1.app.getPath('userData')).readConfig();
        networkGuardState = {
            localOnly: cfg.localOnly,
            blockAllNetwork: Boolean(cfg.blockAllNetwork),
            allowedProviderOrigins: (0, security_1.buildAllowedProviderOrigins)(cfg.providers.filter((p) => p.enabled).map((p) => p.baseUrl), cfg.trustedLanHosts),
        };
    }
    catch {
        networkGuardState = {
            localOnly: true,
            blockAllNetwork: false,
            allowedProviderOrigins: [],
        };
    }
}
function updateNetworkGuardFromPublicState(state) {
    networkGuardState = {
        localOnly: state.localOnly,
        blockAllNetwork: Boolean(state.blockAllNetwork),
        allowedProviderOrigins: (0, security_1.buildAllowedProviderOrigins)(state.providers.filter((p) => p.enabled).map((p) => p.baseUrl), state.trustedLanHosts),
    };
}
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
        client.onWarmupStatus((status) => {
            mainWindow?.webContents.send('models:warmupStatus', status);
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
        client.onImportProgress((ev) => {
            mainWindow?.webContents.send('library:importProgress', ev);
        });
        client.onRebuildProgress((ev) => {
            mainWindow?.webContents.send('jobs:rebuildProgress', ev);
        });
        client.onScanProgress((ev) => {
            mainWindow?.webContents.send('jobs:scanProgress', ev);
        });
        backendClient = client;
    }
    return backendClient;
}
function installSecurityGuards() {
    if (guardsInstalled)
        return;
    guardsInstalled = true;
    syncNetworkGuardFromStore();
    const ses = electron_1.session.defaultSession;
    const isDev = Boolean(devServerUrl);
    const appRootDir = getAppRootDir();
    // Deny all Chromium permission prompts & permission checks (camera, mic, geolocation, notifications, etc.)
    ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
        callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    // Enforce Local-only network guard on Chromium requests
    ses.webRequest.onBeforeRequest((details, callback) => {
        const decision = (0, security_1.shouldAllowSessionRequest)({
            url: details.url,
            resourceType: details.resourceType,
        }, {
            isDev,
            devServerUrl,
            appRootDir,
            localOnly: networkGuardState.localOnly,
            blockAllNetwork: networkGuardState.blockAllNetwork,
            allowedProviderOrigins: networkGuardState.allowedProviderOrigins,
        });
        callback({ cancel: !decision.allowed });
    });
    // Inject strict Content-Security-Policy on app document responses
    const cspHeaderValue = (0, security_1.buildCspPolicy)({
        isDev,
        devServerUrl,
        includeFrameAncestors: true,
    });
    ses.webRequest.onHeadersReceived((details, callback) => {
        const headers = { ...(details.responseHeaders || {}) };
        headers['Content-Security-Policy'] = [cspHeaderValue];
        headers['X-Content-Type-Options'] = ['nosniff'];
        callback({ responseHeaders: headers });
    });
}
function createWindow() {
    const isMac = process.platform === 'darwin';
    const isDev = Boolean(devServerUrl);
    const prodHtmlPath = getProdHtmlPath();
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
            webviewTag: false,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: false,
        },
    });
    // Block popups, new windows, external navigation, and webview attachment
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
        if (!(0, security_1.isAllowedNavigationTarget)(targetUrl, {
            isDev,
            devServerUrl,
            appHtmlPath: prodHtmlPath,
        })) {
            event.preventDefault();
        }
    });
    mainWindow.webContents.on('will-attach-webview', (event) => {
        event.preventDefault();
    });
    if (devServerUrl) {
        mainWindow.loadURL(devServerUrl);
    }
    else {
        mainWindow.loadFile(prodHtmlPath);
    }
    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}
function registerIpcHandlers() {
    const backend = getBackend();
    const secrets = getSecretsStore();
    const isDev = Boolean(devServerUrl);
    const secureHandle = (channel, handler) => {
        electron_1.ipcMain.handle(channel, async (event, ...rawArgs) => {
            const authorized = (0, security_1.isAuthorizedIpcSender)(event, mainWindow, {
                isDev,
                devServerUrl,
                appHtmlPath: getProdHtmlPath(),
            });
            const validated = (0, security_1.validateIpcInvocation)(channel, rawArgs, authorized);
            return handler(...validated);
        });
    };
    secureHandle('window:minimize', () => {
        mainWindow?.minimize();
    });
    secureHandle('window:maximize', () => {
        if (!mainWindow)
            return;
        if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
        }
        else {
            mainWindow.maximize();
        }
    });
    secureHandle('window:close', () => {
        mainWindow?.close();
    });
    secureHandle('window:isMaximized', () => {
        return mainWindow?.isMaximized() ?? false;
    });
    secureHandle('window:getPlatform', () => {
        return process.platform;
    });
    // SQLite Worker-Backed Book Library & Settings IPC
    secureHandle('library:listBooks', () => backend.listBooks());
    secureHandle('library:createBook', (input) => backend.createBook(input));
    secureHandle('library:loadBook', (bookId) => backend.openBook(bookId));
    secureHandle('library:saveBook', (book) => backend.saveBook(book));
    secureHandle('library:deleteBook', (bookId) => backend.deleteBook(bookId));
    secureHandle('library:duplicateBook', (bookId) => backend.duplicateBook(bookId));
    secureHandle('library:seedSampleBook', () => backend.seedSampleBook());
    secureHandle('library:getSettings', () => backend.getSettings());
    secureHandle('library:saveSettings', (settings) => backend.saveSettings(settings));
    secureHandle('library:exportBook', async (bookId, format) => {
        const result = await backend.exportBook(bookId, format);
        if (!result.ok || !mainWindow)
            return result;
        const ext = format === 'mythos'
            ? 'mythos'
            : format === 'docx'
                ? 'docx'
                : format === 'markdown'
                    ? 'md'
                    : 'json';
        const filterName = format === 'mythos'
            ? 'Mythos Book File'
            : format === 'docx'
                ? 'Word Document'
                : format === 'markdown'
                    ? 'Markdown'
                    : 'JSON';
        const saveDialogResult = await electron_1.dialog.showSaveDialog(mainWindow, {
            defaultPath: result.filename,
            filters: [{ name: filterName, extensions: [ext] }],
        });
        if (saveDialogResult.canceled || !saveDialogResult.filePath) {
            return { ...result, canceled: true };
        }
        if ((format === 'docx' || format === 'mythos') && result.contentBase64) {
            await fs_1.default.promises.writeFile(saveDialogResult.filePath, Buffer.from(result.contentBase64, 'base64'));
        }
        else {
            await fs_1.default.promises.writeFile(saveDialogResult.filePath, result.content, 'utf-8');
        }
        return {
            ...result,
            contentBase64: undefined,
            filePath: saveDialogResult.filePath,
        };
    });
    secureHandle('library:checkBookIntegrity', (bookId) => backend.libraryCheckBookIntegrity(bookId));
    secureHandle('library:listBackups', (bookId) => backend.libraryListBackups(bookId));
    secureHandle('library:createBackup', (bookId) => backend.libraryCreateBackup(bookId));
    secureHandle('library:restoreBackup', (bookId, filename) => backend.libraryRestoreBackup(bookId, filename));
    secureHandle('library:pickAndImportBookPackage', async () => {
        if (!mainWindow) {
            return { error: 'No active window available.' };
        }
        const openResult = await electron_1.dialog.showOpenDialog(mainWindow, {
            title: 'Import Mythos Book Package',
            properties: ['openFile'],
            filters: [
                {
                    name: 'Mythos Book or JSON Export (.mythos, .json)',
                    extensions: ['mythos', 'json'],
                },
            ],
        });
        if (openResult.canceled || openResult.filePaths.length === 0) {
            return { canceled: true };
        }
        try {
            const book = await backend.libraryImportBookPackage(openResult.filePaths[0]);
            return { book };
        }
        catch (err) {
            return {
                error: err instanceof Error ? err.message : String(err),
            };
        }
    });
    secureHandle('library:pickAndParseManuscript', async (opts) => {
        if (!mainWindow) {
            return { error: 'No active window available.' };
        }
        const openResult = await electron_1.dialog.showOpenDialog(mainWindow, {
            title: 'Import Manuscript',
            properties: ['openFile'],
            filters: [
                {
                    name: 'Manuscripts (.docx, .md, .txt)',
                    extensions: ['docx', 'md', 'markdown', 'txt'],
                },
            ],
        });
        if (openResult.canceled || openResult.filePaths.length === 0) {
            return { canceled: true };
        }
        try {
            const preview = await backend.libraryParseManuscriptFile(openResult.filePaths[0], opts?.jobId);
            return { preview };
        }
        catch (err) {
            return {
                error: err instanceof Error ? err.message : String(err),
            };
        }
    });
    secureHandle('library:parseManuscriptText', (input) => backend.libraryParseManuscriptText(input));
    secureHandle('library:commitImportedBook', (input, jobId) => backend.libraryCommitImportedBook(input, jobId));
    // Wired existing project:load & project:saveScene IPC to SQLite worker repository
    secureHandle('project:load', () => backend.loadProject());
    secureHandle('project:saveScene', (scene) => backend.saveScene(scene));
    // Model Providers & Roles IPC (keys encrypted via safeStorage, never sent to renderer)
    secureHandle('models:getSettings', async () => {
        const state = await backend.modelsGetSettings();
        updateNetworkGuardFromPublicState(state);
        return state;
    });
    secureHandle('models:saveProvider', async (rawInput) => {
        const input = rawInput;
        const providerId = input.id?.trim() ||
            `prov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (input.clearApiKey) {
            secrets.deleteSecret(providerId);
        }
        else if (input.apiKey && input.apiKey.trim().length > 0) {
            secrets.setSecret(providerId, input.apiKey.trim());
        }
        await backend.setSecrets(secrets.getAllDecrypted(), electron_1.safeStorage.isEncryptionAvailable());
        const state = await backend.modelsSaveProvider({
            id: providerId,
            name: input.name,
            type: input.type,
            baseUrl: input.baseUrl,
            enabled: input.enabled,
        });
        updateNetworkGuardFromPublicState(state);
        return state;
    });
    secureHandle('models:deleteProvider', async (providerId) => {
        const id = providerId;
        secrets.deleteSecret(id);
        await backend.setSecrets(secrets.getAllDecrypted(), electron_1.safeStorage.isEncryptionAvailable());
        const state = await backend.modelsDeleteProvider(id);
        updateNetworkGuardFromPublicState(state);
        return state;
    });
    secureHandle('models:setLocalOnly', async (localOnly) => {
        const state = await backend.modelsSetLocalOnly(localOnly);
        updateNetworkGuardFromPublicState(state);
        return state;
    });
    secureHandle('models:setBlockAllNetwork', async (blockAllNetwork) => {
        const state = await backend.modelsSetBlockAllNetwork(blockAllNetwork);
        updateNetworkGuardFromPublicState(state);
        return state;
    });
    secureHandle('models:getPrivacyReport', () => backend.modelsGetPrivacyReport());
    secureHandle('models:setTrustedLanHosts', async (hosts) => {
        const state = await backend.modelsSetTrustedLanHosts(hosts);
        updateNetworkGuardFromPublicState(state);
        return state;
    });
    secureHandle('models:setOnboardingCompleted', (completed) => backend.modelsSetOnboardingCompleted(completed));
    secureHandle('models:assignRole', (role, assignment) => backend.modelsAssignRole(role, assignment));
    secureHandle('models:listModels', (providerId) => backend.modelsListModels(providerId));
    secureHandle('models:testConnection', (providerId) => backend.modelsTestConnection(providerId));
    secureHandle('models:testRole', (role) => backend.modelsTestRole(role));
    secureHandle('models:detectLocalProviders', () => backend.modelsDetectLocalProviders());
    secureHandle('models:testSampleExtraction', (providerId, model) => backend.modelsTestSampleExtraction(providerId, model));
    secureHandle('models:checkActiveHealth', () => backend.modelsCheckActiveHealth());
    secureHandle('models:pullOllamaModel', (providerId, model) => backend.modelsPullOllamaModel(providerId, model));
    secureHandle('models:warmupExtraction', (opts) => backend.modelsWarmupExtraction(opts || undefined));
    secureHandle('models:bypassWarmup', () => backend.modelsBypassWarmup());
    secureHandle('models:getWarmupStatus', () => backend.modelsGetWarmupStatus());
    secureHandle('jobs:syncParagraphs', (payload) => backend.jobsSyncParagraphs(payload));
    secureHandle('jobs:rescanChapter', (bookId, chapterNumber) => backend.jobsRescanChapter(bookId, chapterNumber));
    secureHandle('jobs:rescanBook', (bookId) => backend.jobsRescanBook(bookId));
    secureHandle('jobs:retryJob', (bookId, jobId) => backend.jobsRetryJob(bookId, jobId));
    secureHandle('jobs:retryAllFailed', (bookId) => backend.jobsRetryAllFailed(bookId));
    secureHandle('jobs:pauseQueue', (bookId) => backend.jobsPauseQueue(bookId));
    secureHandle('jobs:resumeQueue', (bookId) => backend.jobsResumeQueue(bookId));
    secureHandle('jobs:clearCompleted', (bookId) => backend.jobsClearCompleted(bookId));
    secureHandle('jobs:reduceContextAndResume', (bookId) => backend.jobsReduceContextAndResume(bookId));
    secureHandle('jobs:rebuildAnalysis', (bookId) => backend.jobsRebuildAnalysis(bookId));
    secureHandle('jobs:cancelRebuildAnalysis', (bookId) => backend.jobsCancelRebuildAnalysis(bookId));
    secureHandle('jobs:resumeRebuildAnalysis', (bookId) => backend.jobsResumeRebuildAnalysis(bookId));
    secureHandle('jobs:getRebuildProgress', (bookId) => backend.jobsGetRebuildProgress(bookId));
    secureHandle('jobs:getBookScanEstimate', (bookId) => backend.jobsGetBookScanEstimate(bookId));
    secureHandle('jobs:startBookScan', (bookId, mode, opts) => backend.jobsStartBookScan(bookId, mode, opts));
    secureHandle('jobs:pauseBookScan', (bookId) => backend.jobsPauseBookScan(bookId));
    secureHandle('jobs:resumeBookScan', (bookId) => backend.jobsResumeBookScan(bookId));
    secureHandle('jobs:cancelBookScan', (bookId) => backend.jobsCancelBookScan(bookId));
    secureHandle('jobs:getBookScanProgress', (bookId) => backend.jobsGetBookScanProgress(bookId));
    secureHandle('jobs:finishEntityReview', (bookId) => backend.jobsFinishEntityReview(bookId));
    secureHandle('jobs:getStatus', (bookId) => backend.jobsGetStatus(bookId));
    secureHandle('storyTime:placeScene', (bookId, sceneId, mode, anchor) => backend.storyTimePlaceScene(bookId, sceneId, mode, anchor));
    secureHandle('storyTime:getOrder', (bookId) => backend.storyTimeGetOrder(bookId));
    secureHandle('storyTime:getStateAt', (bookId, entityId, storyTime) => backend.storyTimeGetStateAt(bookId, entityId, storyTime));
    secureHandle('entities:getSuggested', (bookId) => backend.entitiesGetSuggested(bookId));
    secureHandle('entities:getReviewBundle', (bookId) => backend.entitiesGetReviewBundle(bookId));
    secureHandle('entities:bulkResolveSuggested', (bookId, input) => backend.entitiesBulkResolveSuggested(bookId, input));
    secureHandle('entities:confirmSuggested', (bookId, entityId) => backend.entitiesConfirmSuggested(bookId, entityId));
    secureHandle('entities:mergeSuggested', (bookId, suggestedId, targetEntityId) => backend.entitiesMergeSuggested(bookId, suggestedId, targetEntityId));
    secureHandle('entities:ignoreSuggested', (bookId, entityId) => backend.entitiesIgnoreSuggested(bookId, entityId));
    secureHandle('facts:getRegistry', () => backend.factsGetRegistry());
    secureHandle('facts:saveRegistry', (config) => backend.factsSaveRegistry(config));
    secureHandle('facts:resetRegistry', () => backend.factsResetRegistry());
    secureHandle('facts:getStateAt', (bookId, entityId, storyTime) => backend.factsGetStateAt(bookId, entityId, storyTime));
    secureHandle('facts:getEntityDossier', (bookId, entityId, upToStoryTime) => backend.factsGetEntityDossier(bookId, entityId, upToStoryTime));
    secureHandle('facts:upsertFact', (bookId, input) => backend.factsUpsertFact(bookId, input));
    secureHandle('canon:getIssues', (bookId) => backend.canonGetIssues(bookId));
    secureHandle('canon:getPrecisionFeedback', (bookId) => backend.canonGetPrecisionFeedback(bookId));
    secureHandle('canon:updateState', (payload) => backend.canonUpdateState(payload));
    secureHandle('canon:resolveConflict', (payload) => backend.canonResolveConflict(payload));
    secureHandle('series:list', () => backend.seriesList());
    secureHandle('series:create', (input) => backend.seriesCreate(input));
    secureHandle('series:update', (seriesId, patch) => backend.seriesUpdate(seriesId, patch));
    secureHandle('series:delete', (seriesId) => backend.seriesDelete(seriesId));
    secureHandle('series:assignBook', (bookId, seriesId, order) => backend.seriesAssignBook(bookId, seriesId ?? null, order));
    secureHandle('series:getSharedCanon', (seriesId) => backend.seriesGetSharedCanon(seriesId));
    secureHandle('timeline:queryEvents', (bookId, filter) => backend.timelineQueryEvents(bookId, filter));
    secureHandle('timeline:addManualEvent', (bookId, input) => backend.timelineAddManualEvent(bookId, input));
    secureHandle('timeline:updateEvent', (bookId, eventId, patch) => backend.timelineUpdateEvent(bookId, eventId, patch));
    secureHandle('timeline:reorderEvents', (bookId, draggedId, targetId, orderMode) => backend.timelineReorderEvents(bookId, draggedId, targetId, orderMode));
    secureHandle('graph:getDerived', (bookId, upToStoryTime) => backend.graphGetDerived(bookId, upToStoryTime));
    secureHandle('jobs:flushChapterSummary', (bookId, chapterNumber) => backend.jobsFlushChapterSummary(bookId, chapterNumber));
    secureHandle('ai:askLore', (query, scope) => backend.aiAskLore(query, scope));
    secureHandle('writing:getSceneIssues', (bookId, sceneId) => backend.writingGetSceneIssues(bookId, sceneId));
    secureHandle('writing:addToDictionary', (bookId, word) => backend.writingAddToDictionary(bookId, word));
    secureHandle('writing:ignoreIssue', (bookId, sceneId, issueId, word, rule) => backend.writingIgnoreIssue(bookId, sceneId, issueId, word, rule));
    secureHandle('writing:recheckScene', (bookId, sceneId) => backend.writingRecheckScene(bookId, sceneId));
    secureHandle('writing:getBookDictionary', (bookId) => backend.writingGetBookDictionary(bookId));
    secureHandle('writing:removeFromDictionary', (bookId, word) => backend.writingRemoveFromDictionary(bookId, word));
    secureHandle('writing:getLanguageToolStatus', () => backend.writingGetLanguageToolStatus());
    secureHandle('diagnostics:getReport', async (bookId) => {
        const report = await backend.diagnosticsGetReport(bookId ?? null);
        return {
            ...report,
            appVersion: electron_1.app.getVersion() || report.appVersion,
            electronVersion: process.versions.electron,
        };
    });
}
if (gotSingleInstanceLock) {
    electron_1.app.whenReady().then(() => {
        installSecurityGuards();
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
