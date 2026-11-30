import { contextBridge, ipcRenderer } from 'electron';
import type {
  AnalyzeParagraphPayload,
  BookRecord,
  CreateBookInput,
  ElectronAPI,
  ExportFormat,
  GlobalSettings,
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
  library: {
    listBooks: () => ipcRenderer.invoke('library:listBooks'),
    createBook: (input: CreateBookInput) => ipcRenderer.invoke('library:createBook', input),
    loadBook: (bookId: string) => ipcRenderer.invoke('library:loadBook', bookId),
    saveBook: (book: BookRecord) => ipcRenderer.invoke('library:saveBook', book),
    deleteBook: (bookId: string) => ipcRenderer.invoke('library:deleteBook', bookId),
    duplicateBook: (bookId: string) => ipcRenderer.invoke('library:duplicateBook', bookId),
    exportBook: (bookId: string, format: ExportFormat) =>
      ipcRenderer.invoke('library:exportBook', bookId, format),
    seedSampleBook: () => ipcRenderer.invoke('library:seedSampleBook'),
    getSettings: () => ipcRenderer.invoke('library:getSettings'),
    saveSettings: (settings: GlobalSettings) =>
      ipcRenderer.invoke('library:saveSettings', settings),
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
