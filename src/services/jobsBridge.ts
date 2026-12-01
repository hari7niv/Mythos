import type { JobQueueSnapshot, SyncParagraphsPayload } from '@/types/studio';

const EMPTY_SNAPSHOT = (bookId: string): JobQueueSnapshot => ({
  bookId,
  pendingCount: 0,
  runningCount: 0,
  failedCount: 0,
  jobs: [],
});

export const jobsBridge = {
  async syncParagraphs(payload: SyncParagraphsPayload): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.syncParagraphs) {
      return window.electronAPI.jobs.syncParagraphs(payload);
    }
    return EMPTY_SNAPSHOT(payload.bookId);
  },

  async rescanChapter(bookId: string, chapterNumber: number): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.rescanChapter) {
      return window.electronAPI.jobs.rescanChapter(bookId, chapterNumber);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async rescanBook(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.rescanBook) {
      return window.electronAPI.jobs.rescanBook(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async flushChapterSummary(
    bookId: string,
    chapterNumber: number
  ): Promise<{ ok: boolean }> {
    if (window.electronAPI?.jobs?.flushChapterSummary) {
      return window.electronAPI.jobs.flushChapterSummary(bookId, chapterNumber);
    }
    return { ok: true };
  },

  async getStatus(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.getStatus) {
      return window.electronAPI.jobs.getStatus(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  onStatusChanged(cb: (snapshot: JobQueueSnapshot) => void): () => void {
    if (window.electronAPI?.jobs?.onStatusChanged) {
      return window.electronAPI.jobs.onStatusChanged(cb);
    }
    return () => {};
  },
};
