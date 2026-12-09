import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import type { ModelRole, ProviderConfigInput } from '../src/types/studio';
import { BackendClient } from './backend/client';
import { SecretsStore, type SecretCipher } from './backend/secrets';

const devServerUrl = !app.isPackaged
  ? process.env.VITE_DEV_SERVER_URL?.trim()
  : undefined;
let mainWindow: BrowserWindow | null = null;
let backendClient: BackendClient | null = null;
let secretsStore: SecretsStore | null = null;
let isQuitting = false;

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

function createWindow(): void {
  const isMac = process.platform === 'darwin';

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
    },
  });

  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    const prodCandidates = [
      path.resolve(__dirname, '../../dist/index.html'),
      path.join(app.getAppPath(), 'dist/index.html'),
    ];
    const prodHtmlPath =
      prodCandidates.find((p) => fs.existsSync(p)) ?? prodCandidates[0];
    mainWindow.loadFile(prodHtmlPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  const backend = getBackend();
  const secrets = getSecretsStore();

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('window:isMaximized', () => {
    return mainWindow?.isMaximized() ?? false;
  });

  ipcMain.handle('window:getPlatform', () => {
    return process.platform;
  });

  // SQLite Worker-Backed Book Library & Settings IPC
  ipcMain.handle('library:listBooks', () => backend.listBooks());
  ipcMain.handle('library:createBook', (_event, input) => backend.createBook(input));
  ipcMain.handle('library:loadBook', (_event, bookId) => backend.openBook(bookId));
  ipcMain.handle('library:saveBook', (_event, book) => backend.saveBook(book));
  ipcMain.handle('library:deleteBook', (_event, bookId) => backend.deleteBook(bookId));
  ipcMain.handle('library:duplicateBook', (_event, bookId) =>
    backend.duplicateBook(bookId)
  );
  ipcMain.handle('library:seedSampleBook', () => backend.seedSampleBook());
  ipcMain.handle('library:getSettings', () => backend.getSettings());
  ipcMain.handle('library:saveSettings', (_event, settings) =>
    backend.saveSettings(settings)
  );

  ipcMain.handle('library:exportBook', async (_event, bookId, format) => {
    const result = await backend.exportBook(bookId, format);
    if (!result.ok || !mainWindow) return result;

    const ext = format === 'markdown' ? 'md' : 'json';
    const saveDialogResult = await dialog.showSaveDialog(mainWindow, {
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

    await fs.promises.writeFile(saveDialogResult.filePath, result.content, 'utf-8');
    return {
      ...result,
      filePath: saveDialogResult.filePath,
    };
  });

  // Wired existing project:load & project:saveScene IPC to SQLite worker repository
  ipcMain.handle('project:load', () => backend.loadProject());
  ipcMain.handle('project:saveScene', (_event, scene) => backend.saveScene(scene));

  // Model Providers & Roles IPC (keys encrypted via safeStorage, never sent to renderer)
  ipcMain.handle('models:getSettings', () => backend.modelsGetSettings());

  ipcMain.handle('models:saveProvider', async (_event, input: ProviderConfigInput) => {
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
    return backend.modelsSaveProvider({
      id: providerId,
      name: input.name,
      type: input.type,
      baseUrl: input.baseUrl,
      enabled: input.enabled,
    });
  });

  ipcMain.handle('models:deleteProvider', async (_event, providerId: string) => {
    secrets.deleteSecret(providerId);
    await backend.setSecrets(
      secrets.getAllDecrypted(),
      safeStorage.isEncryptionAvailable()
    );
    return backend.modelsDeleteProvider(providerId);
  });

  ipcMain.handle('models:setLocalOnly', (_event, localOnly: boolean) =>
    backend.modelsSetLocalOnly(localOnly)
  );

  ipcMain.handle('models:setTrustedLanHosts', (_event, hosts: string[]) =>
    backend.modelsSetTrustedLanHosts(hosts)
  );

  ipcMain.handle('models:setOnboardingCompleted', (_event, completed: boolean) =>
    backend.modelsSetOnboardingCompleted(completed)
  );

  ipcMain.handle('models:assignRole', (_event, role, assignment) =>
    backend.modelsAssignRole(role, assignment)
  );

  ipcMain.handle('models:listModels', (_event, providerId: string) =>
    backend.modelsListModels(providerId)
  );

  ipcMain.handle('models:testConnection', (_event, providerId: string) =>
    backend.modelsTestConnection(providerId)
  );

  ipcMain.handle('models:testRole', (_event, role: ModelRole) =>
    backend.modelsTestRole(role)
  );

  ipcMain.handle('models:detectLocalProviders', () =>
    backend.modelsDetectLocalProviders()
  );

  ipcMain.handle(
    'models:testSampleExtraction',
    (_event, providerId: string, model: string) =>
      backend.modelsTestSampleExtraction(providerId, model)
  );

  ipcMain.handle('models:checkActiveHealth', () =>
    backend.modelsCheckActiveHealth()
  );

  ipcMain.handle('models:pullOllamaModel', (_event, providerId: string, model: string) =>
    backend.modelsPullOllamaModel(providerId, model)
  );

  ipcMain.handle('jobs:syncParagraphs', (_event, payload) =>
    backend.jobsSyncParagraphs(payload)
  );

  ipcMain.handle('jobs:rescanChapter', (_event, bookId: string, chapterNumber: number) =>
    backend.jobsRescanChapter(bookId, chapterNumber)
  );

  ipcMain.handle('jobs:rescanBook', (_event, bookId: string) =>
    backend.jobsRescanBook(bookId)
  );

  ipcMain.handle('jobs:getStatus', (_event, bookId: string) =>
    backend.jobsGetStatus(bookId)
  );

  ipcMain.handle(
    'storyTime:placeScene',
    (_event, bookId: string, sceneId: string, mode, anchor) =>
      backend.storyTimePlaceScene(bookId, sceneId, mode, anchor)
  );

  ipcMain.handle('storyTime:getOrder', (_event, bookId: string) =>
    backend.storyTimeGetOrder(bookId)
  );

  ipcMain.handle(
    'storyTime:getStateAt',
    (_event, bookId: string, entityId: string, storyTime: number) =>
      backend.storyTimeGetStateAt(bookId, entityId, storyTime)
  );

  ipcMain.handle('entities:getSuggested', (_event, bookId: string) =>
    backend.entitiesGetSuggested(bookId)
  );

  ipcMain.handle(
    'entities:confirmSuggested',
    (_event, bookId: string, entityId: string) =>
      backend.entitiesConfirmSuggested(bookId, entityId)
  );

  ipcMain.handle(
    'entities:mergeSuggested',
    (_event, bookId: string, suggestedId: string, targetEntityId: string) =>
      backend.entitiesMergeSuggested(bookId, suggestedId, targetEntityId)
  );

  ipcMain.handle(
    'entities:ignoreSuggested',
    (_event, bookId: string, entityId: string) =>
      backend.entitiesIgnoreSuggested(bookId, entityId)
  );

  ipcMain.handle('facts:getRegistry', () => backend.factsGetRegistry());

  ipcMain.handle('facts:saveRegistry', (_event, config) =>
    backend.factsSaveRegistry(config)
  );

  ipcMain.handle('facts:resetRegistry', () => backend.factsResetRegistry());

  ipcMain.handle(
    'facts:getStateAt',
    (_event, bookId: string, entityId: string, storyTime: number) =>
      backend.factsGetStateAt(bookId, entityId, storyTime)
  );

  ipcMain.handle(
    'facts:getEntityDossier',
    (_event, bookId: string, entityId: string, upToStoryTime: number) =>
      backend.factsGetEntityDossier(bookId, entityId, upToStoryTime)
  );

  ipcMain.handle('facts:upsertFact', (_event, bookId: string, input) =>
    backend.factsUpsertFact(bookId, input)
  );

  ipcMain.handle('canon:getIssues', (_event, bookId: string) =>
    backend.canonGetIssues(bookId)
  );

  ipcMain.handle('canon:updateState', (_event, payload) =>
    backend.canonUpdateState(payload)
  );

  ipcMain.handle('canon:resolveConflict', (_event, payload) =>
    backend.canonResolveConflict(payload)
  );

  ipcMain.handle('timeline:queryEvents', (_event, bookId: string, filter) =>
    backend.timelineQueryEvents(bookId, filter)
  );

  ipcMain.handle('timeline:addManualEvent', (_event, bookId: string, input) =>
    backend.timelineAddManualEvent(bookId, input)
  );

  ipcMain.handle(
    'timeline:updateEvent',
    (_event, bookId: string, eventId: string, patch) =>
      backend.timelineUpdateEvent(bookId, eventId, patch)
  );

  ipcMain.handle(
    'timeline:reorderEvents',
    (_event, bookId: string, draggedId: string, targetId: string, orderMode) =>
      backend.timelineReorderEvents(bookId, draggedId, targetId, orderMode)
  );

  ipcMain.handle('graph:getDerived', (_event, bookId: string, upToStoryTime: number) =>
    backend.graphGetDerived(bookId, upToStoryTime)
  );

  ipcMain.handle(
    'jobs:flushChapterSummary',
    (_event, bookId: string, chapterNumber: number) =>
      backend.jobsFlushChapterSummary(bookId, chapterNumber)
  );

  ipcMain.handle('ai:askLore', (_event, query: string, scope) =>
    backend.aiAskLore(query, scope)
  );

  ipcMain.handle(
    'writing:getSceneIssues',
    (_event, bookId: string, sceneId: string) =>
      backend.writingGetSceneIssues(bookId, sceneId)
  );

  ipcMain.handle(
    'writing:addToDictionary',
    (_event, bookId: string, word: string) =>
      backend.writingAddToDictionary(bookId, word)
  );

  ipcMain.handle(
    'writing:ignoreIssue',
    (
      _event,
      bookId: string,
      sceneId: string,
      issueId: string,
      word: string,
      rule?: string
    ) => backend.writingIgnoreIssue(bookId, sceneId, issueId, word, rule)
  );

  ipcMain.handle('writing:recheckScene', (_event, bookId: string, sceneId: string) =>
    backend.writingRecheckScene(bookId, sceneId)
  );

  ipcMain.handle('writing:getBookDictionary', (_event, bookId: string) =>
    backend.writingGetBookDictionary(bookId)
  );

  ipcMain.handle(
    'writing:removeFromDictionary',
    (_event, bookId: string, word: string) =>
      backend.writingRemoveFromDictionary(bookId, word)
  );

  ipcMain.handle('writing:getLanguageToolStatus', () =>
    backend.writingGetLanguageToolStatus()
  );
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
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
