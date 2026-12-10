import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  session,
} from 'electron';
import fs from 'fs';
import path from 'path';
import type {
  ModelRole,
  ModelsSettingsState,
  ProviderConfigInput,
} from '../src/types/studio';
import { BackendClient } from './backend/client';
import { ModelsConfigStore } from './backend/providers';
import { SecretsStore, type SecretCipher } from './backend/secrets';
import {
  buildAllowedProviderOrigins,
  buildCspPolicy,
  isAllowedNavigationTarget,
  isAuthorizedIpcSender,
  shouldAllowSessionRequest,
  validateIpcInvocation,
  type KnownIpcChannel,
} from './security';

const devServerUrl = !app.isPackaged
  ? process.env.VITE_DEV_SERVER_URL?.trim()
  : undefined;
if (process.env.MYTHOS_USER_DATA_DIR?.trim()) {
  app.setPath('userData', path.resolve(process.env.MYTHOS_USER_DATA_DIR.trim()));
}
let mainWindow: BrowserWindow | null = null;
let backendClient: BackendClient | null = null;
let secretsStore: SecretsStore | null = null;
let isQuitting = false;
let guardsInstalled = false;

let networkGuardState = {
  localOnly: true,
  blockAllNetwork: false,
  allowedProviderOrigins: [] as string[],
};

function getProdHtmlPath(): string {
  const prodCandidates = [
    path.resolve(__dirname, '../../dist/index.html'),
    path.join(app.getAppPath(), 'dist/index.html'),
  ];
  return prodCandidates.find((p) => fs.existsSync(p)) ?? prodCandidates[0];
}

function getAppRootDir(): string {
  const htmlPath = getProdHtmlPath();
  // prod html is <appRoot>/dist/index.html -> parent of dist is <appRoot>
  return path.dirname(path.dirname(htmlPath));
}

function syncNetworkGuardFromStore(): void {
  try {
    const cfg = new ModelsConfigStore(app.getPath('userData')).readConfig();
    networkGuardState = {
      localOnly: cfg.localOnly,
      blockAllNetwork: Boolean(cfg.blockAllNetwork),
      allowedProviderOrigins: buildAllowedProviderOrigins(
        cfg.providers.filter((p) => p.enabled).map((p) => p.baseUrl),
        cfg.trustedLanHosts
      ),
    };
  } catch {
    networkGuardState = {
      localOnly: true,
      blockAllNetwork: false,
      allowedProviderOrigins: [],
    };
  }
}

function updateNetworkGuardFromPublicState(state: ModelsSettingsState): void {
  networkGuardState = {
    localOnly: state.localOnly,
    blockAllNetwork: Boolean(state.blockAllNetwork),
    allowedProviderOrigins: buildAllowedProviderOrigins(
      state.providers.filter((p) => p.enabled).map((p) => p.baseUrl),
      state.trustedLanHosts
    ),
  };
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function getSecretsStore(): SecretsStore {
  if (!secretsStore) {
    const cipher: SecretCipher = {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText: string) =>
        safeStorage.encryptString(plainText).toString('base64'),
      decrypt: (cipherText: string) =>
        safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
    };
    secretsStore = new SecretsStore(app.getPath('userData'), cipher);
  }
  return secretsStore;
}

