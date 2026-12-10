import crypto from 'crypto';
import fs from 'fs';
import type Database from 'better-sqlite3';
import type {
  BookScanChapterProgress,
  BookScanProgress,
  CanonConflict,
  EntityRecord,
  JobQueueSnapshot,
  JobStatus,
  JobSummary,
  ProjectDeltaPayload,
  ProviderErrorKind,
  QueuePauseReason,
  RebuildProgressEvent,
  RelationshipCategory,
  RelationshipEdge,
  RoleAssignment,
  ScanMode,
  SceneTimeMode,
  SceneTimeSuggestion,
  SpellGrammarSettings,
  SpellingIssue,
  SuggestedEntity,
  SyncParagraphsPayload,
  WorldEventBeat,
} from '../../../src/types/studio';
import {
  diffAndSyncSceneParagraphs,
  getIssuesFromDb,
  getPrecisionFeedbackFromDb,
  getSuggestedEntitiesFromDb,
  openBookDatabase,
  type SqliteBookRepository,
} from '../db';
import { classifySceneTime } from '../pipeline/classifySceneTime';
import { embedChangedParagraphs } from '../pipeline/embeddings';
import { extractAndPersistParagraph } from '../pipeline/extractParagraph';
import { generateCrossBookCandidates } from '../pipeline/seriesContinuity';
import { generateChapterAndBookSummaries } from '../pipeline/summaries';
import { runContradictionDetectionPipeline } from '../pipeline/verifyContradiction';
import type { StructuredLogger } from '../logging/logger';
import {
  ProviderClassifiedError,
  classifyProviderError,
} from '../providers/errors';
import {
  DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
  formatReadableErrorReason,
} from '../providers/timeouts';
import type { LLMProvider } from '../providers/types';
import { ExtractionWarmupManager } from '../providers/warmup';
import { checkAndPersistParagraphWritingIssues } from '../writing/checkParagraph';
import type { LocalLanguageToolManager } from '../writing/languageTool';

export interface AnalyzeJobPayload {
  sceneId: string;
  paragraphId: string;
  paragraphIdx: number;
  textHash: string;
  startedAt?: string;
  error?: string;
  errorKind?: ProviderErrorKind;
  errorReason?: string;
}

function makeWordPreview(text: string | undefined | null, maxWords = 6): string | undefined {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  const words = clean.split(' ');
  if (words.length <= maxWords) return clean;
  return `${words.slice(0, maxWords).join(' ')}…`;
}

interface RawJobRow {
  id: string;
  type: string;
  payload: string;
  status: JobStatus;
  priority: number;
  attempts: number;
  created_at: string;
}

export type AnalyzeParagraphHandler = (params: {
  db: Database.Database;
  bookId: string;
  jobId: string;
  payload: AnalyzeJobPayload;
}) => Promise<void> | void;

interface BookScanControl {
  mode: ScanMode;
  reviewEntitiesBeforeChecks: boolean;
  pausedByUser: boolean;
  cancelled: boolean;
  phase: BookScanProgress['state'];
  issuesFound?: number;
  active: boolean;
}

export class JobQueue {
  private readonly repo: SqliteBookRepository;
  private readonly customAnalyzeHandler?: AnalyzeParagraphHandler;
  private readonly onStatusChanged?: (snapshot: JobQueueSnapshot) => void;
  private readonly onSceneTimeSuggestion?: (suggestion: SceneTimeSuggestion) => void;
  private readonly onSuggestedEntitiesChanged?: (payload: {
    bookId: string;
    suggested: SuggestedEntity[];
  }) => void;
  private readonly onIssuesChanged?: (payload: {
    bookId: string;
    issues: CanonConflict[];
  }) => void;
  private readonly onProjectDelta?: (delta: ProjectDeltaPayload) => void;
  private readonly onWritingIssuesChanged?: (payload: {
    bookId: string;
    sceneId: string;
    issues: SpellingIssue[];
  }) => void;
  private readonly onRebuildProgress?: (ev: RebuildProgressEvent) => void;
  private readonly onScanProgress?: (ev: BookScanProgress) => void;
  private readonly onMeasuredTokensPerSec?: (tokensPerSec: number) => void;
  private readonly logger?: StructuredLogger | null;
  private readonly languageTool?: LocalLanguageToolManager | null;
  private readonly getSpellGrammarSettings?: () => SpellGrammarSettings;
  private readonly getExtractionProvider?: () => {
    provider: LLMProvider;
    model: string;
    roleConfig?: RoleAssignment;
  } | null;
  private readonly getVerificationProvider?: () => {
    provider: LLMProvider;
    model: string;
    roleConfig?: RoleAssignment;
  } | null;
  private readonly getEmbeddingsProvider?: () => {
    provider: LLMProvider;
    model: string;
    roleConfig?: RoleAssignment;
  } | null;
  private readonly getContradictionThreshold?: () => number;
  private readonly chapterIdleDelayMs: number;
  private readonly probeIntervalMs: number;
  private readonly retryBackoffBaseMs: number;
  private readonly warmupManager: ExtractionWarmupManager;
  private readonly chapterTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly runningLoops = new Map<string, Promise<void>>();
  private readonly cancelledJobIds = new Set<string>();
  private readonly trackedBooks = new Set<string>();
  private readonly rebuildActiveBooks = new Set<string>();
  private readonly rebuildCancelledBooks = new Set<string>();
  private readonly scanStateByBook = new Map<string, BookScanControl>();
  private readonly pausedByBook = new Map<
    string,
    { reason: QueuePauseReason; message: string }
  >();
  private readonly manuallyPausedBooks = new Set<string>();
  private readonly consecutiveTimeouts = new Map<string, number>();
  private readonly retrySleepCancels = new Map<string, () => void>();
  private unreachableProbeTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(params: {
    repo: SqliteBookRepository;
    analyzeHandler?: AnalyzeParagraphHandler;
    onStatusChanged?: (snapshot: JobQueueSnapshot) => void;
    onSceneTimeSuggestion?: (suggestion: SceneTimeSuggestion) => void;
    onSuggestedEntitiesChanged?: (payload: {
      bookId: string;
      suggested: SuggestedEntity[];
    }) => void;
    onIssuesChanged?: (payload: {
      bookId: string;
      issues: CanonConflict[];
    }) => void;
    onProjectDelta?: (delta: ProjectDeltaPayload) => void;
    onWritingIssuesChanged?: (payload: {
      bookId: string;
      sceneId: string;
      issues: SpellingIssue[];
    }) => void;
    onRebuildProgress?: (ev: RebuildProgressEvent) => void;
    onScanProgress?: (ev: BookScanProgress) => void;
    onMeasuredTokensPerSec?: (tokensPerSec: number) => void;
    logger?: StructuredLogger | null;
    languageTool?: LocalLanguageToolManager | null;
    getSpellGrammarSettings?: () => SpellGrammarSettings;
    getExtractionProvider?: () => {
      provider: LLMProvider;
      model: string;
      roleConfig?: RoleAssignment;
    } | null;
    getVerificationProvider?: () => {
      provider: LLMProvider;
      model: string;
      roleConfig?: RoleAssignment;
    } | null;
    getEmbeddingsProvider?: () => {
      provider: LLMProvider;
      model: string;
      roleConfig?: RoleAssignment;
    } | null;
    getContradictionThreshold?: () => number;
    warmupManager?: ExtractionWarmupManager;
    chapterIdleDelayMs?: number;
    probeIntervalMs?: number;
    retryBackoffBaseMs?: number;
  }) {
    this.repo = params.repo;
    this.customAnalyzeHandler = params.analyzeHandler;
    this.onStatusChanged = params.onStatusChanged;
    this.onSceneTimeSuggestion = params.onSceneTimeSuggestion;
    this.onSuggestedEntitiesChanged = params.onSuggestedEntitiesChanged;
    this.onIssuesChanged = params.onIssuesChanged;
    this.onProjectDelta = params.onProjectDelta;
    this.onWritingIssuesChanged = params.onWritingIssuesChanged;
    this.onRebuildProgress = params.onRebuildProgress;
    this.onScanProgress = params.onScanProgress;
    this.onMeasuredTokensPerSec = params.onMeasuredTokensPerSec;
    this.logger = params.logger;
    this.languageTool = params.languageTool;
    this.getSpellGrammarSettings = params.getSpellGrammarSettings;
    this.getExtractionProvider = params.getExtractionProvider;
    this.getVerificationProvider = params.getVerificationProvider;
    this.getEmbeddingsProvider = params.getEmbeddingsProvider;
    this.getContradictionThreshold = params.getContradictionThreshold;
    this.warmupManager = params.warmupManager ?? new ExtractionWarmupManager();
    this.chapterIdleDelayMs = params.chapterIdleDelayMs ?? 30_000;
    this.probeIntervalMs = params.probeIntervalMs ?? 15_000;
    this.retryBackoffBaseMs = params.retryBackoffBaseMs ?? 1000;
  }

