import type {
  BookScanEstimate,
  BookScanProgress,
  JobQueueSnapshot,
  RebuildProgressEvent,
  ScanMode,
  SyncParagraphsPayload,
} from '@/types/studio';

const EMPTY_SNAPSHOT = (bookId: string): JobQueueSnapshot => ({
  bookId,
  pendingCount: 0,
  runningCount: 0,
  failedCount: 0,
  jobs: [],
});

const EMPTY_REBUILD = (bookId: string): RebuildProgressEvent => ({
  bookId,
  state: 'idle',
  totalParagraphs: 0,
  completedParagraphs: 0,
  remainingParagraphs: 0,
  failedParagraphs: 0,
  percent: 100,
  message: 'Analysis up to date.',
});

const EMPTY_SCAN = (bookId: string): BookScanProgress => ({
  bookId,
  mode: 'full',
  state: 'idle',
  totalParagraphs: 0,
  completedParagraphs: 0,
  percent: 0,
  chapters: [],
  unreviewedEntityCount: 0,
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

  async retryJob(bookId: string, jobId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.retryJob) {
      return window.electronAPI.jobs.retryJob(bookId, jobId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async retryAllFailed(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.retryAllFailed) {
      return window.electronAPI.jobs.retryAllFailed(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async pauseQueue(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.pauseQueue) {
      return window.electronAPI.jobs.pauseQueue(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async resumeQueue(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.resumeQueue) {
      return window.electronAPI.jobs.resumeQueue(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async clearCompleted(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.clearCompleted) {
      return window.electronAPI.jobs.clearCompleted(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async reduceContextAndResume(bookId: string): Promise<JobQueueSnapshot> {
    if (window.electronAPI?.jobs?.reduceContextAndResume) {
      return window.electronAPI.jobs.reduceContextAndResume(bookId);
    }
    return EMPTY_SNAPSHOT(bookId);
  },

  async getBookScanEstimate(bookId: string): Promise<BookScanEstimate> {
    if (window.electronAPI?.jobs?.getBookScanEstimate) {
      return window.electronAPI.jobs.getBookScanEstimate(bookId);
    }
    return {
      bookId,
      totalParagraphs: 0,
      pendingParagraphs: 0,
      totalWords: 0,
      measuredTokensPerSec: null,
      quickEstimatedSeconds: 0,
      fullEstimatedSeconds: 0,
      chapters: [],
    };
  },

  async startBookScan(
    bookId: string,
    mode: ScanMode,
    opts?: { reviewEntitiesBeforeChecks?: boolean }
  ): Promise<BookScanProgress> {
    if (window.electronAPI?.jobs?.startBookScan) {
      return window.electronAPI.jobs.startBookScan(bookId, mode, opts);
    }
    return EMPTY_SCAN(bookId);
  },

  async pauseBookScan(bookId: string): Promise<BookScanProgress> {
    if (window.electronAPI?.jobs?.pauseBookScan) {
      return window.electronAPI.jobs.pauseBookScan(bookId);
    }
    return EMPTY_SCAN(bookId);
  },

  async resumeBookScan(bookId: string): Promise<BookScanProgress> {
    if (window.electronAPI?.jobs?.resumeBookScan) {
      return window.electronAPI.jobs.resumeBookScan(bookId);
    }
    return EMPTY_SCAN(bookId);
  },

  async cancelBookScan(bookId: string): Promise<BookScanProgress> {
    if (window.electronAPI?.jobs?.cancelBookScan) {
      return window.electronAPI.jobs.cancelBookScan(bookId);
    }
    return EMPTY_SCAN(bookId);
  },

  async getBookScanProgress(bookId: string): Promise<BookScanProgress> {
    if (window.electronAPI?.jobs?.getBookScanProgress) {
      return window.electronAPI.jobs.getBookScanProgress(bookId);
    }
    return EMPTY_SCAN(bookId);
  },

  async finishEntityReview(bookId: string): Promise<BookScanProgress> {
    if (window.electronAPI?.jobs?.finishEntityReview) {
      return window.electronAPI.jobs.finishEntityReview(bookId);
    }
    return EMPTY_SCAN(bookId);
  },

  onScanProgress(cb: (ev: BookScanProgress) => void): () => void {
    if (window.electronAPI?.jobs?.onScanProgress) {
      return window.electronAPI.jobs.onScanProgress(cb);
    }
    return () => {};
  },

  async rebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    if (window.electronAPI?.jobs?.rebuildAnalysis) {
      return window.electronAPI.jobs.rebuildAnalysis(bookId);
    }
    return EMPTY_REBUILD(bookId);
  },

  async cancelRebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    if (window.electronAPI?.jobs?.cancelRebuildAnalysis) {
      return window.electronAPI.jobs.cancelRebuildAnalysis(bookId);
    }
    return EMPTY_REBUILD(bookId);
  },

  async resumeRebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    if (window.electronAPI?.jobs?.resumeRebuildAnalysis) {
      return window.electronAPI.jobs.resumeRebuildAnalysis(bookId);
    }
    return EMPTY_REBUILD(bookId);
  },

  async getRebuildProgress(bookId: string): Promise<RebuildProgressEvent> {
    if (window.electronAPI?.jobs?.getRebuildProgress) {
      return window.electronAPI.jobs.getRebuildProgress(bookId);
    }
    return EMPTY_REBUILD(bookId);
  },

  onRebuildProgress(cb: (ev: RebuildProgressEvent) => void): () => void {
    if (window.electronAPI?.jobs?.onRebuildProgress) {
      return window.electronAPI.jobs.onRebuildProgress(cb);
    }
    return () => {};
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
