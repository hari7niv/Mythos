import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#FAF9F6',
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

  // Local project & continuity IPC endpoints (designed to proxy to local Python sidecar in production)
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
    // In full desktop deployment, this forwards to the local read-only Python NLP/Lore sidecar.
    // Returning empty deltas here; renderer also runs deterministic local mock analyzer fallback.
    return {
      sceneId: payload?.sceneId,
      spellingIssues: [],
      conflicts: [],
    };
  });

  ipcMain.handle('ai:askLore', async (_event, query, scope) => {
    // Forwarded to local Python RAG sidecar when connected; renderer handles deterministic fallback if null.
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
