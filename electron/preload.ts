import { contextBridge, ipcRenderer } from 'electron';
import type {
  AskStoryStreamChunk,
  AttributeRegistryConfig,
  BookRecord,
  CanonConflict,
  CreateBookInput,
  ElectronAPI,
  ExportFormat,
  GlobalSettings,
  JobQueueSnapshot,
  LoreQueryScope,
  ModelRole,
  OllamaPullProgress,
  ProjectDeltaPayload,
  ProviderConfigInput,
  RoleAssignment,
  SceneItem,
  SceneTimeMode,
  SceneTimeSuggestion,
  SpellingIssue,
  StoryTimeAnchor,
  SuggestedEntity,
  SyncParagraphsPayload,
  TimelineFilterState,
  TimelineOrderMode,
  UpsertFactInput,
  WorkerStatusEvent,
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
  models: {
    getSettings: () => ipcRenderer.invoke('models:getSettings'),
    saveProvider: (input: ProviderConfigInput) =>
      ipcRenderer.invoke('models:saveProvider', input),
    deleteProvider: (providerId: string) =>
      ipcRenderer.invoke('models:deleteProvider', providerId),
    setLocalOnly: (localOnly: boolean) =>
      ipcRenderer.invoke('models:setLocalOnly', localOnly),
    setTrustedLanHosts: (hosts: string[]) =>
      ipcRenderer.invoke('models:setTrustedLanHosts', hosts),
    setOnboardingCompleted: (completed: boolean) =>
      ipcRenderer.invoke('models:setOnboardingCompleted', completed),
    assignRole: (role: ModelRole, assignment: RoleAssignment) =>
      ipcRenderer.invoke('models:assignRole', role, assignment),
    listModels: (providerId: string) =>
      ipcRenderer.invoke('models:listModels', providerId),
    testConnection: (providerId: string) =>
      ipcRenderer.invoke('models:testConnection', providerId),
    testRole: (role: ModelRole) =>
      ipcRenderer.invoke('models:testRole', role),
    detectLocalProviders: () =>
      ipcRenderer.invoke('models:detectLocalProviders'),
    testSampleExtraction: (providerId: string, model: string) =>
      ipcRenderer.invoke('models:testSampleExtraction', providerId, model),
    checkActiveHealth: () => ipcRenderer.invoke('models:checkActiveHealth'),
    pullOllamaModel: (providerId: string, model: string) =>
      ipcRenderer.invoke('models:pullOllamaModel', providerId, model),
    onPullProgress: (cb: (progress: OllamaPullProgress) => void) => {
      const listener = (_event: unknown, progress: OllamaPullProgress) => cb(progress);
      ipcRenderer.on('models:pullProgress', listener);
      return () => {
        ipcRenderer.removeListener('models:pullProgress', listener);
      };
    },
  },
  jobs: {
    syncParagraphs: (payload: SyncParagraphsPayload) =>
      ipcRenderer.invoke('jobs:syncParagraphs', payload),
    rescanChapter: (bookId: string, chapterNumber: number) =>
      ipcRenderer.invoke('jobs:rescanChapter', bookId, chapterNumber),
    rescanBook: (bookId: string) => ipcRenderer.invoke('jobs:rescanBook', bookId),
    flushChapterSummary: (bookId: string, chapterNumber: number) =>
      ipcRenderer.invoke('jobs:flushChapterSummary', bookId, chapterNumber),
    getStatus: (bookId: string) => ipcRenderer.invoke('jobs:getStatus', bookId),
    onStatusChanged: (cb: (snapshot: JobQueueSnapshot) => void) => {
      const listener = (_event: unknown, snapshot: JobQueueSnapshot) => cb(snapshot);
      ipcRenderer.on('jobs:statusChanged', listener);
      return () => {
        ipcRenderer.removeListener('jobs:statusChanged', listener);
      };
    },
  },
  storyTime: {
    placeScene: (
      bookId: string,
      sceneId: string,
      mode: SceneTimeMode,
      anchor?: StoryTimeAnchor
    ) => ipcRenderer.invoke('storyTime:placeScene', bookId, sceneId, mode, anchor),
    getStoryTimeOrder: (bookId: string) =>
      ipcRenderer.invoke('storyTime:getOrder', bookId),
    getStateAt: (bookId: string, entityId: string, storyTime: number) =>
      ipcRenderer.invoke('storyTime:getStateAt', bookId, entityId, storyTime),
    onTimeSuggestion: (cb: (suggestion: SceneTimeSuggestion) => void) => {
      const listener = (_event: unknown, suggestion: SceneTimeSuggestion) =>
        cb(suggestion);
      ipcRenderer.on('storyTime:suggestion', listener);
      return () => {
        ipcRenderer.removeListener('storyTime:suggestion', listener);
      };
    },
  },
  entities: {
    getSuggested: (bookId: string) =>
      ipcRenderer.invoke('entities:getSuggested', bookId),
    confirmSuggested: (bookId: string, entityId: string) =>
      ipcRenderer.invoke('entities:confirmSuggested', bookId, entityId),
    mergeSuggested: (bookId: string, suggestedId: string, targetEntityId: string) =>
      ipcRenderer.invoke('entities:mergeSuggested', bookId, suggestedId, targetEntityId),
    ignoreSuggested: (bookId: string, entityId: string) =>
      ipcRenderer.invoke('entities:ignoreSuggested', bookId, entityId),
    onSuggestedChanged: (
      cb: (payload: { bookId: string; suggested: SuggestedEntity[] }) => void
    ) => {
      const listener = (
        _event: unknown,
        payload: { bookId: string; suggested: SuggestedEntity[] }
      ) => cb(payload);
      ipcRenderer.on('entities:suggestedChanged', listener);
      return () => {
        ipcRenderer.removeListener('entities:suggestedChanged', listener);
      };
    },
  },
  facts: {
    getRegistry: () => ipcRenderer.invoke('facts:getRegistry'),
    saveRegistry: (config: AttributeRegistryConfig) =>
      ipcRenderer.invoke('facts:saveRegistry', config),
    resetRegistry: () => ipcRenderer.invoke('facts:resetRegistry'),
    getStateAt: (bookId: string, entityId: string, storyTime: number) =>
      ipcRenderer.invoke('facts:getStateAt', bookId, entityId, storyTime),
    getEntityDossier: (bookId: string, entityId: string, upToStoryTime: number) =>
      ipcRenderer.invoke('facts:getEntityDossier', bookId, entityId, upToStoryTime),
    upsertFact: (bookId: string, input: UpsertFactInput) =>
      ipcRenderer.invoke('facts:upsertFact', bookId, input),
  },
  canon: {
    getIssues: (bookId: string) => ipcRenderer.invoke('canon:getIssues', bookId),
    updateState: (payload) => ipcRenderer.invoke('canon:updateState', payload),
    resolveConflict: (payload) => ipcRenderer.invoke('canon:resolveConflict', payload),
    onIssuesChanged: (
      cb: (payload: { bookId: string; issues: CanonConflict[] }) => void
    ) => {
      const listener = (
        _event: unknown,
        payload: { bookId: string; issues: CanonConflict[] }
      ) => cb(payload);
      ipcRenderer.on('issues:changed', listener);
      return () => {
        ipcRenderer.removeListener('issues:changed', listener);
      };
    },
  },
  timeline: {
    queryEvents: (bookId: string, filter: Partial<TimelineFilterState>) =>
      ipcRenderer.invoke('timeline:queryEvents', bookId, filter),
    addManualEvent: (bookId: string, input) =>
      ipcRenderer.invoke('timeline:addManualEvent', bookId, input),
    updateEvent: (bookId: string, eventId: string, patch) =>
      ipcRenderer.invoke('timeline:updateEvent', bookId, eventId, patch),
    reorderEvents: (
      bookId: string,
      draggedId: string,
      targetId: string,
      orderMode?: TimelineOrderMode
    ) =>
      ipcRenderer.invoke(
        'timeline:reorderEvents',
        bookId,
        draggedId,
        targetId,
        orderMode
      ),
  },
  graph: {
    getDerived: (bookId: string, upToStoryTime: number) =>
      ipcRenderer.invoke('graph:getDerived', bookId, upToStoryTime),
  },
  delta: {
    onProjectDelta: (cb: (delta: ProjectDeltaPayload) => void) => {
      const listener = (_event: unknown, delta: ProjectDeltaPayload) => cb(delta);
      ipcRenderer.on('project:delta', listener);
      return () => {
        ipcRenderer.removeListener('project:delta', listener);
      };
    },
  },
  writing: {
    getSceneIssues: (bookId: string, sceneId: string) =>
      ipcRenderer.invoke('writing:getSceneIssues', bookId, sceneId),
    addToDictionary: (bookId: string, word: string) =>
      ipcRenderer.invoke('writing:addToDictionary', bookId, word),
    ignoreIssue: (
      bookId: string,
      sceneId: string,
      issueId: string,
      word: string,
      rule?: string
    ) =>
      ipcRenderer.invoke('writing:ignoreIssue', bookId, sceneId, issueId, word, rule),
    recheckScene: (bookId: string, sceneId: string) =>
      ipcRenderer.invoke('writing:recheckScene', bookId, sceneId),
    getBookDictionary: (bookId: string) =>
      ipcRenderer.invoke('writing:getBookDictionary', bookId),
    removeFromDictionary: (bookId: string, word: string) =>
      ipcRenderer.invoke('writing:removeFromDictionary', bookId, word),
    getLanguageToolStatus: () =>
      ipcRenderer.invoke('writing:getLanguageToolStatus'),
    onIssuesChanged: (
      cb: (payload: { bookId: string; sceneId: string; issues: SpellingIssue[] }) => void
    ) => {
      const listener = (
        _event: unknown,
        payload: { bookId: string; sceneId: string; issues: SpellingIssue[] }
      ) => cb(payload);
      ipcRenderer.on('writing:issuesChanged', listener);
      return () => {
        ipcRenderer.removeListener('writing:issuesChanged', listener);
      };
    },
  },
  worker: {
    onStatus: (cb: (status: WorkerStatusEvent) => void) => {
      const listener = (_event: unknown, status: WorkerStatusEvent) => cb(status);
      ipcRenderer.on('worker:status', listener);
      return () => {
        ipcRenderer.removeListener('worker:status', listener);
      };
    },
  },
  ai: {
    askLore: (query: string, scope: LoreQueryScope) =>
      ipcMainFallback(query, scope),
    onAskStoryStream: (cb: (chunk: AskStoryStreamChunk) => void) => {
      const listener = (_event: unknown, chunk: AskStoryStreamChunk) => cb(chunk);
      ipcRenderer.on('askStory:stream', listener);
      return () => {
        ipcRenderer.removeListener('askStory:stream', listener);
      };
    },
  },
};

function ipcMainFallback(query: string, scope: LoreQueryScope) {
  return ipcRenderer.invoke('ai:askLore', query, scope);
}

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
