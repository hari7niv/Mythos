import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import { JsonFileBookStorage } from './storage';

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;
let storage: JsonFileBookStorage | null = null;

function getStorage(): JsonFileBookStorage {
  if (!storage) {
    storage = new JsonFileBookStorage(app.getPath('userData'));
  }
  return storage;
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

  if (isDev) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  const bookStorage = getStorage();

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

  // Local-first Book Library & Settings Storage IPC
  ipcMain.handle('library:listBooks', () => bookStorage.listBooks());
  ipcMain.handle('library:createBook', (_event, input) => bookStorage.createBook(input));
  ipcMain.handle('library:loadBook', (_event, bookId) => bookStorage.loadBook(bookId));
  ipcMain.handle('library:saveBook', (_event, book) => bookStorage.saveBook(book));
  ipcMain.handle('library:deleteBook', (_event, bookId) => bookStorage.deleteBook(bookId));
  ipcMain.handle('library:duplicateBook', (_event, bookId) =>
    bookStorage.duplicateBook(bookId)
  );
  ipcMain.handle('library:seedSampleBook', () => bookStorage.seedSampleBook());
  ipcMain.handle('library:getSettings', () => bookStorage.getSettings());
  ipcMain.handle('library:saveSettings', (_event, settings) =>
    bookStorage.saveSettings(settings)
  );

  ipcMain.handle('library:exportBook', async (_event, bookId, format) => {
    const result = await bookStorage.exportBook(bookId, format);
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

  // Local project & continuity IPC endpoints (kept intact)
  ipcMain.handle('project:saveScene', async (_event, scene) => {
    return {
      ok: true,
      sceneId: scene?.id,
      savedAt: new Date().toISOString(),
    };
  });

  ipcMain.handle('canon:updateState', async (_event, payload) => {
    return {
      ok: true,
      updated: payload,
    };
  });

  ipcMain.handle('canon:resolveConflict', async (_event, payload) => {
    return {
      ok: true,
      resolved: payload,
    };
  });

  ipcMain.handle('ai:analyzeParagraph', async (_event, payload) => {
    return {
      sceneId: payload?.sceneId,
      spellingIssues: [],
      conflicts: [],
    };
  });

  ipcMain.handle('ai:askLore', async () => {
    return null;
  });
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