  private withDb<T>(bookId: string, fn: (db: Database.Database) => T): T {
    const db = openBookDatabase(this.repo.bookFilePath(bookId));
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  private async withDbAsync<T>(
    bookId: string,
    fn: (db: Database.Database) => Promise<T>
  ): Promise<T> {
    const db = openBookDatabase(this.repo.bookFilePath(bookId));
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  }

  private toJobSummary(
    row: RawJobRow,
    sceneById?: Map<string, { chapterNumber: number; title: string }>,
    paraById?: Map<string, { text: string; sceneId: string; idx: number }>
  ): JobSummary {
    let parsed: Partial<AnalyzeJobPayload> = {};
    try {
      parsed = JSON.parse(row.payload || '{}');
    } catch {
      parsed = {};
    }
    const para = parsed.paragraphId ? paraById?.get(parsed.paragraphId) : undefined;
    const resolvedSceneId = parsed.sceneId || para?.sceneId;
    const sc = resolvedSceneId ? sceneById?.get(resolvedSceneId) : undefined;
    const errorReason =
      row.status === 'failed' || parsed.error || parsed.errorKind
        ? parsed.errorReason ||
          formatReadableErrorReason(parsed.errorKind, parsed.error)
        : undefined;

    return {
      id: row.id,
      type: row.type,
      sceneId: resolvedSceneId,
      sceneTitle: sc?.title,
      chapterNumber: sc?.chapterNumber,
      paragraphId: parsed.paragraphId,
      paragraphIdx: parsed.paragraphIdx ?? para?.idx,
      textPreview: makeWordPreview(para?.text, 6),
      status: row.status,
      priority: row.priority,
      attempts: row.attempts,
      maxAttempts: parsed.errorKind === 'timeout' ? 4 : 2,
      error: parsed.error,
      errorReason,
      startedAt: parsed.startedAt,
      createdAt: row.created_at,
    };
  }

  getStatusSnapshot(bookId: string): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    const extractionPair = this.getExtractionProvider?.() || null;
    if (!fs.existsSync(filePath)) {
      return {
        bookId,
        pendingCount: 0,
        runningCount: 0,
        failedCount: 0,
        completedCount: 0,
        activeModel: extractionPair?.model || '',
        activeProviderId: extractionPair?.provider.id || '',
        activeProviderName: extractionPair?.provider.name || '',
        tokensPerSec: extractionPair
          ? this.warmupManager.getTokensPerSec(
              extractionPair.provider.id,
              extractionPair.model
            )
          : null,
        warmupState: this.warmupManager.getStatus(),
        consecutiveTimeouts: this.consecutiveTimeouts.get(bookId) ?? 0,
        jobs: [],
      };
    }

    return this.withDb(bookId, (db) => this.readSnapshotFromDb(db, bookId));
  }

  private readSnapshotFromDb(
    db: Database.Database,
    bookId: string
  ): JobQueueSnapshot {
    const counts = db
      .prepare(
        `SELECT
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingCount,
          SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS runningCount,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completedCount
         FROM jobs`
      )
      .get() as {
      pendingCount: number | null;
      runningCount: number | null;
      failedCount: number | null;
      completedCount: number | null;
    };

    const recentRows = db
      .prepare(
        `SELECT id, type, payload, status, priority, attempts, created_at
         FROM jobs
         WHERE status != 'cancelled'
         ORDER BY
           CASE status
             WHEN 'running' THEN 0
             WHEN 'pending' THEN 1
             WHEN 'failed' THEN 2
             ELSE 3
           END ASC,
           priority DESC,
           created_at DESC
         LIMIT 30`
      )
      .all() as RawJobRow[];

    const sceneById = new Map<string, { chapterNumber: number; title: string }>();
    const paraById = new Map<string, { text: string; sceneId: string; idx: number }>();

    if (recentRows.length > 0) {
      const pIds = new Set<string>();
      const sIds = new Set<string>();
      for (const r of recentRows) {
        try {
          const p = JSON.parse(r.payload || '{}') as Partial<AnalyzeJobPayload>;
          if (p.paragraphId) pIds.add(p.paragraphId);
          if (p.sceneId) sIds.add(p.sceneId);
        } catch {
          // Ignore malformed row payload
        }
      }
      if (pIds.size > 0) {
        const placeholders = Array.from(pIds).map(() => '?').join(',');
        const pRows = db
          .prepare(
            `SELECT id, scene_id AS sceneId, idx, text FROM paragraphs WHERE id IN (${placeholders})`
          )
          .all(...Array.from(pIds)) as Array<{
          id: string;
          sceneId: string;
          idx: number;
          text: string;
        }>;
        for (const pr of pRows) {
          paraById.set(pr.id, { text: pr.text, sceneId: pr.sceneId, idx: pr.idx });
          if (pr.sceneId) sIds.add(pr.sceneId);
        }
      }
      if (sIds.size > 0) {
        const placeholders = Array.from(sIds).map(() => '?').join(',');
        const sRows = db
          .prepare(
            `SELECT id, chapter_number AS chapterNumber, title FROM scenes WHERE id IN (${placeholders})`
          )
          .all(...Array.from(sIds)) as Array<{
          id: string;
          chapterNumber: number;
          title: string;
        }>;
        for (const sr of sRows) {
          sceneById.set(sr.id, {
            chapterNumber: sr.chapterNumber,
            title: sr.title,
          });
        }
      }
    }

    const pause = this.pausedByBook.get(bookId);
    const extractionPair = this.getExtractionProvider?.() || null;
    const warm = extractionPair
      ? this.warmupManager.syncAssignment(
          extractionPair.provider.id,
          extractionPair.model
        )
      : this.warmupManager.getStatus();

    return {
      bookId,
      pendingCount: counts.pendingCount || 0,
      runningCount: counts.runningCount || 0,
      failedCount: counts.failedCount || 0,
      completedCount: counts.completedCount || 0,
      pausedReason: pause?.reason ?? null,
      pausedMessage: pause?.message ?? null,
      activeModel: extractionPair?.model || '',
      activeProviderId: extractionPair?.provider.id || '',
      activeProviderName: extractionPair?.provider.name || '',
      tokensPerSec: extractionPair
        ? this.warmupManager.getTokensPerSec(
            extractionPair.provider.id,
            extractionPair.model
          ) ?? warm.tokensPerSec ?? null
        : null,
      warmupState: warm,
      consecutiveTimeouts: this.consecutiveTimeouts.get(bookId) ?? 0,
      jobs: recentRows.map((r) => this.toJobSummary(r, sceneById, paraById)),
    };
  }

  private emitSnapshot(bookId: string): JobQueueSnapshot {
    this.trackedBooks.add(bookId);
    const snapshot = this.getStatusSnapshot(bookId);
    this.onStatusChanged?.(snapshot);
    return snapshot;
  }

  private enqueueParagraphJobsTx(
    db: Database.Database,
    sceneId: string,
    items: Array<{ pid: string; idx: number; textHash: string }>,
    activePid?: string | null,
    removedIds: string[] = [],
    forceNew = false
  ): void {
    const activeRows = db
      .prepare(
        `SELECT id, payload, status, priority FROM jobs
         WHERE type = 'analyze_paragraph' AND status IN ('pending', 'running')`
      )
      .all() as Array<{
      id: string;
      payload: string;
      status: JobStatus;
      priority: number;
    }>;

    const cancelStmt = db.prepare(
      `UPDATE jobs SET status = 'cancelled' WHERE id = ?`
    );
    const updatePriorityStmt = db.prepare(
      `UPDATE jobs SET priority = ?, payload = ? WHERE id = ?`
    );
    const insertStmt = db.prepare(`
      INSERT INTO jobs (id, type, payload, status, priority, attempts, created_at)
      VALUES (@id, 'analyze_paragraph', @payload, 'pending', @priority, 0, @created_at)
    `);

    const removedSet = new Set(removedIds);
    const pendingByPid = new Map<
      string,
      { id: string; payload: AnalyzeJobPayload; priority: number }
    >();

    for (const row of activeRows) {
      let payload: AnalyzeJobPayload;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (removedSet.has(payload.paragraphId)) {
        cancelStmt.run(row.id);
        if (row.status === 'running') this.cancelledJobIds.add(row.id);
        continue;
      }
      if (row.status === 'pending') {
        pendingByPid.set(payload.paragraphId, {
          id: row.id,
          payload,
          priority: row.priority,
        });
      }
    }

    for (const item of items) {
      const priority = item.pid === activePid ? 10 : 1;
      let alreadyRunningSameHash = false;

      // Cancel running jobs with stale hash for this paragraph
      for (const row of activeRows) {
        if (row.status !== 'running') continue;
        try {
          const p = JSON.parse(row.payload) as AnalyzeJobPayload;
          if (p.paragraphId === item.pid) {
            if (forceNew || p.textHash !== item.textHash) {
              cancelStmt.run(row.id);
              this.cancelledJobIds.add(row.id);
            } else {
              alreadyRunningSameHash = true;
            }
          }
        } catch {
          // Ignore malformed payload
        }
      }

      if (alreadyRunningSameHash) {
        continue;
      }

      const existingPending = pendingByPid.get(item.pid);
      if (existingPending) {
        if (!forceNew && existingPending.payload.textHash === item.textHash) {
          // Coalesce duplicate pending job, keeping highest priority
          const mergedPriority = Math.max(existingPending.priority, priority);
          const mergedPayload: AnalyzeJobPayload = {
            ...existingPending.payload,
            paragraphIdx: item.idx,
          };
          updatePriorityStmt.run(
            mergedPriority,
            JSON.stringify(mergedPayload),
            existingPending.id
          );
          continue;
        }
        // Paragraph changed again: cancel stale pending job before enqueueing latest
        cancelStmt.run(existingPending.id);
      }

      const payload: AnalyzeJobPayload = {
        sceneId,
        paragraphId: item.pid,
        paragraphIdx: item.idx,
        textHash: item.textHash,
      };
      insertStmt.run({
        id: `job_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`,
        payload: JSON.stringify(payload),
        priority,
        created_at: new Date().toISOString(),
      });
    }
  }

