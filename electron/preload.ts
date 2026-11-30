import { contextBridge, ipcRenderer } from 'electron';
import type {
  AnalyzeParagraphPayload,
  ElectronAPI,
  LoreQueryScope,
  SceneItem,
} from '../src/types/studio';

const electronAPI: ElectronAPI = {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    getPlatform: () => ipcRenderer.invoke('window:getPlatform'),
  },
  project: {
    load: () => ipcRenderer.invoke('project:load'),
    saveScene: (scene: SceneItem) => ipcRenderer.invoke('project:saveScene', scene),
  },
  canon: {
    updateState: (payload) => ipcRenderer.invoke('canon:updateState', payload),
    resolveConflict: (payload) => ipcRenderer.invoke('canon:resolveConflict', payload),
  },
  ai: {
    analyzeParagraph: (payload: AnalyzeParagraphPayload) =>
      ipcRenderer.invoke('ai:analyzeParagraph', payload),
    askLore: (query: string, scope: LoreQueryScope) =>
      ipcRenderer.invoke('ai:askLore', query, scope),
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
