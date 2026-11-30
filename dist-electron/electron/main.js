"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const path_1 = __importDefault(require("path"));
const isDev = !electron_1.app.isPackaged;
let mainWindow = null;
function createWindow() {
    const isMac = process.platform === 'darwin';
    mainWindow = new electron_1.BrowserWindow({
        width: 1480,
        height: 920,
        minWidth: 1120,
        minHeight: 700,
        backgroundColor: '#FAF9F6',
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
    if (isDev) {
        const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
        mainWindow.loadURL(devUrl);
    }
    else {
        mainWindow.loadFile(path_1.default.join(__dirname, '../dist/index.html'));
    }
    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}
function registerIpcHandlers() {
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
    // Local project & continuity IPC endpoints (designed to proxy to local Python sidecar in production)
    electron_1.ipcMain.handle('project:saveScene', async (_event, scene) => {
        return {
            ok: true,
            sceneId: scene?.id,
            savedAt: new Date().toISOString(),
        };
    });
    electron_1.ipcMain.handle('canon:updateState', async (_event, payload) => {
        return {
            ok: true,
            updated: payload,
        };
    });
    electron_1.ipcMain.handle('canon:resolveConflict', async (_event, payload) => {
        return {
            ok: true,
            resolved: payload,
        };
    });
    electron_1.ipcMain.handle('ai:analyzeParagraph', async (_event, payload) => {
        // In full desktop deployment, this forwards to the local read-only Python NLP/Lore sidecar.
        // Returning empty deltas here; renderer also runs deterministic local mock analyzer fallback.
        return {
            sceneId: payload?.sceneId,
            spellingIssues: [],
            conflicts: [],
        };
    });
    electron_1.ipcMain.handle('ai:askLore', async (_event, query, scope) => {
        // Forwarded to local Python RAG sidecar when connected; renderer handles deterministic fallback if null.
        return null;
    });
}
electron_1.app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();
    electron_1.app.on('activate', () => {
        if (electron_1.BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});
electron_1.app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        electron_1.app.quit();
    }
});