  /**
   * Diffs incoming paragraphs for a scene, cascades deletions, and enqueues
   * `analyze_paragraph` jobs only for new or changed paragraphs.
   */
  syncParagraphs(payload: SyncParagraphsPayload): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(payload.bookId);
    if (!fs.existsSync(filePath)) {
      return this.getStatusSnapshot(payload.bookId);
    }

    let changedOrRemoved = false;
    let sceneChapterId: string | null = null;
    this.withDb(payload.bookId, (db) => {
      const tx = db.transaction(() => {
        const scRow = db
          .prepare('SELECT chapter_id FROM scenes WHERE id = ?')
          .get(payload.sceneId) as { chapter_id: string | null } | undefined;
        if (!scRow) return;
        sceneChapterId = scRow.chapter_id ?? null;

        const diff = diffAndSyncSceneParagraphs(
          db,
          payload.sceneId,
          payload.paragraphs
        );
        changedOrRemoved = diff.changed.length > 0 || diff.removedIds.length > 0;
        this.enqueueParagraphJobsTx(
          db,
          payload.sceneId,
          diff.changed,
          payload.activePid,
          diff.removedIds
        );
      });
      tx();
    });

    if (changedOrRemoved && sceneChapterId && this.getExtractionProvider) {
      this.scheduleChapterSummary(payload.bookId, sceneChapterId);
    }

    if (changedOrRemoved && this.onIssuesChanged) {
      const issues = this.withDb(payload.bookId, (db) => getIssuesFromDb(db));
      this.onIssuesChanged({ bookId: payload.bookId, issues });
    }