function getBackend(): BackendClient {
  if (!backendClient) {
    const client = new BackendClient(app.getPath('userData'));
    const secrets = getSecretsStore().getAllDecrypted();
    client
      .setSecrets(secrets, safeStorage.isEncryptionAvailable())
      .catch(() => {});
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

function installSecurityGuards(): void {
  if (guardsInstalled) return;
  guardsInstalled = true;

  syncNetworkGuardFromStore();
  const ses = session.defaultSession;
  const isDev = Boolean(devServerUrl);
  const appRootDir = getAppRootDir();

  // Deny all Chromium permission prompts & permission checks (camera, mic, geolocation, notifications, etc.)
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);

  // Enforce Local-only network guard on Chromium requests
  ses.webRequest.onBeforeRequest((details, callback) => {
    const decision = shouldAllowSessionRequest(
      {
        url: details.url,
        resourceType: details.resourceType,
      },
      {
        isDev,
        devServerUrl,
        appRootDir,
        localOnly: networkGuardState.localOnly,
        blockAllNetwork: networkGuardState.blockAllNetwork,
        allowedProviderOrigins: networkGuardState.allowedProviderOrigins,
      }
    );
    callback({ cancel: !decision.allowed });
  });

  // Inject strict Content-Security-Policy on app document responses
  const cspHeaderValue = buildCspPolicy({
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

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  const isDev = Boolean(devServerUrl);
  const prodHtmlPath = getProdHtmlPath();

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#FCFCFB',
    frame: isMac ? true : false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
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
    if (
      !isAllowedNavigationTarget(targetUrl, {
        isDev,
        devServerUrl,
        appHtmlPath: prodHtmlPath,
      })
    ) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(prodHtmlPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  const backend = getBackend();
  const secrets = getSecretsStore();
  const isDev = Boolean(devServerUrl);

  const secureHandle = <T extends unknown[]>(
    channel: KnownIpcChannel,
    handler: (...args: T) => unknown
  ): void => {
    ipcMain.handle(channel, async (event, ...rawArgs) => {
      const authorized = isAuthorizedIpcSender(event, mainWindow, {
        isDev,
        devServerUrl,
        appHtmlPath: getProdHtmlPath(),
      });
      const validated = validateIpcInvocation(channel, rawArgs, authorized);
      return handler(...(validated as T));
    });
  };

  secureHandle('window:minimize', () => {
    mainWindow?.minimize();
  });

  secureHandle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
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
  secureHandle('library:createBook', (input) => backend.createBook(input as any));
  secureHandle('library:loadBook', (bookId) => backend.openBook(bookId as string));
  secureHandle('library:saveBook', (book) => backend.saveBook(book as any));
  secureHandle('library:deleteBook', (bookId) =>
    backend.deleteBook(bookId as string)
  );
  secureHandle('library:duplicateBook', (bookId) =>
    backend.duplicateBook(bookId as string)
  );
  secureHandle('library:seedSampleBook', () => backend.seedSampleBook());
  secureHandle('library:getSettings', () => backend.getSettings());
  secureHandle('library:saveSettings', (settings) =>
    backend.saveSettings(settings as any)
  );

  secureHandle('library:exportBook', async (bookId, format) => {
    const result = await backend.exportBook(bookId as string, format as any);
    if (!result.ok || !mainWindow) return result;

    const ext =
      format === 'mythos'
        ? 'mythos'
        : format === 'docx'
          ? 'docx'
          : format === 'markdown'
            ? 'md'
            : 'json';
    const filterName =
      format === 'mythos'
        ? 'Mythos Book File'
        : format === 'docx'
          ? 'Word Document'
          : format === 'markdown'
            ? 'Markdown'
            : 'JSON';

    const saveDialogResult = await dialog.showSaveDialog(mainWindow, {
      defaultPath: result.filename,
      filters: [{ name: filterName, extensions: [ext] }],
    });

    if (saveDialogResult.canceled || !saveDialogResult.filePath) {
      return { ...result, canceled: true };
    }

    if ((format === 'docx' || format === 'mythos') && result.contentBase64) {
      await fs.promises.writeFile(
        saveDialogResult.filePath,
        Buffer.from(result.contentBase64, 'base64')
      );
    } else {
      await fs.promises.writeFile(
        saveDialogResult.filePath,
        result.content,
        'utf-8'
      );
    }

    return {
      ...result,
      contentBase64: undefined,
      filePath: saveDialogResult.filePath,
    };
  });

  secureHandle('library:checkBookIntegrity', (bookId) =>
    backend.libraryCheckBookIntegrity(bookId as string)
  );

  secureHandle('library:listBackups', (bookId) =>
    backend.libraryListBackups(bookId as string)
  );

  secureHandle('library:createBackup', (bookId) =>
    backend.libraryCreateBackup(bookId as string)
  );

  secureHandle('library:restoreBackup', (bookId, filename) =>
    backend.libraryRestoreBackup(bookId as string, filename as string)
  );

  secureHandle('library:pickAndImportBookPackage', async () => {
    if (!mainWindow) {
      return { error: 'No active window available.' };
    }
    const openResult = await dialog.showOpenDialog(mainWindow, {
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
      const book = await backend.libraryImportBookPackage(
        openResult.filePaths[0]
      );
      return { book };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  secureHandle('library:pickAndParseManuscript', async (opts) => {
    if (!mainWindow) {
      return { error: 'No active window available.' };
    }
    const openResult = await dialog.showOpenDialog(mainWindow, {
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
      const preview = await backend.libraryParseManuscriptFile(
        openResult.filePaths[0],
        (opts as { jobId?: string } | undefined)?.jobId
      );
      return { preview };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  secureHandle('library:parseManuscriptText', (input) =>
    backend.libraryParseManuscriptText(input as any)
  );

  secureHandle('library:commitImportedBook', (input, jobId) =>
    backend.libraryCommitImportedBook(input as any, jobId as string | undefined)
  );

  // Wired existing project:load & project:saveScene IPC to SQLite worker repository
  secureHandle('project:load', () => backend.loadProject());
  secureHandle('project:saveScene', (scene) => backend.saveScene(scene as any));

  // Model Providers & Roles IPC (keys encrypted via safeStorage, never sent to renderer)
  secureHandle('models:getSettings', async () => {
    const state = await backend.modelsGetSettings();
    updateNetworkGuardFromPublicState(state);
    return state;
  });

  secureHandle('models:saveProvider', async (rawInput) => {
    const input = rawInput as ProviderConfigInput;
    const providerId =
      input.id?.trim() ||
      `prov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    if (input.clearApiKey) {
      secrets.deleteSecret(providerId);
    } else if (input.apiKey && input.apiKey.trim().length > 0) {
      secrets.setSecret(providerId, input.apiKey.trim());
    }

    await backend.setSecrets(
      secrets.getAllDecrypted(),
      safeStorage.isEncryptionAvailable()
    );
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
    const id = providerId as string;
    secrets.deleteSecret(id);
    await backend.setSecrets(
      secrets.getAllDecrypted(),
      safeStorage.isEncryptionAvailable()
    );
    const state = await backend.modelsDeleteProvider(id);
    updateNetworkGuardFromPublicState(state);
    return state;
  });

  secureHandle('models:setLocalOnly', async (localOnly) => {
    const state = await backend.modelsSetLocalOnly(localOnly as boolean);
    updateNetworkGuardFromPublicState(state);
    return state;
  });

  secureHandle('models:setBlockAllNetwork', async (blockAllNetwork) => {
    const state = await backend.modelsSetBlockAllNetwork(
      blockAllNetwork as boolean
    );
    updateNetworkGuardFromPublicState(state);
    return state;
  });

  secureHandle('models:getPrivacyReport', () =>
    backend.modelsGetPrivacyReport()
  );

  secureHandle('models:setTrustedLanHosts', async (hosts) => {
    const state = await backend.modelsSetTrustedLanHosts(hosts as string[]);
    updateNetworkGuardFromPublicState(state);
    return state;
  });

  secureHandle('models:setOnboardingCompleted', (completed) =>
    backend.modelsSetOnboardingCompleted(completed as boolean)
  );

  secureHandle('models:assignRole', (role, assignment) =>
    backend.modelsAssignRole(role as ModelRole, assignment as any)
  );

  secureHandle('models:listModels', (providerId) =>
    backend.modelsListModels(providerId as string)
  );

  secureHandle('models:testConnection', (providerId) =>
    backend.modelsTestConnection(providerId as string)
  );

  secureHandle('models:testRole', (role) =>
    backend.modelsTestRole(role as ModelRole)
  );

  secureHandle('models:detectLocalProviders', () =>
    backend.modelsDetectLocalProviders()
  );

  secureHandle('models:testSampleExtraction', (providerId, model) =>
    backend.modelsTestSampleExtraction(providerId as string, model as string)
  );

  secureHandle('models:checkActiveHealth', () =>
    backend.modelsCheckActiveHealth()
  );

  secureHandle('models:pullOllamaModel', (providerId, model) =>
    backend.modelsPullOllamaModel(providerId as string, model as string)
  );

  secureHandle('models:warmupExtraction', (opts) =>
    backend.modelsWarmupExtraction((opts as { force?: boolean } | undefined) || undefined)
  );

  secureHandle('models:bypassWarmup', () => backend.modelsBypassWarmup());

  secureHandle('models:getWarmupStatus', () => backend.modelsGetWarmupStatus());

  secureHandle('jobs:syncParagraphs', (payload) =>
    backend.jobsSyncParagraphs(payload as any)
  );

  secureHandle('jobs:rescanChapter', (bookId, chapterNumber) =>
    backend.jobsRescanChapter(bookId as string, chapterNumber as number)
  );

  secureHandle('jobs:rescanBook', (bookId) =>
    backend.jobsRescanBook(bookId as string)
  );

  secureHandle('jobs:retryJob', (bookId, jobId) =>
    backend.jobsRetryJob(bookId as string, jobId as string)
  );

  secureHandle('jobs:retryAllFailed', (bookId) =>
    backend.jobsRetryAllFailed(bookId as string)
  );

  secureHandle('jobs:pauseQueue', (bookId) =>
    backend.jobsPauseQueue(bookId as string)
  );

  secureHandle('jobs:resumeQueue', (bookId) =>
    backend.jobsResumeQueue(bookId as string)
  );

  secureHandle('jobs:clearCompleted', (bookId) =>
    backend.jobsClearCompleted(bookId as string)
  );

  secureHandle('jobs:reduceContextAndResume', (bookId) =>
    backend.jobsReduceContextAndResume(bookId as string)
  );

  secureHandle('jobs:rebuildAnalysis', (bookId) =>
    backend.jobsRebuildAnalysis(bookId as string)
  );

  secureHandle('jobs:cancelRebuildAnalysis', (bookId) =>
    backend.jobsCancelRebuildAnalysis(bookId as string)
  );

  secureHandle('jobs:resumeRebuildAnalysis', (bookId) =>
    backend.jobsResumeRebuildAnalysis(bookId as string)
  );

  secureHandle('jobs:getRebuildProgress', (bookId) =>
    backend.jobsGetRebuildProgress(bookId as string)
  );

  secureHandle('jobs:getBookScanEstimate', (bookId) =>
    backend.jobsGetBookScanEstimate(bookId as string)
  );

  secureHandle('jobs:startBookScan', (bookId, mode, opts) =>
    backend.jobsStartBookScan(
      bookId as string,
      mode as any,
      opts as any
    )
  );

  secureHandle('jobs:pauseBookScan', (bookId) =>
    backend.jobsPauseBookScan(bookId as string)
  );

  secureHandle('jobs:resumeBookScan', (bookId) =>
    backend.jobsResumeBookScan(bookId as string)
  );

  secureHandle('jobs:cancelBookScan', (bookId) =>
    backend.jobsCancelBookScan(bookId as string)
  );

  secureHandle('jobs:getBookScanProgress', (bookId) =>
    backend.jobsGetBookScanProgress(bookId as string)
  );

  secureHandle('jobs:finishEntityReview', (bookId) =>
    backend.jobsFinishEntityReview(bookId as string)
  );

  secureHandle('jobs:getStatus', (bookId) =>
    backend.jobsGetStatus(bookId as string)
  );

  secureHandle('storyTime:placeScene', (bookId, sceneId, mode, anchor) =>
    backend.storyTimePlaceScene(
      bookId as string,
      sceneId as string,
      mode as any,
      anchor as any
    )
  );

  secureHandle('storyTime:getOrder', (bookId) =>
    backend.storyTimeGetOrder(bookId as string)
  );

  secureHandle('storyTime:getStateAt', (bookId, entityId, storyTime) =>
    backend.storyTimeGetStateAt(
      bookId as string,
      entityId as string,
      storyTime as number
    )
  );

  secureHandle('entities:getSuggested', (bookId) =>
    backend.entitiesGetSuggested(bookId as string)
  );

  secureHandle('entities:getReviewBundle', (bookId) =>
    backend.entitiesGetReviewBundle(bookId as string)
  );

  secureHandle('entities:bulkResolveSuggested', (bookId, input) =>
    backend.entitiesBulkResolveSuggested(bookId as string, input as any)
  );

  secureHandle('entities:confirmSuggested', (bookId, entityId) =>
    backend.entitiesConfirmSuggested(bookId as string, entityId as string)
  );

  secureHandle(
    'entities:mergeSuggested',
    (bookId, suggestedId, targetEntityId) =>
      backend.entitiesMergeSuggested(
        bookId as string,
        suggestedId as string,
        targetEntityId as string
      )
  );

  secureHandle('entities:ignoreSuggested', (bookId, entityId) =>
    backend.entitiesIgnoreSuggested(bookId as string, entityId as string)
  );

  secureHandle('facts:getRegistry', () => backend.factsGetRegistry());

  secureHandle('facts:saveRegistry', (config) =>
    backend.factsSaveRegistry(config as any)
  );

  secureHandle('facts:resetRegistry', () => backend.factsResetRegistry());

  secureHandle('facts:getStateAt', (bookId, entityId, storyTime) =>
    backend.factsGetStateAt(
      bookId as string,
      entityId as string,
      storyTime as number
    )
  );

  secureHandle('facts:getEntityDossier', (bookId, entityId, upToStoryTime) =>
    backend.factsGetEntityDossier(
      bookId as string,
      entityId as string,
      upToStoryTime as number
    )
  );

  secureHandle('facts:upsertFact', (bookId, input) =>
    backend.factsUpsertFact(bookId as string, input as any)
  );

  secureHandle('canon:getIssues', (bookId) =>
    backend.canonGetIssues(bookId as string)
  );

  secureHandle('canon:getPrecisionFeedback', (bookId) =>
    backend.canonGetPrecisionFeedback(bookId as string)
  );

  secureHandle('canon:updateState', (payload) =>
    backend.canonUpdateState(payload as any)
  );

  secureHandle('canon:resolveConflict', (payload) =>
    backend.canonResolveConflict(payload as any)
  );

  secureHandle('series:list', () => backend.seriesList());
  secureHandle('series:create', (input) => backend.seriesCreate(input as any));
  secureHandle('series:update', (seriesId, patch) =>
    backend.seriesUpdate(seriesId as string, patch as any)
  );
  secureHandle('series:delete', (seriesId) =>
    backend.seriesDelete(seriesId as string)
  );
  secureHandle('series:assignBook', (bookId, seriesId, order) =>
    backend.seriesAssignBook(
      bookId as string,
      (seriesId as string | null) ?? null,
      order as number | undefined
    )
  );
  secureHandle('series:getSharedCanon', (seriesId) =>
    backend.seriesGetSharedCanon(seriesId as string)
  );

  secureHandle('timeline:queryEvents', (bookId, filter) =>
    backend.timelineQueryEvents(bookId as string, filter as any)
  );

  secureHandle('timeline:addManualEvent', (bookId, input) =>
    backend.timelineAddManualEvent(bookId as string, input as any)
  );

  secureHandle('timeline:updateEvent', (bookId, eventId, patch) =>
    backend.timelineUpdateEvent(bookId as string, eventId as string, patch as any)
  );

  secureHandle(
    'timeline:reorderEvents',
    (bookId, draggedId, targetId, orderMode) =>
      backend.timelineReorderEvents(
        bookId as string,
        draggedId as string,
        targetId as string,
        orderMode as any
      )
  );

  secureHandle('graph:getDerived', (bookId, upToStoryTime) =>
    backend.graphGetDerived(bookId as string, upToStoryTime as number)
  );

  secureHandle('jobs:flushChapterSummary', (bookId, chapterNumber) =>
    backend.jobsFlushChapterSummary(bookId as string, chapterNumber as number)
  );

  secureHandle('ai:askLore', (query, scope) =>
    backend.aiAskLore(query as string, scope as any)
  );

  secureHandle('writing:getSceneIssues', (bookId, sceneId) =>
    backend.writingGetSceneIssues(bookId as string, sceneId as string)
  );

  secureHandle('writing:addToDictionary', (bookId, word) =>
    backend.writingAddToDictionary(bookId as string, word as string)
  );

  secureHandle(
    'writing:ignoreIssue',
    (bookId, sceneId, issueId, word, rule) =>
      backend.writingIgnoreIssue(
        bookId as string,
        sceneId as string,
        issueId as string,
        word as string,
        rule as string | undefined
      )
  );

  secureHandle('writing:recheckScene', (bookId, sceneId) =>
    backend.writingRecheckScene(bookId as string, sceneId as string)
  );

  secureHandle('writing:getBookDictionary', (bookId) =>
    backend.writingGetBookDictionary(bookId as string)
  );

  secureHandle('writing:removeFromDictionary', (bookId, word) =>
    backend.writingRemoveFromDictionary(bookId as string, word as string)
  );

  secureHandle('writing:getLanguageToolStatus', () =>
    backend.writingGetLanguageToolStatus()
  );

  secureHandle('diagnostics:getReport', async (bookId) => {
    const report = await backend.diagnosticsGetReport(
      (bookId as string | null | undefined) ?? null
    );
    return {
      ...report,
      appVersion: app.getVersion() || report.appVersion,
      electronVersion: process.versions.electron,
    };
  });
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    installSecurityGuards();
    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });
}

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  if (!backendClient) return;
  event.preventDefault();
  isQuitting = true;
  try {
    await backendClient.dispose();
  } catch {
    // Ignore cleanup error during shutdown
  } finally {
    backendClient = null;
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
