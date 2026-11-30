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
    project: {
        load: () => electron_1.ipcRenderer.invoke('project:load'),
        saveScene: (scene) => electron_1.ipcRenderer.invoke('project:saveScene', scene),
    },
    canon: {
        updateState: (payload) => electron_1.ipcRenderer.invoke('canon:updateState', payload),
        resolveConflict: (payload) => electron_1.ipcRenderer.invoke('canon:resolveConflict', payload),
    },
    ai: {
        analyzeParagraph: (payload) => electron_1.ipcRenderer.invoke('ai:analyzeParagraph', payload),
        askLore: (query, scope) => electron_1.ipcRenderer.invoke('ai:askLore', query, scope),
    },
};
electron_1.contextBridge.exposeInMainWorld('electronAPI', electronAPI);