    const snapshot = this.emitSnapshot(payload.bookId);
    this.ensureRunning(payload.bookId);
    return snapshot;
  }

  rescanChapter(bookId: string, chapterNumber: number): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.withDb(bookId, (db) => {
      const tx = db.transaction(() => {
        const rows = db
          .prepare(
            `SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             WHERE s.chapter_number = ?
             ORDER BY s.sequence_index ASC, p.idx ASC`
          )
          .all(chapterNumber) as Array<{
          pid: string;
          sceneId: string;
          idx: number;
          textHash: string;
        }>;

        const byScene = new Map<
          string,
          Array<{ pid: string; idx: number; textHash: string }>
        >();
        for (const r of rows) {
          db.prepare("UPDATE paragraphs SET status = 'pending' WHERE id = ?").run(
            r.pid
          );
          const list = byScene.get(r.sceneId) || [];
          list.push({ pid: r.pid, idx: r.idx, textHash: r.textHash });
          byScene.set(r.sceneId, list);
        }

        for (const [sceneId, items] of byScene.entries()) {
          this.enqueueParagraphJobsTx(db, sceneId, items, null, [], true);
        }
      });
      tx();
    });

    const snapshot = this.emitSnapshot(bookId);
    this.ensureRunning(bookId);
    return snapshot;
  }

  rescanBook(bookId: string): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.withDb(bookId, (db) => {
      const tx = db.transaction(() => {
        const rows = db
          .prepare(
            `SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             ORDER BY s.sequence_index ASC, p.idx ASC`
          )
          .all() as Array<{
          pid: string;
          sceneId: string;
          idx: number;
          textHash: string;
        }>;

        const byScene = new Map<
          string,
          Array<{ pid: string; idx: number; textHash: string }>
        >();
        for (const r of rows) {
          db.prepare("UPDATE paragraphs SET status = 'pending' WHERE id = ?").run(
            r.pid
          );
          const list = byScene.get(r.sceneId) || [];
          list.push({ pid: r.pid, idx: r.idx, textHash: r.textHash });
          byScene.set(r.sceneId, list);
        }

        for (const [sceneId, items] of byScene.entries()) {
          this.enqueueParagraphJobsTx(db, sceneId, items, null, [], true);
        }
      });
      tx();
    });

    const snapshot = this.emitSnapshot(bookId);
    this.ensureRunning(bookId);
    return snapshot;
  }

  getRebuildProgress(bookId: string): RebuildProgressEvent {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) {
      return {
        bookId,
        state: 'idle',
        totalParagraphs: 0,
        completedParagraphs: 0,
        remainingParagraphs: 0,
        failedParagraphs: 0,
        percent: 0,
        message: 'Book database not found.',
      };
    }

    const stats = this.withDb(bookId, (db) => {
      const pStats = db
        .prepare(
          `SELECT
            COUNT(*) AS totalParagraphs,
            SUM(CASE WHEN analyzed_hash IS NOT NULL AND analyzed_hash = text_hash THEN 1 ELSE 0 END) AS completedParagraphs
           FROM paragraphs`
        )
        .get() as {
        totalParagraphs: number;
        completedParagraphs: number | null;
      };
      const jStats = db
        .prepare(
          `SELECT
            SUM(CASE WHEN status IN ('pending','running') THEN 1 ELSE 0 END) AS pendingJobs,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedJobs
           FROM jobs WHERE type = 'analyze_paragraph'`
        )
        .get() as { pendingJobs: number | null; failedJobs: number | null };

      return {
        totalParagraphs: pStats.totalParagraphs || 0,
        completedParagraphs: pStats.completedParagraphs || 0,
        pendingJobs: jStats.pendingJobs || 0,
        failedParagraphs: jStats.failedJobs || 0,
      };
    });

    const remainingParagraphs = Math.max(
      0,
      stats.totalParagraphs - stats.completedParagraphs
    );
    const percent =
      stats.totalParagraphs > 0
        ? Math.round((stats.completedParagraphs / stats.totalParagraphs) * 100)
        : 100;

    const pause = this.pausedByBook.get(bookId);
    let state: RebuildProgressEvent['state'] = 'idle';
    let message = 'Analysis up to date.';

    if (this.rebuildCancelledBooks.has(bookId) && remainingParagraphs > 0) {
      state = 'cancelled';
      message = `Cancelled (${stats.completedParagraphs}/${stats.totalParagraphs} paragraphs). Resume anytime.`;
    } else if (pause && remainingParagraphs > 0) {
      state = 'paused';
      message = `${pause.message} (${stats.completedParagraphs}/${stats.totalParagraphs})`;
    } else if (this.rebuildActiveBooks.has(bookId)) {
      if (remainingParagraphs === 0 && stats.pendingJobs === 0) {
        state = 'done';
        message = 'Rebuild analysis complete.';
      } else {
        state = 'running';
        message = `Rebuilding analysis (${stats.completedParagraphs}/${stats.totalParagraphs} paragraphs)…`;
      }
    } else if (stats.failedParagraphs > 0 && stats.pendingJobs === 0) {
      state = 'error';
      message = `${stats.failedParagraphs} paragraph(s) failed during rebuild.`;
    } else if (stats.pendingJobs > 0 && remainingParagraphs > 0) {
      state = 'paused';
      message = `Resumable (${stats.completedParagraphs}/${stats.totalParagraphs} paragraphs complete).`;
    }

    return {
      bookId,
      state,
      totalParagraphs: stats.totalParagraphs,
      completedParagraphs: stats.completedParagraphs,
      remainingParagraphs,
      failedParagraphs: stats.failedParagraphs,
      percent,
      message,
    };
  }

  private emitRebuildProgress(bookId: string): RebuildProgressEvent {
    const ev = this.getRebuildProgress(bookId);
    this.onRebuildProgress?.(ev);
    return ev;
  }

  getBookScanProgress(bookId: string): BookScanProgress {
    const ctrl = this.scanStateByBook.get(bookId);
    const mode: ScanMode = ctrl?.mode ?? 'full';
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) {
      return {
        bookId,
        mode,
        state: 'idle',
        totalParagraphs: 0,
        completedParagraphs: 0,
        percent: 0,
        chapters: [],
        unreviewedEntityCount: 0,
      };
    }

    const dbData = this.withDb(bookId, (db) => {
      const chRows = db
        .prepare(
          `SELECT
             c.id AS chapterId,
             c.chapter_number AS chapterNumber,
             c.title AS title,
             COUNT(p.id) AS totalParagraphs,
             COALESCE(SUM(CASE WHEN p.analyzed_hash IS NOT NULL AND p.analyzed_hash = p.text_hash THEN 1 ELSE 0 END), 0) AS completedParagraphs
           FROM chapters c
           LEFT JOIN scenes s ON s.chapter_id = c.id
           LEFT JOIN paragraphs p ON p.scene_id = s.id
           GROUP BY c.id
           ORDER BY c.sort_order ASC, c.chapter_number ASC`
        )
        .all() as Array<{
        chapterId: string;
        chapterNumber: number;
        title: string;
        totalParagraphs: number;
        completedParagraphs: number;
      }>;

      const jStats = db
        .prepare(
          `SELECT COUNT(*) AS pendingJobs
           FROM jobs
           WHERE type = 'analyze_paragraph' AND status IN ('pending','running')`
        )
        .get() as { pendingJobs: number };

      const eStats = db
        .prepare(
          `SELECT COUNT(*) AS unreviewedEntityCount
           FROM entities
           WHERE status = 'suggested'`
        )
        .get() as { unreviewedEntityCount: number };

      return {
        chRows,
        pendingJobs: jStats.pendingJobs || 0,
        unreviewedEntityCount: eStats.unreviewedEntityCount || 0,
      };
    });

    const totalParagraphs = dbData.chRows.reduce(
      (acc, r) => acc + Number(r.totalParagraphs || 0),
      0
    );
    const completedParagraphs = dbData.chRows.reduce(
      (acc, r) => acc + Number(r.completedParagraphs || 0),
      0
    );
    const remaining = Math.max(0, totalParagraphs - completedParagraphs);
    const percent =
      totalParagraphs > 0
        ? Math.min(100, Math.round((completedParagraphs / totalParagraphs) * 100))
        : 100;

    const pause = this.pausedByBook.get(bookId);
    let state: BookScanProgress['state'] = 'idle';
    let pausedReason: BookScanProgress['pausedReason'] = null;
    let pausedMessage: string | null = null;

    if (ctrl?.cancelled) {
      state = 'cancelled';
    } else if (ctrl?.pausedByUser) {
      state = 'paused';
      pausedReason = 'user';
      pausedMessage = 'Paused by writer';
    } else if (pause && (remaining > 0 || dbData.pendingJobs > 0)) {
      state = 'paused';
      pausedReason = pause.reason;
      pausedMessage = pause.message;
    } else if (ctrl?.phase === 'entity-review') {
      state = 'entity-review';
    } else if (ctrl?.phase === 'checking-continuity') {
      state = 'checking-continuity';
    } else if (ctrl?.phase === 'done') {
      state = 'done';
    } else if (ctrl?.phase === 'error') {
      state = 'error';
    } else if (ctrl?.active || this.runningLoops.has(bookId) || dbData.pendingJobs > 0) {
      state = 'scanning';
    }

    let foundRunningChapter = false;
    const chapters: BookScanChapterProgress[] = dbData.chRows.map((ch) => {
      const total = Number(ch.totalParagraphs || 0);
      const done = Number(ch.completedParagraphs || 0);
      let status: BookScanChapterProgress['status'] = 'pending';
      if (total > 0 && done >= total) {
        status = 'done';
      } else if (state === 'scanning' && !foundRunningChapter && done < total) {
        status = 'running';
        foundRunningChapter = true;
      }
      return {
        chapterId: ch.chapterId,
        chapterNumber: Number(ch.chapterNumber),
        title: ch.title,
        totalParagraphs: total,
        completedParagraphs: done,
        status,
      };
    });

    return {
      bookId,
      mode,
      state,
      totalParagraphs,
      completedParagraphs,
      percent,
      pausedReason,
      pausedMessage,
      chapters,
      unreviewedEntityCount: dbData.unreviewedEntityCount,
      issuesFound: ctrl?.issuesFound,
    };
  }

  private emitScanProgress(bookId: string): BookScanProgress {
    const ev = this.getBookScanProgress(bookId);
    this.onScanProgress?.(ev);
    return ev;
  }

  async startBookScan(
    bookId: string,
    mode: ScanMode,
    opts?: { reviewEntitiesBeforeChecks?: boolean }
  ): Promise<BookScanProgress> {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getBookScanProgress(bookId);

    const reviewEntitiesBeforeChecks = opts?.reviewEntitiesBeforeChecks ?? true;
    this.trackedBooks.add(bookId);

    // Stop any running loop cleanly before resetting scan state
    const prevCtrl = this.scanStateByBook.get(bookId);
    if (prevCtrl) {
      prevCtrl.cancelled = true;
      prevCtrl.active = false;
    }
    await this.waitUntilIdle(bookId);

    this.pausedByBook.delete(bookId);
    this.rebuildCancelledBooks.delete(bookId);

    this.scanStateByBook.set(bookId, {
      mode,
      reviewEntitiesBeforeChecks,
      pausedByUser: false,
      cancelled: false,
      phase: 'scanning',
      active: true,
    });

    const totalParagraphs = this.withDb(bookId, (db) => {
      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE paragraphs SET analyzed_hash = NULL, status = 'pending'`
        ).run();
        db.prepare(
          `DELETE FROM jobs WHERE type = 'analyze_paragraph' AND status IN ('pending','running','cancelled','failed')`
        ).run();

        const rows = db
          .prepare(
            `SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             ORDER BY s.sequence_index ASC, p.idx ASC`
          )
          .all() as Array<{
          pid: string;
          sceneId: string;
          idx: number;
          textHash: string;
        }>;

        const byScene = new Map<
          string,
          Array<{ pid: string; idx: number; textHash: string }>
        >();
        for (const r of rows) {
          const list = byScene.get(r.sceneId) || [];
          list.push({ pid: r.pid, idx: r.idx, textHash: r.textHash });
          byScene.set(r.sceneId, list);
        }

        for (const [sceneId, items] of byScene.entries()) {
          this.enqueueParagraphJobsTx(db, sceneId, items, null, [], true);
        }
        return rows.length;
      });
      return tx();
    });

    this.emitSnapshot(bookId);
    if (totalParagraphs === 0) {
      return await this.handleBookScanJobsDrained(bookId);
    }

    const ev = this.emitScanProgress(bookId);
    this.ensureRunning(bookId);
    return ev;
  }

  pauseBookScan(bookId: string): BookScanProgress {
    const ctrl = this.scanStateByBook.get(bookId);
    if (ctrl) {
      ctrl.pausedByUser = true;
      ctrl.phase = 'paused';
      ctrl.active = false;
    } else {
      this.scanStateByBook.set(bookId, {
        mode: 'full',
        reviewEntitiesBeforeChecks: true,
        pausedByUser: true,
        cancelled: false,
        phase: 'paused',
        active: false,
      });
    }
    this.emitSnapshot(bookId);
    return this.emitScanProgress(bookId);
  }

  resumeBookScan(bookId: string): BookScanProgress {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getBookScanProgress(bookId);

    const prev = this.scanStateByBook.get(bookId);
    const mode: ScanMode = prev?.mode ?? 'full';
    const reviewEntitiesBeforeChecks = prev?.reviewEntitiesBeforeChecks ?? true;

    this.pausedByBook.delete(bookId);
    this.rebuildCancelledBooks.delete(bookId);

    this.scanStateByBook.set(bookId, {
      mode,
      reviewEntitiesBeforeChecks,
      pausedByUser: false,
      cancelled: false,
      phase: 'scanning',
      active: true,
    });

    this.withDb(bookId, (db) => {
      db.prepare(
        `UPDATE jobs SET status = 'pending' WHERE type = 'analyze_paragraph' AND status IN ('running','cancelled')`
      ).run();
    });
    this.enqueueUnanalyzedParagraphs(bookId);

    this.emitSnapshot(bookId);
    const ev = this.emitScanProgress(bookId);
    this.ensureRunning(bookId);
    return ev;
  }

  async cancelBookScan(bookId: string): Promise<BookScanProgress> {
    const ctrl = this.scanStateByBook.get(bookId);
    if (ctrl) {
      ctrl.cancelled = true;
      ctrl.pausedByUser = false;
      ctrl.phase = 'cancelled';
      ctrl.active = false;
    } else {
      this.scanStateByBook.set(bookId, {
        mode: 'full',
        reviewEntitiesBeforeChecks: true,
        pausedByUser: false,
        cancelled: true,
        phase: 'cancelled',
        active: false,
      });
    }

    await this.waitUntilIdle(bookId);
    this.withDb(bookId, (db) => {
      db.prepare(
        `UPDATE jobs SET status = 'cancelled' WHERE type = 'analyze_paragraph' AND status IN ('pending','running')`
      ).run();
    });
    this.pausedByBook.delete(bookId);
    this.emitSnapshot(bookId);
    return this.emitScanProgress(bookId);
  }

  private async handleBookScanJobsDrained(
    bookId: string
  ): Promise<BookScanProgress> {
    const ctrl = this.scanStateByBook.get(bookId);
    if (!ctrl || ctrl.pausedByUser || ctrl.cancelled) {
      return this.emitScanProgress(bookId);
    }

    const unreviewedCount = this.withDb(bookId, (db) => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM entities WHERE status = 'suggested'`
        )
        .get() as { cnt: number };
      return Number(row?.cnt || 0);
    });

    if (ctrl.reviewEntitiesBeforeChecks && unreviewedCount > 0) {
      ctrl.phase = 'entity-review';
      ctrl.active = false;
      return this.emitScanProgress(bookId);
    }

    return await this.finishEntityReview(bookId);
  }

  private async runContinuityForBookDb(
    bookId: string,
    db: Database.Database
  ) {
    const verificationPair = this.getVerificationProvider?.() || null;
    const registry = this.repo.getAttributeRegistry();
    const baseThreshold = this.getContradictionThreshold?.() ?? 0.8;
    const feedback = getPrecisionFeedbackFromDb(db, baseThreshold);
    const totalReviews =
      feedback.acceptedCount +
      feedback.ignoredCount +
      feedback.intentionalCount;
    const confidenceThreshold =
      totalReviews >= 3 ? feedback.tunedThreshold : baseThreshold;

    const seriesMatch = this.repo.getSeriesForBook(bookId);
    const crossBookCandidates = seriesMatch
      ? generateCrossBookCandidates({
          currentBookId: bookId,
          currentBookDb: db,
          series: seriesMatch.series,
          bookFilePath: (bid) => this.repo.bookFilePath(bid),
          registry,
        })
      : [];

    return await runContradictionDetectionPipeline({
      db,
      verificationProvider: verificationPair?.provider ?? null,
      verificationModel: verificationPair?.model,
      confidenceThreshold,
      registry,
      crossBookCandidates,
    });
  }

  async finishEntityReview(bookId: string): Promise<BookScanProgress> {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getBookScanProgress(bookId);

    const prev = this.scanStateByBook.get(bookId);
    const ctrl: BookScanControl = prev ?? {
      mode: 'full',
      reviewEntitiesBeforeChecks: true,
      pausedByUser: false,
      cancelled: false,
      phase: 'checking-continuity',
      active: false,
    };
    ctrl.phase = 'checking-continuity';
    ctrl.active = false;
    this.scanStateByBook.set(bookId, ctrl);
    this.emitScanProgress(bookId);

    const contradictionRes = await this.withDbAsync(bookId, async (db) => {
      return await this.runContinuityForBookDb(bookId, db);
    });

    this.onIssuesChanged?.({
      bookId,
      issues: contradictionRes.issues,
    });

    if (this.onProjectDelta && contradictionRes.changedIssueIds.length > 0) {
      const deltaIssues = contradictionRes.issues.filter((i) =>
        contradictionRes.changedIssueIds.includes(i.id)
      );
      this.onProjectDelta({
        bookId,
        changedIds: {
          entities: [],
          facts: [],
          events: [],
          relationships: [],
          issues: contradictionRes.changedIssueIds,
        },
        removedIds: { events: [], relationships: [] },
        entities: {},
        events: [],
        relationships: [],
        issues: deltaIssues,
      });
    }

    ctrl.phase = 'done';
    ctrl.issuesFound = contradictionRes.issues.filter(
      (i) => i.status === 'contradiction' && !i.isMaybe
    ).length;
    return this.emitScanProgress(bookId);
  }

  private enqueueUnanalyzedParagraphs(bookId: string): void {
    this.withDb(bookId, (db) => {
      const tx = db.transaction(() => {
        const rows = db
          .prepare(
            `SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             WHERE p.analyzed_hash IS NULL OR p.analyzed_hash != p.text_hash
             ORDER BY s.sequence_index ASC, p.idx ASC`
          )
          .all() as Array<{
          pid: string;
          sceneId: string;
          idx: number;
          textHash: string;
        }>;

        const byScene = new Map<
          string,
          Array<{ pid: string; idx: number; textHash: string }>
        >();
        for (const r of rows) {
          const list = byScene.get(r.sceneId) || [];
          list.push({ pid: r.pid, idx: r.idx, textHash: r.textHash });
          byScene.set(r.sceneId, list);
        }

        for (const [sceneId, items] of byScene.entries()) {
          this.enqueueParagraphJobsTx(db, sceneId, items, null, [], true);
        }
      });
      tx();
    });
  }

  async startRebuildAnalysis(bookId: string): Promise<RebuildProgressEvent> {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getRebuildProgress(bookId);

    this.rebuildCancelledBooks.add(bookId);
    await this.waitUntilIdle(bookId);
    this.rebuildCancelledBooks.delete(bookId);
    this.pausedByBook.delete(bookId);

    const { totalParagraphs } = this.repo.wipeDerivedAnalysisData(bookId);
    this.onIssuesChanged?.({ bookId, issues: [] });
    this.onSuggestedEntitiesChanged?.({ bookId, suggested: [] });

    this.enqueueUnanalyzedParagraphs(bookId);
    this.rebuildActiveBooks.add(bookId);

    const ev = this.emitRebuildProgress(bookId);
    this.emitSnapshot(bookId);

    if (totalParagraphs > 0) {
      this.ensureRunning(bookId);
    } else {
      this.rebuildActiveBooks.delete(bookId);
    }
    return ev;
  }

  cancelRebuildAnalysis(bookId: string): RebuildProgressEvent {
    this.rebuildCancelledBooks.add(bookId);
    this.rebuildActiveBooks.delete(bookId);
    if (!this.runningLoops.has(bookId)) {
      this.withDb(bookId, (db) => {
        db.prepare(
          `UPDATE jobs SET status = 'pending' WHERE type = 'analyze_paragraph' AND status = 'running'`
        ).run();
      });
    }
    const ev = this.emitRebuildProgress(bookId);
    this.emitSnapshot(bookId);
    return ev;
  }

  resumeRebuildAnalysis(bookId: string): RebuildProgressEvent {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getRebuildProgress(bookId);

    this.rebuildCancelledBooks.delete(bookId);
    this.pausedByBook.delete(bookId);

    this.withDb(bookId, (db) => {
      db.prepare(
        `UPDATE jobs SET status = 'pending' WHERE type = 'analyze_paragraph' AND status = 'running'`
      ).run();
    });
    this.enqueueUnanalyzedParagraphs(bookId);
    this.rebuildActiveBooks.add(bookId);

    const ev = this.emitRebuildProgress(bookId);
    this.emitSnapshot(bookId);
    if (ev.remainingParagraphs > 0) {
      this.ensureRunning(bookId);
    } else {
      this.rebuildActiveBooks.delete(bookId);
    }
    return ev;
  }

  /**
   * Recovers any jobs left in `running` state after a crash and resumes processing.
   */
  resumeBookQueue(bookId: string): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.withDb(bookId, (db) => {
      db.prepare(
        `UPDATE jobs SET status = 'pending' WHERE status = 'running'`
      ).run();
    });

    const snapshot = this.emitSnapshot(bookId);
    if (snapshot.pendingCount > 0) {
      this.ensureRunning(bookId);
    }
    return snapshot;
  }

  ensureRunning(bookId: string): void {
    if (this.disposed) return;
    if (this.runningLoops.has(bookId)) return;

    const promise = this.processLoop(bookId).finally(() => {
      this.runningLoops.delete(bookId);
    });
    this.runningLoops.set(bookId, promise);
  }

  async waitUntilIdle(bookId: string): Promise<void> {
    while (this.runningLoops.has(bookId)) {
      await this.runningLoops.get(bookId);
    }
  }

  scheduleChapterSummary(bookId: string, chapterId: string): void {
    if (this.disposed) return;
    const key = `${bookId}::${chapterId}`;
    const prev = this.chapterTimers.get(key);
    if (prev) clearTimeout(prev);

    const timer = setTimeout(() => {
      this.chapterTimers.delete(key);
      this.summarizeChapterById(bookId, chapterId).catch(() => {});
    }, this.chapterIdleDelayMs);
    this.chapterTimers.set(key, timer);
  }

  async flushChapterSummary(bookId: string, chapterNumber: number): Promise<void> {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return;

    const chRow = this.withDb(bookId, (db) =>
      db
        .prepare('SELECT id FROM chapters WHERE chapter_number = ? LIMIT 1')
        .get(chapterNumber) as { id: string } | undefined
    );
    if (!chRow) return;

    const key = `${bookId}::${chRow.id}`;
    const prev = this.chapterTimers.get(key);
    if (prev) {
      clearTimeout(prev);
      this.chapterTimers.delete(key);
    }

    await this.summarizeChapterById(bookId, chRow.id);
  }

  async summarizeChapterById(bookId: string, chapterId: string): Promise<void> {
    if (this.disposed) return;
    const extractionPair = this.getExtractionProvider?.() || null;
    if (!extractionPair) return;
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return;

    await this.waitUntilIdle(bookId);
    await this.withDbAsync(bookId, async (db) => {
      await generateChapterAndBookSummaries({
        db,
        provider: extractionPair.provider,
        model: extractionPair.model,
        chapterId,
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.chapterTimers.values()) {
      clearTimeout(timer);
    }
    this.chapterTimers.clear();
    for (const cancel of this.retrySleepCancels.values()) {
      cancel();
    }
    this.retrySleepCancels.clear();
    if (this.unreachableProbeTimer) {
      clearInterval(this.unreachableProbeTimer);
      this.unreachableProbeTimer = null;
    }
  }

  private async sleepBackoff(bookId: string, ms: number): Promise<void> {
    if (ms <= 0 || this.disposed) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        this.retrySleepCancels.delete(bookId);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.retrySleepCancels.set(bookId, done);
    });
  }

  pauseQueue(bookId: string): JobQueueSnapshot {
    this.manuallyPausedBooks.add(bookId);
    this.pausedByBook.set(bookId, {
      reason: 'user-paused',
      message: 'Paused by user',
    });
    this.retrySleepCancels.get(bookId)?.();
    return this.emitSnapshot(bookId);
  }

  resumeQueue(bookId: string): JobQueueSnapshot {
    this.manuallyPausedBooks.delete(bookId);
    this.consecutiveTimeouts.set(bookId, 0);
    this.pausedByBook.delete(bookId);
    this.retrySleepCancels.get(bookId)?.();

    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.withDb(bookId, (db) => {
      db.prepare(`UPDATE jobs SET status = 'pending' WHERE status = 'running'`).run();
    });

    const snapshot = this.emitSnapshot(bookId);
    if (snapshot.pendingCount > 0) {
      this.ensureRunning(bookId);
    }
    return snapshot;
  }

  retryJob(bookId: string, jobId: string): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.manuallyPausedBooks.delete(bookId);
    this.consecutiveTimeouts.set(bookId, 0);
    this.pausedByBook.delete(bookId);

    this.withDb(bookId, (db) => {
      const row = db
        .prepare('SELECT payload FROM jobs WHERE id = ?')
        .get(jobId) as { payload: string } | undefined;
      if (!row) return;
      let parsed: Partial<AnalyzeJobPayload> = {};
      try {
        parsed = JSON.parse(row.payload || '{}');
      } catch {
        parsed = {};
      }
      delete parsed.error;
      delete parsed.errorKind;
      delete parsed.errorReason;
      delete parsed.startedAt;
      db.prepare(
        `UPDATE jobs SET status = 'pending', attempts = 0, payload = ? WHERE id = ?`
      ).run(JSON.stringify(parsed), jobId);
    });

    const snapshot = this.emitSnapshot(bookId);
    if (snapshot.pendingCount > 0) {
      this.ensureRunning(bookId);
    }
    return snapshot;
  }

  retryAllFailed(bookId: string): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.manuallyPausedBooks.delete(bookId);
    this.consecutiveTimeouts.set(bookId, 0);
    this.pausedByBook.delete(bookId);

    this.withDb(bookId, (db) => {
      const tx = db.transaction(() => {
        const failedRows = db
          .prepare(`SELECT id, payload FROM jobs WHERE status = 'failed'`)
          .all() as Array<{ id: string; payload: string }>;
        const upd = db.prepare(
          `UPDATE jobs SET status = 'pending', attempts = 0, payload = ? WHERE id = ?`
        );
        for (const r of failedRows) {
          let parsed: Partial<AnalyzeJobPayload> = {};
          try {
            parsed = JSON.parse(r.payload || '{}');
          } catch {
            parsed = {};
          }
          delete parsed.error;
          delete parsed.errorKind;
          delete parsed.errorReason;
          delete parsed.startedAt;
          upd.run(JSON.stringify(parsed), r.id);
        }
      });
      tx();
    });

    const snapshot = this.emitSnapshot(bookId);
    if (snapshot.pendingCount > 0) {
      this.ensureRunning(bookId);
    }
    return snapshot;
  }

  clearCompleted(bookId: string): JobQueueSnapshot {
    const filePath = this.repo.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return this.getStatusSnapshot(bookId);

    this.withDb(bookId, (db) => {
      db.prepare(`DELETE FROM jobs WHERE status IN ('completed', 'cancelled')`).run();
    });

    return this.emitSnapshot(bookId);
  }

  private ensureReachabilityProbe(): void {
    if (this.disposed || this.unreachableProbeTimer || this.probeIntervalMs <= 0) {
      return;
    }
    this.unreachableProbeTimer = setInterval(() => {
      void this.probeAndResumePausedBooks();
    }, this.probeIntervalMs);
  }

  private stopReachabilityProbeIfIdle(): void {
    const anyAutoResumable = Array.from(this.pausedByBook.values()).some(
      (p) => p.reason === 'model-unreachable' || p.reason === 'model-not-loaded'
    );
    if (!anyAutoResumable && this.unreachableProbeTimer) {
      clearInterval(this.unreachableProbeTimer);
      this.unreachableProbeTimer = null;
    }
  }

  async probeAndResumePausedBooks(): Promise<void> {
    if (this.disposed) return;
    const extractionPair = this.getExtractionProvider?.() || null;
    if (!extractionPair) return;

    try {
      const h = await extractionPair.provider.health();
      if (!h.ok) return;
      if (typeof extractionPair.provider.checkModelLoadedState === 'function') {
        const state = await extractionPair.provider.checkModelLoadedState(
          extractionPair.model
        );
        if (state === 'not-loaded') return;
      }
    } catch {
      return;
    }

    this.resumePausedBooks(false);
  }

  resumePausedBooks(forceResetAll = true): void {
    if (this.disposed) return;
    const candidates = new Set<string>([
      ...this.pausedByBook.keys(),
      ...this.trackedBooks,
    ]);
    for (const bookId of candidates) {
      if (!forceResetAll) {
        if (this.manuallyPausedBooks.has(bookId)) continue;
        const pause = this.pausedByBook.get(bookId);
        if (pause?.reason === 'too-slow' || pause?.reason === 'user-paused') {
          continue;
        }
      } else {
        this.manuallyPausedBooks.delete(bookId);
        this.consecutiveTimeouts.set(bookId, 0);
      }

      this.pausedByBook.delete(bookId);
      const snap = this.getStatusSnapshot(bookId);
      if (snap.pendingCount > 0) {
        this.emitSnapshot(bookId);
        this.ensureRunning(bookId);
      } else {
        this.emitSnapshot(bookId);
      }
    }
    this.stopReachabilityProbeIfIdle();
  }

  private async runWritingChecksForPendingParagraphs(bookId: string): Promise<void> {
    const rows = this.withDb(bookId, (db) =>
      db
        .prepare(
          `SELECT j.payload
           FROM jobs j
           WHERE j.type = 'analyze_paragraph' AND j.status = 'pending'
           ORDER BY j.priority DESC, j.created_at ASC`
        )
        .all() as Array<{ payload: string }>
    );

    const spellSettings: SpellGrammarSettings =
      this.getSpellGrammarSettings?.() ??
      this.repo.getSettings().spellGrammar ?? {
        dictionaryLocale: 'en-US',
        languageToolEnabled: false,
        allowFragmentsInFiction: true,
      };

    for (const row of rows) {
      if (this.disposed) break;
      let payload: AnalyzeJobPayload;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        continue;
      }
      try {
        const paraTextRow = this.withDb(bookId, (db) =>
          db
            .prepare(
              `SELECT text, text_hash AS textHash, idx FROM paragraphs WHERE id = ? AND text_hash = ?`
            )
            .get(payload.paragraphId, payload.textHash) as
            | { text: string; textHash: string; idx: number }
            | undefined
        );
        if (!paraTextRow) continue;

        const updatedIssues = await this.withDbAsync(bookId, (db) =>
          checkAndPersistParagraphWritingIssues({
            db,
            sceneId: payload.sceneId,
            paragraphId: payload.paragraphId,
            paragraphIndex: paraTextRow.idx,
            text: paraTextRow.text,
            sourceHash: paraTextRow.textHash,
            settings: spellSettings,
            languageTool: this.languageTool,
          })
        );
        this.onWritingIssuesChanged?.({
          bookId,
          sceneId: payload.sceneId,
          issues: updatedIssues,
        });
      } catch {
        // Best-effort offline writing checks
      }
    }
  }

  private async processLoop(bookId: string): Promise<void> {
    while (!this.disposed && !this.rebuildCancelledBooks.has(bookId)) {
      const scanCtrl = this.scanStateByBook.get(bookId);
      if (scanCtrl?.pausedByUser || scanCtrl?.cancelled) {
        this.emitScanProgress(bookId);
        break;
      }

      if (this.manuallyPausedBooks.has(bookId)) {
        this.pausedByBook.set(bookId, {
          reason: 'user-paused',
          message: 'Paused by user',
        });
        this.emitSnapshot(bookId);
        break;
      }

      if ((this.consecutiveTimeouts.get(bookId) ?? 0) >= 3) {
        this.pausedByBook.set(bookId, {
          reason: 'too-slow',
          message: 'The model is too slow or not responding',
        });
        this.emitSnapshot(bookId);
        break;
      }

      const filePath = this.repo.bookFilePath(bookId);
      if (!fs.existsSync(filePath)) break;

      const extractionPair = this.getExtractionProvider?.() || null;

      // Never run or mark paragraphs analyzed when no extraction model is configured
      if (
        !this.customAnalyzeHandler &&
        (!extractionPair || !extractionPair.model?.trim())
      ) {
        const hasPending = this.withDb(bookId, (db) => {
          const row = db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'pending'`
            )
            .get() as { cnt: number };
          return row.cnt > 0;
        });
        if (!hasPending) {
          this.pausedByBook.delete(bookId);
          this.stopReachabilityProbeIfIdle();
          this.emitSnapshot(bookId);
          break;
        }
        await this.runWritingChecksForPendingParagraphs(bookId);
        this.pausedByBook.set(bookId, {
          reason: 'no-model',
          message: extractionPair ? 'Choose a model' : 'No model configured',
        });
        this.emitSnapshot(bookId);
        if (this.rebuildActiveBooks.has(bookId)) {
          this.emitRebuildProgress(bookId);
        }
        if (this.scanStateByBook.has(bookId)) {
          this.emitScanProgress(bookId);
        }
        break;
      }

      // Warm-up & LM Studio loaded-state gate before claiming first job
      if (
        !this.customAnalyzeHandler &&
        extractionPair &&
        !this.warmupManager.isGateOpen(extractionPair.provider.id, extractionPair.model)
      ) {
        const hasPending = this.withDb(bookId, (db) => {
          const row = db
            .prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'pending'`)
            .get() as { cnt: number };
          return row.cnt > 0;
        });
        if (hasPending) {
          this.pausedByBook.set(bookId, {
            reason: 'warmup-required',
            message: 'Loading model...',
          });
          this.emitSnapshot(bookId);

          const warm = await this.warmupManager.ensureWarm({
            provider: extractionPair.provider,
            model: extractionPair.model,
            roleConfig: extractionPair.roleConfig,
          });

          if (!this.warmupManager.isGateOpen(extractionPair.provider.id, extractionPair.model)) {
            if (warm.status === 'not-loaded') {
              this.pausedByBook.set(bookId, {
                reason: 'model-not-loaded',
                message: 'Model not loaded - load it in LM Studio',
              });
              await this.runWritingChecksForPendingParagraphs(bookId);
              this.ensureReachabilityProbe();
              this.emitSnapshot(bookId);
              break;
            }
            if (warm.status === 'failed') {
              this.pausedByBook.set(bookId, {
                reason: 'model-unreachable',
                message: 'Model unreachable',
              });
              await this.runWritingChecksForPendingParagraphs(bookId);
              this.ensureReachabilityProbe();
              this.emitSnapshot(bookId);
              if (this.scanStateByBook.has(bookId)) {
                this.emitScanProgress(bookId);
              }
              break;
            }
          }
          this.pausedByBook.delete(bookId);
        }
      }

      const claimed = this.withDb(bookId, (db) => {
        const tx = db.transaction(() => {
          const next = db
            .prepare(
              `SELECT id, type, payload, status, priority, attempts, created_at
               FROM jobs
               WHERE status = 'pending'
               ORDER BY priority DESC, created_at ASC, rowid ASC
               LIMIT 1`
            )
            .get() as RawJobRow | undefined;

          if (!next) return null;

          const nextAttempts = next.attempts + 1;
          const payloadObj = JSON.parse(next.payload) as AnalyzeJobPayload;
          payloadObj.startedAt = new Date().toISOString();
          db.prepare(
            `UPDATE jobs SET status = 'running', attempts = ?, payload = ? WHERE id = ?`
          ).run(nextAttempts, JSON.stringify(payloadObj), next.id);

          return {
            ...next,
            attempts: nextAttempts,
            payloadObj,
          };
        });
        return tx();
      });

      if (!claimed) {
        this.pausedByBook.delete(bookId);
        this.stopReachabilityProbeIfIdle();
        this.emitSnapshot(bookId);
        if (this.rebuildActiveBooks.has(bookId)) {
          this.emitRebuildProgress(bookId);
          this.rebuildActiveBooks.delete(bookId);
        }
        const currentScanCtrl = this.scanStateByBook.get(bookId);
        if (
          currentScanCtrl?.active &&
          !currentScanCtrl.pausedByUser &&
          !currentScanCtrl.cancelled
        ) {
          await this.handleBookScanJobsDrained(bookId);
        }
        break;
      }

      this.pausedByBook.delete(bookId);
      this.stopReachabilityProbeIfIdle();
      this.emitSnapshot(bookId);

      const currentScanCtrl = this.scanStateByBook.get(bookId);
      const isQuickScan =
        Boolean(currentScanCtrl?.active) && currentScanCtrl?.mode === 'quick';
      const deferContradictions =
        Boolean(currentScanCtrl?.active) &&
        Boolean(currentScanCtrl?.reviewEntitiesBeforeChecks);

      try {
        let unreachablePause = false;
        let modelNotLoadedPause = false;
        let extractionCompletedOk = false;
        let invalidOutputError: ProviderClassifiedError | null = null;

        await this.withDbAsync(bookId, async (db) => {
          if (this.customAnalyzeHandler) {
            await this.customAnalyzeHandler({
              db,
              bookId,
              jobId: claimed.id,
              payload: claimed.payloadObj,
            });
            extractionCompletedOk = true;
          } else if (extractionPair) {
            const registry = this.repo.getAttributeRegistry();
            const contextScale =
              claimed.attempts <= 1
                ? 1
                : claimed.attempts === 2
                  ? 0.6
                  : claimed.attempts === 3
                    ? 0.35
                    : 0.2;
            const roleCtx = extractionPair.roleConfig?.contextLength ?? 8192;
            const estimatedPromptTokens = Math.round(
              Math.min(2500, roleCtx * contextScale * 0.6)
            );
            const timeoutOverrideMs = this.warmupManager.resolveTimeoutMs({
              providerId: extractionPair.provider.id,
              model: extractionPair.model,
              roleConfig: extractionPair.roleConfig,
              estimatedPromptTokens,
              estimatedOutputTokens:
                extractionPair.roleConfig?.maxOutputTokens ??
                DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
            });

            const res = await extractAndPersistParagraph({
              db,
              provider: extractionPair.provider,
              model: extractionPair.model,
              sceneId: claimed.payloadObj.sceneId,
              paragraphId: claimed.payloadObj.paragraphId,
              paragraphIdx: claimed.payloadObj.paragraphIdx,
              textHash: claimed.payloadObj.textHash,
              registry,
              roleConfig: extractionPair.roleConfig,
              timeoutOverrideMs,
              contextScale,
              mode: isQuickScan ? 'quick' : 'full',
            });
            if (!res.extracted) {
              if (res.failureKind === 'invalid-output') {
                invalidOutputError = new ProviderClassifiedError({
                  kind: 'invalid-output',
                  message: 'Model returned malformed or off-schema output.',
                  fixSuggestion: 'Retry or choose an instruction-tuned model.',
                  transient: false,
                  providerId: extractionPair.provider.id,
                  model: extractionPair.model,
                });
              } else {
                const health = await extractionPair.provider.health().catch(() => ({
                  ok: false,
                  error: 'Model unreachable',
                  errorInfo: undefined,
                }));
                if (!health.ok) {
                  if (health.errorInfo?.kind === 'model-not-loaded') {
                    modelNotLoadedPause = true;
                  } else {
                    unreachablePause = true;
                  }
                  return;
                }
              }
            }
            if (res.extracted) {
              extractionCompletedOk = true;
              this.consecutiveTimeouts.set(bookId, 0);
              this.warmupManager.markSucceeded(
                extractionPair.provider.id,
                extractionPair.model
              );
            }
            if (res.suggestedCreated > 0 && this.onSuggestedEntitiesChanged) {
              this.onSuggestedEntitiesChanged({
                bookId,
                suggested: getSuggestedEntitiesFromDb(db),
              });
            }
            if (res.extracted && !this.cancelledJobIds.has(claimed.id)) {
              let contradictionRes: {
                issues: CanonConflict[];
                changedIssueIds: string[];
              } = {
                issues: [],
                changedIssueIds: [],
              };

              if (!deferContradictions) {
                contradictionRes = await this.runContinuityForBookDb(bookId, db);
                if (this.onIssuesChanged) {
                  this.onIssuesChanged({
                    bookId,
                    issues: contradictionRes.issues,
                  });
                }
              }

              if (this.onProjectDelta) {
                const changedEntityIds = res.changedEntityIds || [];
                const changedFactIds = res.changedFactIds || [];
                const changedEventIds = res.changedEventIds || [];
                const changedRelationshipIds = res.changedRelationshipIds || [];
                const changedIssueIds = contradictionRes.changedIssueIds || [];

                const deltaEntities: Record<string, EntityRecord> = {};
                if (changedEntityIds.length > 0) {
                  const entStmt = db.prepare(
                    `SELECT * FROM entities WHERE id = ? AND status = 'confirmed'`
                  );
                  for (const eid of changedEntityIds) {
                    const row = entStmt.get(eid) as Record<string, any> | undefined;
                    if (!row) continue;
                    const extra = JSON.parse(row.data_json || '{}');
                    deltaEntities[row.id] = {
                      id: row.id,
                      name: row.name,
                      category: row.category,
                      role: row.role || '',
                      color: row.color || '#52525B',
                      initials: row.initials || '',
                      statusByChapter: extra.statusByChapter || {},
                      locationByChapter: extra.locationByChapter || {},
                      baseAttributes: extra.baseAttributes || {},
                      traitChanges: extra.traitChanges || [],
                      inventoryByChapter: extra.inventoryByChapter || {},
                      secretsKnownByChapter: extra.secretsKnownByChapter || {},
                      secretsUnknownByChapter: extra.secretsUnknownByChapter || {},
                      activeGoalByChapter: extra.activeGoalByChapter || {},
                      appearances: extra.appearances || [],
                    };
                  }
                }

                const deltaEvents: WorldEventBeat[] = [];
                if (changedEventIds.length > 0) {
                  const evStmt = db.prepare('SELECT * FROM events WHERE id = ?');
                  for (const evId of changedEventIds) {
                    const ev = evStmt.get(evId) as Record<string, any> | undefined;
                    if (!ev) continue;
                    deltaEvents.push({
                      id: ev.id,
                      chapterNumber: ev.chapter_number,
                      title: ev.title,
                      track: ev.track,
                      summary: ev.summary || '',
                      color: ev.color || '#2F5D62',
                      sceneId: ev.scene_id ?? undefined,
                      orderIndex: ev.order_index,
                    });
                  }
                }

                const deltaRelationships: RelationshipEdge[] = [];
                if (changedRelationshipIds.length > 0) {
                  const relStmt = db.prepare(
                    'SELECT * FROM relationships WHERE id = ?'
                  );
                  for (const relId of changedRelationshipIds) {
                    const r = relStmt.get(relId) as Record<string, any> | undefined;
                    if (!r) continue;
                    deltaRelationships.push({
                      id: r.id,
                      source: r.a_id,
                      target: r.b_id,
                      category: r.type as RelationshipCategory,
                      label: r.label || r.type,
                      activeFromChapter:
                        r.paragraph_id != null
                          ? Math.max(1, Math.floor((r.from_story_time || 1000) / 1000))
                          : Math.round(r.from_story_time || 1),
                      brokenAtChapter: r.broken_at_chapter ?? undefined,
                      revealedAtChapter: r.revealed_at_chapter ?? undefined,
                      isSecret: Boolean(r.is_secret),
                    });
                  }
                }

                const deltaIssues =
                  changedIssueIds.length > 0
                    ? contradictionRes.issues.filter((i) =>
                        changedIssueIds.includes(i.id)
                      )
                    : [];

                this.onProjectDelta({
                  bookId,
                  changedIds: {
                    entities: changedEntityIds,
                    facts: changedFactIds,
                    events: changedEventIds,
                    relationships: changedRelationshipIds,
                    issues: changedIssueIds,
                  },
                  removedIds: {
                    events: res.removedEventIds,
                    relationships: res.removedRelationshipIds,
                  },
                  entities: deltaEntities,
                  events: deltaEvents,
                  relationships: deltaRelationships,
                  issues: deltaIssues,
                });
              }
            }
          }
        });

        // If the provider became unreachable or model unloaded, pause without marking paragraph analyzed
        if (modelNotLoadedPause || unreachablePause) {
          this.withDb(bookId, (db) => {
            db.prepare(
              `UPDATE jobs SET status = 'pending', attempts = MAX(0, attempts - 1) WHERE id = ?`
            ).run(claimed.id);
          });
          await this.runWritingChecksForPendingParagraphs(bookId);
          this.pausedByBook.set(
            bookId,
            modelNotLoadedPause
              ? {
                  reason: 'model-not-loaded',
                  message: 'Model not loaded - load it in LM Studio',
                }
              : {
                  reason: 'model-unreachable',
                  message: 'Model unreachable',
                }
          );
          this.ensureReachabilityProbe();
          this.emitSnapshot(bookId);
          if (this.scanStateByBook.has(bookId)) {
            this.emitScanProgress(bookId);
          }
          break;
        }

        if (extractionCompletedOk) {
          this.consecutiveTimeouts.set(bookId, 0);
        }

        // Run classify_scene_time on opening paragraphs (idx <= 2) on first attempt
        if (
          !isQuickScan &&
          claimed.attempts === 1 &&
          claimed.payloadObj.paragraphIdx <= 2 &&
          extractionPair &&
          this.onSceneTimeSuggestion &&
          !this.cancelledJobIds.has(claimed.id)
        ) {
          const paraData = this.withDb(bookId, (db) => {
            return db
              .prepare(
                `SELECT p.text AS text, s.time_mode AS timeMode
                 FROM paragraphs p
                 JOIN scenes s ON s.id = p.scene_id
                 WHERE p.id = ? AND p.text_hash = ?`
              )
              .get(
                claimed.payloadObj.paragraphId,
                claimed.payloadObj.textHash
              ) as { text: string; timeMode: SceneTimeMode } | undefined;
          });
          if (paraData) {
            try {
              const suggestion = await classifySceneTime({
                provider: extractionPair.provider,
                model: extractionPair.model,
                bookId,
                sceneId: claimed.payloadObj.sceneId,
                paragraphText: paraData.text,
                currentTimeMode: paraData.timeMode,
              });
              if (suggestion && !this.cancelledJobIds.has(claimed.id)) {
                this.onSceneTimeSuggestion(suggestion);
              }
            } catch {
              // Ignore secondary classification error
            }
          }
        }

        // Run offline nspell spellcheck & optional local LanguageTool on paragraph completion
        if (!this.cancelledJobIds.has(claimed.id)) {
          try {
            const paraTextRow = this.withDb(bookId, (db) =>
              db
                .prepare(
                  `SELECT text, text_hash AS textHash, idx FROM paragraphs WHERE id = ? AND text_hash = ?`
                )
                .get(
                  claimed.payloadObj.paragraphId,
                  claimed.payloadObj.textHash
                ) as { text: string; textHash: string; idx: number } | undefined
            );
            if (paraTextRow) {
              const spellSettings: SpellGrammarSettings =
                this.getSpellGrammarSettings?.() ??
                this.repo.getSettings().spellGrammar ?? {
                  dictionaryLocale: 'en-US',
                  languageToolEnabled: false,
                  allowFragmentsInFiction: true,
                };
              const updatedIssues = await this.withDbAsync(bookId, (db) =>
                checkAndPersistParagraphWritingIssues({
                  db,
                  sceneId: claimed.payloadObj.sceneId,
                  paragraphId: claimed.payloadObj.paragraphId,
                  paragraphIndex: paraTextRow.idx,
                  text: paraTextRow.text,
                  sourceHash: paraTextRow.textHash,
                  settings: spellSettings,
                  languageTool: this.languageTool,
                })
              );
              this.onWritingIssuesChanged?.({
                bookId,
                sceneId: claimed.payloadObj.sceneId,
                issues: updatedIssues,
              });
            }
          } catch {
            // Spelling/grammar check is best-effort and never blocks analysis queue
          }
        }

        // Generate embedding in background ONLY for this changed paragraph
        const embeddingsPair = this.getEmbeddingsProvider?.() || null;
        if (!isQuickScan && embeddingsPair && !this.cancelledJobIds.has(claimed.id)) {
          try {
            await this.withDbAsync(bookId, async (db) => {
              await embedChangedParagraphs({
                db,
                provider: embeddingsPair.provider,
                model: embeddingsPair.model,
                paragraphIds: [claimed.payloadObj.paragraphId],
              });
            });
          } catch {
            // Embedding generation is best-effort background work
          }
        }

        if (invalidOutputError) {
          throw invalidOutputError;
        }

        this.withDb(bookId, (db) => {
          if (this.cancelledJobIds.has(claimed.id)) {
            this.cancelledJobIds.delete(claimed.id);
            db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = ?`).run(
              claimed.id
            );
            return;
          }
          db.prepare(`UPDATE jobs SET status = 'completed' WHERE id = ?`).run(
            claimed.id
          );
        });
      } catch (err) {
        const info = classifyProviderError({
          err,
          providerId: extractionPair?.provider.id,
          model: extractionPair?.model,
          providerType: extractionPair?.provider.type,
        });
        const errorMsg = info.message || (err instanceof Error ? err.message : String(err));
        const errorReason = formatReadableErrorReason(info.kind, errorMsg);

        this.logger?.error('jobQueue', 'paragraph_job_error', err, {
          bookId,
          jobId: claimed.id,
          attempt: claimed.attempts,
          errorKind: info.kind,
        });

        if (info.kind === 'model-not-loaded') {
          if (extractionPair) {
            this.warmupManager.invalidate(
              extractionPair.provider.id,
              extractionPair.model
            );
          }
          this.withDb(bookId, (db) => {
            db.prepare(
              `UPDATE jobs SET status = 'pending', attempts = MAX(0, attempts - 1) WHERE id = ?`
            ).run(claimed.id);
          });
          this.pausedByBook.set(bookId, {
            reason: 'model-not-loaded',
            message: 'Model not loaded - load it in LM Studio',
          });
          this.ensureReachabilityProbe();
          this.emitSnapshot(bookId);
          if (this.scanStateByBook.has(bookId)) {
            this.emitScanProgress(bookId);
          }
          break;
        }

        if (
          info.kind === 'server-not-running' &&
          !this.cancelledJobIds.has(claimed.id) &&
          !this.customAnalyzeHandler &&
          extractionPair
        ) {
          const health = await extractionPair.provider
            .health()
            .catch(() => ({ ok: false }));
          if (!health.ok) {
            this.withDb(bookId, (db) => {
              db.prepare(
                `UPDATE jobs SET status = 'pending', attempts = MAX(0, attempts - 1) WHERE id = ?`
              ).run(claimed.id);
            });
            await this.runWritingChecksForPendingParagraphs(bookId);
            this.pausedByBook.set(bookId, {
              reason: 'model-unreachable',
              message: 'Model unreachable',
            });
            this.ensureReachabilityProbe();
            this.emitSnapshot(bookId);
            if (this.scanStateByBook.has(bookId)) {
              this.emitScanProgress(bookId);
            }
            break;
          }
        }

        let pauseTooSlow = false;
        let retryWaitMs = 0;

        this.withDb(bookId, (db) => {
          if (this.cancelledJobIds.has(claimed.id)) {
            this.cancelledJobIds.delete(claimed.id);
            db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = ?`).run(
              claimed.id
            );
            return;
          }

          const updatedPayload: AnalyzeJobPayload = {
            ...claimed.payloadObj,
            error: errorMsg,
            errorKind: info.kind,
            errorReason,
          };

          if (info.kind === 'timeout') {
            const consec = (this.consecutiveTimeouts.get(bookId) ?? 0) + 1;
            this.consecutiveTimeouts.set(bookId, consec);

            // Retry timeouts up to 3 times (attempts 1, 2, 3 -> pending; 4th try -> failed)
            const nextStatus: JobStatus =
              claimed.attempts < 4 ? 'pending' : 'failed';
            db.prepare(
              `UPDATE jobs SET status = ?, payload = ? WHERE id = ?`
            ).run(nextStatus, JSON.stringify(updatedPayload), claimed.id);

            if (consec >= 3) {
              pauseTooSlow = true;
            } else if (nextStatus === 'pending') {
              retryWaitMs =
                this.retryBackoffBaseMs * Math.pow(2, claimed.attempts - 1);
            }
            return;
          }

          this.consecutiveTimeouts.set(bookId, 0);
          // Model-not-found is terminal; invalid-output / context-overflow / generic transient get 1 retry
          const maxBeforeFail = info.kind === 'model-not-found' ? 1 : 2;
          const nextStatus: JobStatus =
            claimed.attempts < maxBeforeFail ? 'pending' : 'failed';
          db.prepare(
            `UPDATE jobs SET status = ?, payload = ? WHERE id = ?`
          ).run(nextStatus, JSON.stringify(updatedPayload), claimed.id);
          if (nextStatus === 'pending') {
            retryWaitMs = Math.min(2000, this.retryBackoffBaseMs);
          }
        });

        if (pauseTooSlow) {
          this.pausedByBook.set(bookId, {
            reason: 'too-slow',
            message: 'The model is too slow or not responding',
          });
          this.emitSnapshot(bookId);
          if (this.scanStateByBook.has(bookId)) {
            this.emitScanProgress(bookId);
          }
          break;
        }

        if (retryWaitMs > 0) {
          this.emitSnapshot(bookId);
          await this.sleepBackoff(bookId, retryWaitMs);
        }
      }

      this.emitSnapshot(bookId);
      if (this.scanStateByBook.has(bookId)) {
        this.emitScanProgress(bookId);
      }
      if (this.rebuildActiveBooks.has(bookId)) {
        const rbEv = this.emitRebuildProgress(bookId);
        if (rbEv.state === 'done') {
          this.rebuildActiveBooks.delete(bookId);
        }
      }
    }
  }
}
