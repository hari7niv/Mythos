"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.JobQueue = void 0;
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const db_1 = require("../db");
const classifySceneTime_1 = require("../pipeline/classifySceneTime");
const embeddings_1 = require("../pipeline/embeddings");
const extractParagraph_1 = require("../pipeline/extractParagraph");
const seriesContinuity_1 = require("../pipeline/seriesContinuity");
const summaries_1 = require("../pipeline/summaries");
const verifyContradiction_1 = require("../pipeline/verifyContradiction");
const errors_1 = require("../providers/errors");
const timeouts_1 = require("../providers/timeouts");
const warmup_1 = require("../providers/warmup");
const checkParagraph_1 = require("../writing/checkParagraph");
function makeWordPreview(text, maxWords = 6) {
    const clean = (text || '').replace(/\s+/g, ' ').trim();
    if (!clean)
        return undefined;
    const words = clean.split(' ');
    if (words.length <= maxWords)
        return clean;
    return `${words.slice(0, maxWords).join(' ')}…`;
}
class JobQueue {
    repo;
    customAnalyzeHandler;
    onStatusChanged;
    onSceneTimeSuggestion;
    onSuggestedEntitiesChanged;
    onIssuesChanged;
    onProjectDelta;
    onWritingIssuesChanged;
    onRebuildProgress;
    onScanProgress;
    onMeasuredTokensPerSec;
    logger;
    languageTool;
    getSpellGrammarSettings;
    getExtractionProvider;
    getVerificationProvider;
    getEmbeddingsProvider;
    getContradictionThreshold;
    chapterIdleDelayMs;
    probeIntervalMs;
    retryBackoffBaseMs;
    warmupManager;
    chapterTimers = new Map();
    runningLoops = new Map();
    cancelledJobIds = new Set();
    trackedBooks = new Set();
    rebuildActiveBooks = new Set();
    rebuildCancelledBooks = new Set();
    scanStateByBook = new Map();
    pausedByBook = new Map();
    manuallyPausedBooks = new Set();
    consecutiveTimeouts = new Map();
    retrySleepCancels = new Map();
    unreachableProbeTimer = null;
    disposed = false;
    constructor(params) {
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
        this.warmupManager = params.warmupManager ?? new warmup_1.ExtractionWarmupManager();
        this.chapterIdleDelayMs = params.chapterIdleDelayMs ?? 30_000;
        this.probeIntervalMs = params.probeIntervalMs ?? 15_000;
        this.retryBackoffBaseMs = params.retryBackoffBaseMs ?? 1000;
    }
    withDb(bookId, fn) {
        const db = (0, db_1.openBookDatabase)(this.repo.bookFilePath(bookId));
        try {
            return fn(db);
        }
        finally {
            db.close();
        }
    }
    async withDbAsync(bookId, fn) {
        const db = (0, db_1.openBookDatabase)(this.repo.bookFilePath(bookId));
        try {
            return await fn(db);
        }
        finally {
            db.close();
        }
    }
    toJobSummary(row, sceneById, paraById) {
        let parsed = {};
        try {
            parsed = JSON.parse(row.payload || '{}');
        }
        catch {
            parsed = {};
        }
        const para = parsed.paragraphId ? paraById?.get(parsed.paragraphId) : undefined;
        const resolvedSceneId = parsed.sceneId || para?.sceneId;
        const sc = resolvedSceneId ? sceneById?.get(resolvedSceneId) : undefined;
        const errorReason = row.status === 'failed' || parsed.error || parsed.errorKind
            ? parsed.errorReason ||
                (0, timeouts_1.formatReadableErrorReason)(parsed.errorKind, parsed.error)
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
    getStatusSnapshot(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        const extractionPair = this.getExtractionProvider?.() || null;
        if (!fs_1.default.existsSync(filePath)) {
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
                    ? this.warmupManager.getTokensPerSec(extractionPair.provider.id, extractionPair.model)
                    : null,
                warmupState: this.warmupManager.getStatus(),
                consecutiveTimeouts: this.consecutiveTimeouts.get(bookId) ?? 0,
                jobs: [],
            };
        }
        return this.withDb(bookId, (db) => this.readSnapshotFromDb(db, bookId));
    }
    readSnapshotFromDb(db, bookId) {
        const counts = db
            .prepare(`SELECT
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingCount,
          SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS runningCount,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completedCount
         FROM jobs`)
            .get();
        const recentRows = db
            .prepare(`SELECT id, type, payload, status, priority, attempts, created_at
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
         LIMIT 30`)
            .all();
        const sceneById = new Map();
        const paraById = new Map();
        if (recentRows.length > 0) {
            const pIds = new Set();
            const sIds = new Set();
            for (const r of recentRows) {
                try {
                    const p = JSON.parse(r.payload || '{}');
                    if (p.paragraphId)
                        pIds.add(p.paragraphId);
                    if (p.sceneId)
                        sIds.add(p.sceneId);
                }
                catch {
                    // Ignore malformed row payload
                }
            }
            if (pIds.size > 0) {
                const placeholders = Array.from(pIds).map(() => '?').join(',');
                const pRows = db
                    .prepare(`SELECT id, scene_id AS sceneId, idx, text FROM paragraphs WHERE id IN (${placeholders})`)
                    .all(...Array.from(pIds));
                for (const pr of pRows) {
                    paraById.set(pr.id, { text: pr.text, sceneId: pr.sceneId, idx: pr.idx });
                    if (pr.sceneId)
                        sIds.add(pr.sceneId);
                }
            }
            if (sIds.size > 0) {
                const placeholders = Array.from(sIds).map(() => '?').join(',');
                const sRows = db
                    .prepare(`SELECT id, chapter_number AS chapterNumber, title FROM scenes WHERE id IN (${placeholders})`)
                    .all(...Array.from(sIds));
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
            ? this.warmupManager.syncAssignment(extractionPair.provider.id, extractionPair.model)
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
                ? this.warmupManager.getTokensPerSec(extractionPair.provider.id, extractionPair.model) ?? warm.tokensPerSec ?? null
                : null,
            warmupState: warm,
            consecutiveTimeouts: this.consecutiveTimeouts.get(bookId) ?? 0,
            jobs: recentRows.map((r) => this.toJobSummary(r, sceneById, paraById)),
        };
    }
    emitSnapshot(bookId) {
        this.trackedBooks.add(bookId);
        const snapshot = this.getStatusSnapshot(bookId);
        this.onStatusChanged?.(snapshot);
        return snapshot;
    }
    enqueueParagraphJobsTx(db, sceneId, items, activePid, removedIds = [], forceNew = false) {
        const activeRows = db
            .prepare(`SELECT id, payload, status, priority FROM jobs
         WHERE type = 'analyze_paragraph' AND status IN ('pending', 'running')`)
            .all();
        const cancelStmt = db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = ?`);
        const updatePriorityStmt = db.prepare(`UPDATE jobs SET priority = ?, payload = ? WHERE id = ?`);
        const insertStmt = db.prepare(`
      INSERT INTO jobs (id, type, payload, status, priority, attempts, created_at)
      VALUES (@id, 'analyze_paragraph', @payload, 'pending', @priority, 0, @created_at)
    `);
        const removedSet = new Set(removedIds);
        const pendingByPid = new Map();
        for (const row of activeRows) {
            let payload;
            try {
                payload = JSON.parse(row.payload);
            }
            catch {
                continue;
            }
            if (removedSet.has(payload.paragraphId)) {
                cancelStmt.run(row.id);
                if (row.status === 'running')
                    this.cancelledJobIds.add(row.id);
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
                if (row.status !== 'running')
                    continue;
                try {
                    const p = JSON.parse(row.payload);
                    if (p.paragraphId === item.pid) {
                        if (forceNew || p.textHash !== item.textHash) {
                            cancelStmt.run(row.id);
                            this.cancelledJobIds.add(row.id);
                        }
                        else {
                            alreadyRunningSameHash = true;
                        }
                    }
                }
                catch {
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
                    const mergedPayload = {
                        ...existingPending.payload,
                        paragraphIdx: item.idx,
                    };
                    updatePriorityStmt.run(mergedPriority, JSON.stringify(mergedPayload), existingPending.id);
                    continue;
                }
                // Paragraph changed again: cancel stale pending job before enqueueing latest
                cancelStmt.run(existingPending.id);
            }
            const payload = {
                sceneId,
                paragraphId: item.pid,
                paragraphIdx: item.idx,
                textHash: item.textHash,
            };
            insertStmt.run({
                id: `job_${Date.now().toString(36)}_${crypto_1.default.randomUUID().slice(0, 6)}`,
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
    syncParagraphs(payload) {
        const filePath = this.repo.bookFilePath(payload.bookId);
        if (!fs_1.default.existsSync(filePath)) {
            return this.getStatusSnapshot(payload.bookId);
        }
        let changedOrRemoved = false;
        let sceneChapterId = null;
        this.withDb(payload.bookId, (db) => {
            const tx = db.transaction(() => {
                const scRow = db
                    .prepare('SELECT chapter_id FROM scenes WHERE id = ?')
                    .get(payload.sceneId);
                if (!scRow)
                    return;
                sceneChapterId = scRow.chapter_id ?? null;
                const diff = (0, db_1.diffAndSyncSceneParagraphs)(db, payload.sceneId, payload.paragraphs);
                changedOrRemoved = diff.changed.length > 0 || diff.removedIds.length > 0;
                this.enqueueParagraphJobsTx(db, payload.sceneId, diff.changed, payload.activePid, diff.removedIds);
            });
            tx();
        });
        if (changedOrRemoved && sceneChapterId && this.getExtractionProvider) {
            this.scheduleChapterSummary(payload.bookId, sceneChapterId);
        }
        if (changedOrRemoved && this.onIssuesChanged) {
            const issues = this.withDb(payload.bookId, (db) => (0, db_1.getIssuesFromDb)(db));
            this.onIssuesChanged({ bookId: payload.bookId, issues });
        }
        const snapshot = this.emitSnapshot(payload.bookId);
        this.ensureRunning(payload.bookId);
        return snapshot;
    }
    rescanChapter(bookId, chapterNumber) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.withDb(bookId, (db) => {
            const tx = db.transaction(() => {
                const rows = db
                    .prepare(`SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             WHERE s.chapter_number = ?
             ORDER BY s.sequence_index ASC, p.idx ASC`)
                    .all(chapterNumber);
                const byScene = new Map();
                for (const r of rows) {
                    db.prepare("UPDATE paragraphs SET status = 'pending' WHERE id = ?").run(r.pid);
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
    rescanBook(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.withDb(bookId, (db) => {
            const tx = db.transaction(() => {
                const rows = db
                    .prepare(`SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             ORDER BY s.sequence_index ASC, p.idx ASC`)
                    .all();
                const byScene = new Map();
                for (const r of rows) {
                    db.prepare("UPDATE paragraphs SET status = 'pending' WHERE id = ?").run(r.pid);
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
    getRebuildProgress(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath)) {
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
                .prepare(`SELECT
            COUNT(*) AS totalParagraphs,
            SUM(CASE WHEN analyzed_hash IS NOT NULL AND analyzed_hash = text_hash THEN 1 ELSE 0 END) AS completedParagraphs
           FROM paragraphs`)
                .get();
            const jStats = db
                .prepare(`SELECT
            SUM(CASE WHEN status IN ('pending','running') THEN 1 ELSE 0 END) AS pendingJobs,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedJobs
           FROM jobs WHERE type = 'analyze_paragraph'`)
                .get();
            return {
                totalParagraphs: pStats.totalParagraphs || 0,
                completedParagraphs: pStats.completedParagraphs || 0,
                pendingJobs: jStats.pendingJobs || 0,
                failedParagraphs: jStats.failedJobs || 0,
            };
        });
        const remainingParagraphs = Math.max(0, stats.totalParagraphs - stats.completedParagraphs);
        const percent = stats.totalParagraphs > 0
            ? Math.round((stats.completedParagraphs / stats.totalParagraphs) * 100)
            : 100;
        const pause = this.pausedByBook.get(bookId);
        let state = 'idle';
        let message = 'Analysis up to date.';
        if (this.rebuildCancelledBooks.has(bookId) && remainingParagraphs > 0) {
            state = 'cancelled';
            message = `Cancelled (${stats.completedParagraphs}/${stats.totalParagraphs} paragraphs). Resume anytime.`;
        }
        else if (pause && remainingParagraphs > 0) {
            state = 'paused';
            message = `${pause.message} (${stats.completedParagraphs}/${stats.totalParagraphs})`;
        }
        else if (this.rebuildActiveBooks.has(bookId)) {
            if (remainingParagraphs === 0 && stats.pendingJobs === 0) {
                state = 'done';
                message = 'Rebuild analysis complete.';
            }
            else {
                state = 'running';
                message = `Rebuilding analysis (${stats.completedParagraphs}/${stats.totalParagraphs} paragraphs)…`;
            }
        }
        else if (stats.failedParagraphs > 0 && stats.pendingJobs === 0) {
            state = 'error';
            message = `${stats.failedParagraphs} paragraph(s) failed during rebuild.`;
        }
        else if (stats.pendingJobs > 0 && remainingParagraphs > 0) {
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
    emitRebuildProgress(bookId) {
        const ev = this.getRebuildProgress(bookId);
        this.onRebuildProgress?.(ev);
        return ev;
    }
    getBookScanProgress(bookId) {
        const ctrl = this.scanStateByBook.get(bookId);
        const mode = ctrl?.mode ?? 'full';
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath)) {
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
                .prepare(`SELECT
             c.id AS chapterId,
             c.chapter_number AS chapterNumber,
             c.title AS title,
             COUNT(p.id) AS totalParagraphs,
             COALESCE(SUM(CASE WHEN p.analyzed_hash IS NOT NULL AND p.analyzed_hash = p.text_hash THEN 1 ELSE 0 END), 0) AS completedParagraphs
           FROM chapters c
           LEFT JOIN scenes s ON s.chapter_id = c.id
           LEFT JOIN paragraphs p ON p.scene_id = s.id
           GROUP BY c.id
           ORDER BY c.sort_order ASC, c.chapter_number ASC`)
                .all();
            const jStats = db
                .prepare(`SELECT COUNT(*) AS pendingJobs
           FROM jobs
           WHERE type = 'analyze_paragraph' AND status IN ('pending','running')`)
                .get();
            const eStats = db
                .prepare(`SELECT COUNT(*) AS unreviewedEntityCount
           FROM entities
           WHERE status = 'suggested'`)
                .get();
            return {
                chRows,
                pendingJobs: jStats.pendingJobs || 0,
                unreviewedEntityCount: eStats.unreviewedEntityCount || 0,
            };
        });
        const totalParagraphs = dbData.chRows.reduce((acc, r) => acc + Number(r.totalParagraphs || 0), 0);
        const completedParagraphs = dbData.chRows.reduce((acc, r) => acc + Number(r.completedParagraphs || 0), 0);
        const remaining = Math.max(0, totalParagraphs - completedParagraphs);
        const percent = totalParagraphs > 0
            ? Math.min(100, Math.round((completedParagraphs / totalParagraphs) * 100))
            : 100;
        const pause = this.pausedByBook.get(bookId);
        let state = 'idle';
        let pausedReason = null;
        let pausedMessage = null;
        if (ctrl?.cancelled) {
            state = 'cancelled';
        }
        else if (ctrl?.pausedByUser) {
            state = 'paused';
            pausedReason = 'user';
            pausedMessage = 'Paused by writer';
        }
        else if (pause && (remaining > 0 || dbData.pendingJobs > 0)) {
            state = 'paused';
            pausedReason = pause.reason;
            pausedMessage = pause.message;
        }
        else if (ctrl?.phase === 'entity-review') {
            state = 'entity-review';
        }
        else if (ctrl?.phase === 'checking-continuity') {
            state = 'checking-continuity';
        }
        else if (ctrl?.phase === 'done') {
            state = 'done';
        }
        else if (ctrl?.phase === 'error') {
            state = 'error';
        }
        else if (ctrl?.active || this.runningLoops.has(bookId) || dbData.pendingJobs > 0) {
            state = 'scanning';
        }
        let foundRunningChapter = false;
        const chapters = dbData.chRows.map((ch) => {
            const total = Number(ch.totalParagraphs || 0);
            const done = Number(ch.completedParagraphs || 0);
            let status = 'pending';
            if (total > 0 && done >= total) {
                status = 'done';
            }
            else if (state === 'scanning' && !foundRunningChapter && done < total) {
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
    emitScanProgress(bookId) {
        const ev = this.getBookScanProgress(bookId);
        this.onScanProgress?.(ev);
        return ev;
    }
    async startBookScan(bookId, mode, opts) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getBookScanProgress(bookId);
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
                db.prepare(`UPDATE paragraphs SET analyzed_hash = NULL, status = 'pending'`).run();
                db.prepare(`DELETE FROM jobs WHERE type = 'analyze_paragraph' AND status IN ('pending','running','cancelled','failed')`).run();
                const rows = db
                    .prepare(`SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             ORDER BY s.sequence_index ASC, p.idx ASC`)
                    .all();
                const byScene = new Map();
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
    pauseBookScan(bookId) {
        const ctrl = this.scanStateByBook.get(bookId);
        if (ctrl) {
            ctrl.pausedByUser = true;
            ctrl.phase = 'paused';
            ctrl.active = false;
        }
        else {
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
    resumeBookScan(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getBookScanProgress(bookId);
        const prev = this.scanStateByBook.get(bookId);
        const mode = prev?.mode ?? 'full';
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
            db.prepare(`UPDATE jobs SET status = 'pending' WHERE type = 'analyze_paragraph' AND status IN ('running','cancelled')`).run();
        });
        this.enqueueUnanalyzedParagraphs(bookId);
        this.emitSnapshot(bookId);
        const ev = this.emitScanProgress(bookId);
        this.ensureRunning(bookId);
        return ev;
    }
    async cancelBookScan(bookId) {
        const ctrl = this.scanStateByBook.get(bookId);
        if (ctrl) {
            ctrl.cancelled = true;
            ctrl.pausedByUser = false;
            ctrl.phase = 'cancelled';
            ctrl.active = false;
        }
        else {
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
            db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE type = 'analyze_paragraph' AND status IN ('pending','running')`).run();
        });
        this.pausedByBook.delete(bookId);
        this.emitSnapshot(bookId);
        return this.emitScanProgress(bookId);
    }
    async handleBookScanJobsDrained(bookId) {
        const ctrl = this.scanStateByBook.get(bookId);
        if (!ctrl || ctrl.pausedByUser || ctrl.cancelled) {
            return this.emitScanProgress(bookId);
        }
        const unreviewedCount = this.withDb(bookId, (db) => {
            const row = db
                .prepare(`SELECT COUNT(*) AS cnt FROM entities WHERE status = 'suggested'`)
                .get();
            return Number(row?.cnt || 0);
        });
        if (ctrl.reviewEntitiesBeforeChecks && unreviewedCount > 0) {
            ctrl.phase = 'entity-review';
            ctrl.active = false;
            return this.emitScanProgress(bookId);
        }
        return await this.finishEntityReview(bookId);
    }
    async runContinuityForBookDb(bookId, db) {
        const verificationPair = this.getVerificationProvider?.() || null;
        const registry = this.repo.getAttributeRegistry();
        const baseThreshold = this.getContradictionThreshold?.() ?? 0.8;
        const feedback = (0, db_1.getPrecisionFeedbackFromDb)(db, baseThreshold);
        const totalReviews = feedback.acceptedCount +
            feedback.ignoredCount +
            feedback.intentionalCount;
        const confidenceThreshold = totalReviews >= 3 ? feedback.tunedThreshold : baseThreshold;
        const seriesMatch = this.repo.getSeriesForBook(bookId);
        const crossBookCandidates = seriesMatch
            ? (0, seriesContinuity_1.generateCrossBookCandidates)({
                currentBookId: bookId,
                currentBookDb: db,
                series: seriesMatch.series,
                bookFilePath: (bid) => this.repo.bookFilePath(bid),
                registry,
            })
            : [];
        return await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
            db,
            verificationProvider: verificationPair?.provider ?? null,
            verificationModel: verificationPair?.model,
            confidenceThreshold,
            registry,
            crossBookCandidates,
        });
    }
    async finishEntityReview(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getBookScanProgress(bookId);
        const prev = this.scanStateByBook.get(bookId);
        const ctrl = prev ?? {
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
            const deltaIssues = contradictionRes.issues.filter((i) => contradictionRes.changedIssueIds.includes(i.id));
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
        ctrl.issuesFound = contradictionRes.issues.filter((i) => i.status === 'contradiction' && !i.isMaybe).length;
        return this.emitScanProgress(bookId);
    }
    enqueueUnanalyzedParagraphs(bookId) {
        this.withDb(bookId, (db) => {
            const tx = db.transaction(() => {
                const rows = db
                    .prepare(`SELECT p.id AS pid, p.scene_id AS sceneId, p.idx AS idx, p.text_hash AS textHash
             FROM paragraphs p
             JOIN scenes s ON s.id = p.scene_id
             WHERE p.analyzed_hash IS NULL OR p.analyzed_hash != p.text_hash
             ORDER BY s.sequence_index ASC, p.idx ASC`)
                    .all();
                const byScene = new Map();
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
    async startRebuildAnalysis(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getRebuildProgress(bookId);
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
        }
        else {
            this.rebuildActiveBooks.delete(bookId);
        }
        return ev;
    }
    cancelRebuildAnalysis(bookId) {
        this.rebuildCancelledBooks.add(bookId);
        this.rebuildActiveBooks.delete(bookId);
        if (!this.runningLoops.has(bookId)) {
            this.withDb(bookId, (db) => {
                db.prepare(`UPDATE jobs SET status = 'pending' WHERE type = 'analyze_paragraph' AND status = 'running'`).run();
            });
        }
        const ev = this.emitRebuildProgress(bookId);
        this.emitSnapshot(bookId);
        return ev;
    }
    resumeRebuildAnalysis(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getRebuildProgress(bookId);
        this.rebuildCancelledBooks.delete(bookId);
        this.pausedByBook.delete(bookId);
        this.withDb(bookId, (db) => {
            db.prepare(`UPDATE jobs SET status = 'pending' WHERE type = 'analyze_paragraph' AND status = 'running'`).run();
        });
        this.enqueueUnanalyzedParagraphs(bookId);
        this.rebuildActiveBooks.add(bookId);
        const ev = this.emitRebuildProgress(bookId);
        this.emitSnapshot(bookId);
        if (ev.remainingParagraphs > 0) {
            this.ensureRunning(bookId);
        }
        else {
            this.rebuildActiveBooks.delete(bookId);
        }
        return ev;
    }
    /**
     * Recovers any jobs left in `running` state after a crash and resumes processing.
     */
    resumeBookQueue(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.withDb(bookId, (db) => {
            db.prepare(`UPDATE jobs SET status = 'pending' WHERE status = 'running'`).run();
        });
        const snapshot = this.emitSnapshot(bookId);
        if (snapshot.pendingCount > 0) {
            this.ensureRunning(bookId);
        }
        return snapshot;
    }
    ensureRunning(bookId) {
        if (this.disposed)
            return;
        if (this.runningLoops.has(bookId))
            return;
        const promise = this.processLoop(bookId).finally(() => {
            this.runningLoops.delete(bookId);
        });
        this.runningLoops.set(bookId, promise);
    }
    async waitUntilIdle(bookId) {
        while (this.runningLoops.has(bookId)) {
            await this.runningLoops.get(bookId);
        }
    }
    scheduleChapterSummary(bookId, chapterId) {
        if (this.disposed)
            return;
        const key = `${bookId}::${chapterId}`;
        const prev = this.chapterTimers.get(key);
        if (prev)
            clearTimeout(prev);
        const timer = setTimeout(() => {
            this.chapterTimers.delete(key);
            this.summarizeChapterById(bookId, chapterId).catch(() => { });
        }, this.chapterIdleDelayMs);
        this.chapterTimers.set(key, timer);
    }
    async flushChapterSummary(bookId, chapterNumber) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return;
        const chRow = this.withDb(bookId, (db) => db
            .prepare('SELECT id FROM chapters WHERE chapter_number = ? LIMIT 1')
            .get(chapterNumber));
        if (!chRow)
            return;
        const key = `${bookId}::${chRow.id}`;
        const prev = this.chapterTimers.get(key);
        if (prev) {
            clearTimeout(prev);
            this.chapterTimers.delete(key);
        }
        await this.summarizeChapterById(bookId, chRow.id);
    }
    async summarizeChapterById(bookId, chapterId) {
        if (this.disposed)
            return;
        const extractionPair = this.getExtractionProvider?.() || null;
        if (!extractionPair)
            return;
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return;
        await this.waitUntilIdle(bookId);
        await this.withDbAsync(bookId, async (db) => {
            await (0, summaries_1.generateChapterAndBookSummaries)({
                db,
                provider: extractionPair.provider,
                model: extractionPair.model,
                chapterId,
            });
        });
    }
    dispose() {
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
    async sleepBackoff(bookId, ms) {
        if (ms <= 0 || this.disposed)
            return;
        await new Promise((resolve) => {
            const done = () => {
                this.retrySleepCancels.delete(bookId);
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(done, ms);
            this.retrySleepCancels.set(bookId, done);
        });
    }
    pauseQueue(bookId) {
        this.manuallyPausedBooks.add(bookId);
        this.pausedByBook.set(bookId, {
            reason: 'user-paused',
            message: 'Paused by user',
        });
        this.retrySleepCancels.get(bookId)?.();
        return this.emitSnapshot(bookId);
    }
    resumeQueue(bookId) {
        this.manuallyPausedBooks.delete(bookId);
        this.consecutiveTimeouts.set(bookId, 0);
        this.pausedByBook.delete(bookId);
        this.retrySleepCancels.get(bookId)?.();
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.withDb(bookId, (db) => {
            db.prepare(`UPDATE jobs SET status = 'pending' WHERE status = 'running'`).run();
        });
        const snapshot = this.emitSnapshot(bookId);
        if (snapshot.pendingCount > 0) {
            this.ensureRunning(bookId);
        }
        return snapshot;
    }
    retryJob(bookId, jobId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.manuallyPausedBooks.delete(bookId);
        this.consecutiveTimeouts.set(bookId, 0);
        this.pausedByBook.delete(bookId);
        this.withDb(bookId, (db) => {
            const row = db
                .prepare('SELECT payload FROM jobs WHERE id = ?')
                .get(jobId);
            if (!row)
                return;
            let parsed = {};
            try {
                parsed = JSON.parse(row.payload || '{}');
            }
            catch {
                parsed = {};
            }
            delete parsed.error;
            delete parsed.errorKind;
            delete parsed.errorReason;
            delete parsed.startedAt;
            db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, payload = ? WHERE id = ?`).run(JSON.stringify(parsed), jobId);
        });
        const snapshot = this.emitSnapshot(bookId);
        if (snapshot.pendingCount > 0) {
            this.ensureRunning(bookId);
        }
        return snapshot;
    }
    retryAllFailed(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.manuallyPausedBooks.delete(bookId);
        this.consecutiveTimeouts.set(bookId, 0);
        this.pausedByBook.delete(bookId);
        this.withDb(bookId, (db) => {
            const tx = db.transaction(() => {
                const failedRows = db
                    .prepare(`SELECT id, payload FROM jobs WHERE status = 'failed'`)
                    .all();
                const upd = db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, payload = ? WHERE id = ?`);
                for (const r of failedRows) {
                    let parsed = {};
                    try {
                        parsed = JSON.parse(r.payload || '{}');
                    }
                    catch {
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
    clearCompleted(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath))
            return this.getStatusSnapshot(bookId);
        this.withDb(bookId, (db) => {
            db.prepare(`DELETE FROM jobs WHERE status IN ('completed', 'cancelled')`).run();
        });
        return this.emitSnapshot(bookId);
    }
    ensureReachabilityProbe() {
        if (this.disposed || this.unreachableProbeTimer || this.probeIntervalMs <= 0) {
            return;
        }
        this.unreachableProbeTimer = setInterval(() => {
            void this.probeAndResumePausedBooks();
        }, this.probeIntervalMs);
    }
    stopReachabilityProbeIfIdle() {
        const anyAutoResumable = Array.from(this.pausedByBook.values()).some((p) => p.reason === 'model-unreachable' || p.reason === 'model-not-loaded');
        if (!anyAutoResumable && this.unreachableProbeTimer) {
            clearInterval(this.unreachableProbeTimer);
            this.unreachableProbeTimer = null;
        }
    }
    async probeAndResumePausedBooks() {
        if (this.disposed)
            return;
        const extractionPair = this.getExtractionProvider?.() || null;
        if (!extractionPair)
            return;
        try {
            const h = await extractionPair.provider.health();
            if (!h.ok)
                return;
            if (typeof extractionPair.provider.checkModelLoadedState === 'function') {
                const state = await extractionPair.provider.checkModelLoadedState(extractionPair.model);
                if (state === 'not-loaded')
                    return;
            }
        }
        catch {
            return;
        }
        this.resumePausedBooks(false);
    }
    resumePausedBooks(forceResetAll = true) {
        if (this.disposed)
            return;
        const candidates = new Set([
            ...this.pausedByBook.keys(),
            ...this.trackedBooks,
        ]);
        for (const bookId of candidates) {
            if (!forceResetAll) {
                if (this.manuallyPausedBooks.has(bookId))
                    continue;
                const pause = this.pausedByBook.get(bookId);
                if (pause?.reason === 'too-slow' || pause?.reason === 'user-paused') {
                    continue;
                }
            }
            else {
                this.manuallyPausedBooks.delete(bookId);
                this.consecutiveTimeouts.set(bookId, 0);
            }
            this.pausedByBook.delete(bookId);
            const snap = this.getStatusSnapshot(bookId);
            if (snap.pendingCount > 0) {
                this.emitSnapshot(bookId);
                this.ensureRunning(bookId);
            }
            else {
                this.emitSnapshot(bookId);
            }
        }
        this.stopReachabilityProbeIfIdle();
    }
    async runWritingChecksForPendingParagraphs(bookId) {
        const rows = this.withDb(bookId, (db) => db
            .prepare(`SELECT j.payload
           FROM jobs j
           WHERE j.type = 'analyze_paragraph' AND j.status = 'pending'
           ORDER BY j.priority DESC, j.created_at ASC`)
            .all());
        const spellSettings = this.getSpellGrammarSettings?.() ??
            this.repo.getSettings().spellGrammar ?? {
            dictionaryLocale: 'en-US',
            languageToolEnabled: false,
            allowFragmentsInFiction: true,
        };
        for (const row of rows) {
            if (this.disposed)
                break;
            let payload;
            try {
                payload = JSON.parse(row.payload);
            }
            catch {
                continue;
            }
            try {
                const paraTextRow = this.withDb(bookId, (db) => db
                    .prepare(`SELECT text, text_hash AS textHash, idx FROM paragraphs WHERE id = ? AND text_hash = ?`)
                    .get(payload.paragraphId, payload.textHash));
                if (!paraTextRow)
                    continue;
                const updatedIssues = await this.withDbAsync(bookId, (db) => (0, checkParagraph_1.checkAndPersistParagraphWritingIssues)({
                    db,
                    sceneId: payload.sceneId,
                    paragraphId: payload.paragraphId,
                    paragraphIndex: paraTextRow.idx,
                    text: paraTextRow.text,
                    sourceHash: paraTextRow.textHash,
                    settings: spellSettings,
                    languageTool: this.languageTool,
                }));
                this.onWritingIssuesChanged?.({
                    bookId,
                    sceneId: payload.sceneId,
                    issues: updatedIssues,
                });
            }
            catch {
                // Best-effort offline writing checks
            }
        }
    }
    async processLoop(bookId) {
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
            if (!fs_1.default.existsSync(filePath))
                break;
            const extractionPair = this.getExtractionProvider?.() || null;
            // Never run or mark paragraphs analyzed when no extraction model is configured
            if (!this.customAnalyzeHandler &&
                (!extractionPair || !extractionPair.model?.trim())) {
                const hasPending = this.withDb(bookId, (db) => {
                    const row = db
                        .prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'pending'`)
                        .get();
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
            if (!this.customAnalyzeHandler &&
                extractionPair &&
                !this.warmupManager.isGateOpen(extractionPair.provider.id, extractionPair.model)) {
                const hasPending = this.withDb(bookId, (db) => {
                    const row = db
                        .prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'pending'`)
                        .get();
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
                        .prepare(`SELECT id, type, payload, status, priority, attempts, created_at
               FROM jobs
               WHERE status = 'pending'
               ORDER BY priority DESC, created_at ASC, rowid ASC
               LIMIT 1`)
                        .get();
                    if (!next)
                        return null;
                    const nextAttempts = next.attempts + 1;
                    const payloadObj = JSON.parse(next.payload);
                    payloadObj.startedAt = new Date().toISOString();
                    db.prepare(`UPDATE jobs SET status = 'running', attempts = ?, payload = ? WHERE id = ?`).run(nextAttempts, JSON.stringify(payloadObj), next.id);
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
                if (currentScanCtrl?.active &&
                    !currentScanCtrl.pausedByUser &&
                    !currentScanCtrl.cancelled) {
                    await this.handleBookScanJobsDrained(bookId);
                }
                break;
            }
            this.pausedByBook.delete(bookId);
            this.stopReachabilityProbeIfIdle();
            this.emitSnapshot(bookId);
            const currentScanCtrl = this.scanStateByBook.get(bookId);
            const isQuickScan = Boolean(currentScanCtrl?.active) && currentScanCtrl?.mode === 'quick';
            const deferContradictions = Boolean(currentScanCtrl?.active) &&
                Boolean(currentScanCtrl?.reviewEntitiesBeforeChecks);
            try {
                let unreachablePause = false;
                let modelNotLoadedPause = false;
                let extractionCompletedOk = false;
                let invalidOutputError = null;
                await this.withDbAsync(bookId, async (db) => {
                    if (this.customAnalyzeHandler) {
                        await this.customAnalyzeHandler({
                            db,
                            bookId,
                            jobId: claimed.id,
                            payload: claimed.payloadObj,
                        });
                        extractionCompletedOk = true;
                    }
                    else if (extractionPair) {
                        const registry = this.repo.getAttributeRegistry();
                        const contextScale = claimed.attempts <= 1
                            ? 1
                            : claimed.attempts === 2
                                ? 0.6
                                : claimed.attempts === 3
                                    ? 0.35
                                    : 0.2;
                        const roleCtx = extractionPair.roleConfig?.contextLength ?? 8192;
                        const estimatedPromptTokens = Math.round(Math.min(2500, roleCtx * contextScale * 0.6));
                        const timeoutOverrideMs = this.warmupManager.resolveTimeoutMs({
                            providerId: extractionPair.provider.id,
                            model: extractionPair.model,
                            roleConfig: extractionPair.roleConfig,
                            estimatedPromptTokens,
                            estimatedOutputTokens: extractionPair.roleConfig?.maxOutputTokens ??
                                timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS,
                        });
                        const res = await (0, extractParagraph_1.extractAndPersistParagraph)({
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
                                invalidOutputError = new errors_1.ProviderClassifiedError({
                                    kind: 'invalid-output',
                                    message: 'Model returned malformed or off-schema output.',
                                    fixSuggestion: 'Retry or choose an instruction-tuned model.',
                                    transient: false,
                                    providerId: extractionPair.provider.id,
                                    model: extractionPair.model,
                                });
                            }
                            else {
                                const health = await extractionPair.provider.health().catch(() => ({
                                    ok: false,
                                    error: 'Model unreachable',
                                    errorInfo: undefined,
                                }));
                                if (!health.ok) {
                                    if (health.errorInfo?.kind === 'model-not-loaded') {
                                        modelNotLoadedPause = true;
                                    }
                                    else {
                                        unreachablePause = true;
                                    }
                                    return;
                                }
                            }
                        }
                        if (res.extracted) {
                            extractionCompletedOk = true;
                            this.consecutiveTimeouts.set(bookId, 0);
                            this.warmupManager.markSucceeded(extractionPair.provider.id, extractionPair.model);
                        }
                        if (res.suggestedCreated > 0 && this.onSuggestedEntitiesChanged) {
                            this.onSuggestedEntitiesChanged({
                                bookId,
                                suggested: (0, db_1.getSuggestedEntitiesFromDb)(db),
                            });
                        }
                        if (res.extracted && !this.cancelledJobIds.has(claimed.id)) {
                            let contradictionRes = {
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
                                const deltaEntities = {};
                                if (changedEntityIds.length > 0) {
                                    const entStmt = db.prepare(`SELECT * FROM entities WHERE id = ? AND status = 'confirmed'`);
                                    for (const eid of changedEntityIds) {
                                        const row = entStmt.get(eid);
                                        if (!row)
                                            continue;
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
                                const deltaEvents = [];
                                if (changedEventIds.length > 0) {
                                    const evStmt = db.prepare('SELECT * FROM events WHERE id = ?');
                                    for (const evId of changedEventIds) {
                                        const ev = evStmt.get(evId);
                                        if (!ev)
                                            continue;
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
                                const deltaRelationships = [];
                                if (changedRelationshipIds.length > 0) {
                                    const relStmt = db.prepare('SELECT * FROM relationships WHERE id = ?');
                                    for (const relId of changedRelationshipIds) {
                                        const r = relStmt.get(relId);
                                        if (!r)
                                            continue;
                                        deltaRelationships.push({
                                            id: r.id,
                                            source: r.a_id,
                                            target: r.b_id,
                                            category: r.type,
                                            label: r.label || r.type,
                                            activeFromChapter: r.paragraph_id != null
                                                ? Math.max(1, Math.floor((r.from_story_time || 1000) / 1000))
                                                : Math.round(r.from_story_time || 1),
                                            brokenAtChapter: r.broken_at_chapter ?? undefined,
                                            revealedAtChapter: r.revealed_at_chapter ?? undefined,
                                            isSecret: Boolean(r.is_secret),
                                        });
                                    }
                                }
                                const deltaIssues = changedIssueIds.length > 0
                                    ? contradictionRes.issues.filter((i) => changedIssueIds.includes(i.id))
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
                        db.prepare(`UPDATE jobs SET status = 'pending', attempts = MAX(0, attempts - 1) WHERE id = ?`).run(claimed.id);
                    });
                    await this.runWritingChecksForPendingParagraphs(bookId);
                    this.pausedByBook.set(bookId, modelNotLoadedPause
                        ? {
                            reason: 'model-not-loaded',
                            message: 'Model not loaded - load it in LM Studio',
                        }
                        : {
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
                if (extractionCompletedOk) {
                    this.consecutiveTimeouts.set(bookId, 0);
                }
                // Run classify_scene_time on opening paragraphs (idx <= 2) on first attempt
                if (!isQuickScan &&
                    claimed.attempts === 1 &&
                    claimed.payloadObj.paragraphIdx <= 2 &&
                    extractionPair &&
                    this.onSceneTimeSuggestion &&
                    !this.cancelledJobIds.has(claimed.id)) {
                    const paraData = this.withDb(bookId, (db) => {
                        return db
                            .prepare(`SELECT p.text AS text, s.time_mode AS timeMode
                 FROM paragraphs p
                 JOIN scenes s ON s.id = p.scene_id
                 WHERE p.id = ? AND p.text_hash = ?`)
                            .get(claimed.payloadObj.paragraphId, claimed.payloadObj.textHash);
                    });
                    if (paraData) {
                        try {
                            const suggestion = await (0, classifySceneTime_1.classifySceneTime)({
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
                        }
                        catch {
                            // Ignore secondary classification error
                        }
                    }
                }
                // Run offline nspell spellcheck & optional local LanguageTool on paragraph completion
                if (!this.cancelledJobIds.has(claimed.id)) {
                    try {
                        const paraTextRow = this.withDb(bookId, (db) => db
                            .prepare(`SELECT text, text_hash AS textHash, idx FROM paragraphs WHERE id = ? AND text_hash = ?`)
                            .get(claimed.payloadObj.paragraphId, claimed.payloadObj.textHash));
                        if (paraTextRow) {
                            const spellSettings = this.getSpellGrammarSettings?.() ??
                                this.repo.getSettings().spellGrammar ?? {
                                dictionaryLocale: 'en-US',
                                languageToolEnabled: false,
                                allowFragmentsInFiction: true,
                            };
                            const updatedIssues = await this.withDbAsync(bookId, (db) => (0, checkParagraph_1.checkAndPersistParagraphWritingIssues)({
                                db,
                                sceneId: claimed.payloadObj.sceneId,
                                paragraphId: claimed.payloadObj.paragraphId,
                                paragraphIndex: paraTextRow.idx,
                                text: paraTextRow.text,
                                sourceHash: paraTextRow.textHash,
                                settings: spellSettings,
                                languageTool: this.languageTool,
                            }));
                            this.onWritingIssuesChanged?.({
                                bookId,
                                sceneId: claimed.payloadObj.sceneId,
                                issues: updatedIssues,
                            });
                        }
                    }
                    catch {
                        // Spelling/grammar check is best-effort and never blocks analysis queue
                    }
                }
                // Generate embedding in background ONLY for this changed paragraph
                const embeddingsPair = this.getEmbeddingsProvider?.() || null;
                if (!isQuickScan && embeddingsPair && !this.cancelledJobIds.has(claimed.id)) {
                    try {
                        await this.withDbAsync(bookId, async (db) => {
                            await (0, embeddings_1.embedChangedParagraphs)({
                                db,
                                provider: embeddingsPair.provider,
                                model: embeddingsPair.model,
                                paragraphIds: [claimed.payloadObj.paragraphId],
                            });
                        });
                    }
                    catch {
                        // Embedding generation is best-effort background work
                    }
                }
                if (invalidOutputError) {
                    throw invalidOutputError;
                }
                this.withDb(bookId, (db) => {
                    if (this.cancelledJobIds.has(claimed.id)) {
                        this.cancelledJobIds.delete(claimed.id);
                        db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = ?`).run(claimed.id);
                        return;
                    }
                    db.prepare(`UPDATE jobs SET status = 'completed' WHERE id = ?`).run(claimed.id);
                });
            }
            catch (err) {
                const info = (0, errors_1.classifyProviderError)({
                    err,
                    providerId: extractionPair?.provider.id,
                    model: extractionPair?.model,
                    providerType: extractionPair?.provider.type,
                });
                const errorMsg = info.message || (err instanceof Error ? err.message : String(err));
                const errorReason = (0, timeouts_1.formatReadableErrorReason)(info.kind, errorMsg);
                this.logger?.error('jobQueue', 'paragraph_job_error', err, {
                    bookId,
                    jobId: claimed.id,
                    attempt: claimed.attempts,
                    errorKind: info.kind,
                });
                if (info.kind === 'model-not-loaded') {
                    if (extractionPair) {
                        this.warmupManager.invalidate(extractionPair.provider.id, extractionPair.model);
                    }
                    this.withDb(bookId, (db) => {
                        db.prepare(`UPDATE jobs SET status = 'pending', attempts = MAX(0, attempts - 1) WHERE id = ?`).run(claimed.id);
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
                if (info.kind === 'server-not-running' &&
                    !this.cancelledJobIds.has(claimed.id) &&
                    !this.customAnalyzeHandler &&
                    extractionPair) {
                    const health = await extractionPair.provider
                        .health()
                        .catch(() => ({ ok: false }));
                    if (!health.ok) {
                        this.withDb(bookId, (db) => {
                            db.prepare(`UPDATE jobs SET status = 'pending', attempts = MAX(0, attempts - 1) WHERE id = ?`).run(claimed.id);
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
                        db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = ?`).run(claimed.id);
                        return;
                    }
                    const updatedPayload = {
                        ...claimed.payloadObj,
                        error: errorMsg,
                        errorKind: info.kind,
                        errorReason,
                    };
                    if (info.kind === 'timeout') {
                        const consec = (this.consecutiveTimeouts.get(bookId) ?? 0) + 1;
                        this.consecutiveTimeouts.set(bookId, consec);
                        // Retry timeouts up to 3 times (attempts 1, 2, 3 -> pending; 4th try -> failed)
                        const nextStatus = claimed.attempts < 4 ? 'pending' : 'failed';
                        db.prepare(`UPDATE jobs SET status = ?, payload = ? WHERE id = ?`).run(nextStatus, JSON.stringify(updatedPayload), claimed.id);
                        if (consec >= 3) {
                            pauseTooSlow = true;
                        }
                        else if (nextStatus === 'pending') {
                            retryWaitMs =
                                this.retryBackoffBaseMs * Math.pow(2, claimed.attempts - 1);
                        }
                        return;
                    }
                    this.consecutiveTimeouts.set(bookId, 0);
                    // Model-not-found is terminal; invalid-output / context-overflow / generic transient get 1 retry
                    const maxBeforeFail = info.kind === 'model-not-found' ? 1 : 2;
                    const nextStatus = claimed.attempts < maxBeforeFail ? 'pending' : 'failed';
                    db.prepare(`UPDATE jobs SET status = ?, payload = ? WHERE id = ?`).run(nextStatus, JSON.stringify(updatedPayload), claimed.id);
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
exports.JobQueue = JobQueue;
