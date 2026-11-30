"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const storage_1 = require("./storage");
const isDev = !electron_1.app.isPackaged;
let mainWindow = null;
let storage = null;
function getStorage() {
    if (!storage) {
        storage = new storage_1.JsonFileBookStorage(electron_1.app.getPath('userData'));
    }
    return storage;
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
    const bookStorage = getStorage();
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
    // Local-first Book Library & Settings Storage IPC
    electron_1.ipcMain.handle('library:listBooks', () => bookStorage.listBooks());
    electron_1.ipcMain.handle('library:createBook', (_event, input) => bookStorage.createBook(input));
    electron_1.ipcMain.handle('library:loadBook', (_event, bookId) => bookStorage.loadBook(bookId));
    electron_1.ipcMain.handle('library:saveBook', (_event, book) => bookStorage.saveBook(book));
    electron_1.ipcMain.handle('library:deleteBook', (_event, bookId) => bookStorage.deleteBook(bookId));
    electron_1.ipcMain.handle('library:duplicateBook', (_event, bookId) => bookStorage.duplicateBook(bookId));
    electron_1.ipcMain.handle('library:seedSampleBook', () => bookStorage.seedSampleBook());
    electron_1.ipcMain.handle('library:getSettings', () => bookStorage.getSettings());
    electron_1.ipcMain.handle('library:saveSettings', (_event, settings) => bookStorage.saveSettings(settings));
    electron_1.ipcMain.handle('library:exportBook', async (_event, bookId, format) => {
        const result = await bookStorage.exportBook(bookId, format);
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
    // Local project & continuity IPC endpoints (kept intact)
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
        return {
            sceneId: payload?.sceneId,
            spellingIssues: [],
            conflicts: [],
        };
    });
    electron_1.ipcMain.handle('ai:askLore', async () => {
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
