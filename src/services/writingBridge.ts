import type { LanguageToolStatus, SpellingIssue } from '@/types/studio';

export const writingBridge = {
  async getSceneIssues(bookId: string, sceneId: string): Promise<SpellingIssue[]> {
    if (window.electronAPI?.writing?.getSceneIssues) {
      return window.electronAPI.writing.getSceneIssues(bookId, sceneId);
    }
    return [];
  },

  async addToDictionary(bookId: string, word: string): Promise<{ ok: boolean }> {
    if (window.electronAPI?.writing?.addToDictionary) {
      return window.electronAPI.writing.addToDictionary(bookId, word);
    }
    return { ok: true };
  },

  async ignoreIssue(
    bookId: string,
    sceneId: string,
    issueId: string,
    word: string,
    rule?: string
  ): Promise<{ ok: boolean }> {
    if (window.electronAPI?.writing?.ignoreIssue) {
      return window.electronAPI.writing.ignoreIssue(
        bookId,
        sceneId,
        issueId,
        word,
        rule
      );
    }
    return { ok: true };
  },

  async recheckScene(bookId: string, sceneId: string): Promise<SpellingIssue[]> {
    if (window.electronAPI?.writing?.recheckScene) {
      return window.electronAPI.writing.recheckScene(bookId, sceneId);
    }
    return [];
  },

  async getBookDictionary(
    bookId: string
  ): Promise<Array<{ word: string; kind: 'custom' | 'ignored'; createdAt: string }>> {
    if (window.electronAPI?.writing?.getBookDictionary) {
      return window.electronAPI.writing.getBookDictionary(bookId);
    }
    return [];
  },

  async removeFromDictionary(bookId: string, word: string): Promise<{ ok: boolean }> {
    if (window.electronAPI?.writing?.removeFromDictionary) {
      return window.electronAPI.writing.removeFromDictionary(bookId, word);
    }
    return { ok: true };
  },

  async getLanguageToolStatus(): Promise<LanguageToolStatus> {
    if (window.electronAPI?.writing?.getLanguageToolStatus) {
      return window.electronAPI.writing.getLanguageToolStatus();
    }
    return {
      enabled: false,
      state: 'disabled',
      javaAvailable: false,
      jarFound: false,
      message: 'Grammar checking requires the Electron desktop app.',
    };
  },

  onIssuesChanged(
    cb: (payload: { bookId: string; sceneId: string; issues: SpellingIssue[] }) => void
  ): () => void {
    if (window.electronAPI?.writing?.onIssuesChanged) {
      return window.electronAPI.writing.onIssuesChanged(cb);
    }
    return () => {};
  },
};
