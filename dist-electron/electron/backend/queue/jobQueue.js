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
const summaries_1 = require("../pipeline/summaries");
const verifyContradiction_1 = require("../pipeline/verifyContradiction");
const checkParagraph_1 = require("../writing/checkParagraph");
class JobQueue {
    repo;
    customAnalyzeHandler;
    onStatusChanged;
    onSceneTimeSuggestion;
    onSuggestedEntitiesChanged;
    onIssuesChanged;
    onProjectDelta;
    onWritingIssuesChanged;
    languageTool;
    getSpellGrammarSettings;
    getExtractionProvider;
    getVerificationProvider;
    getEmbeddingsProvider;
    getContradictionThreshold;
    chapterIdleDelayMs;
    probeIntervalMs;
    chapterTimers = new Map();
    runningLoops = new Map();
    cancelledJobIds = new Set();
    trackedBooks = new Set();
    pausedByBook = new Map();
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
        this.languageTool = params.languageTool;
        this.getSpellGrammarSettings = params.getSpellGrammarSettings;
        this.getExtractionProvider = params.getExtractionProvider;
        this.getVerificationProvider = params.getVerificationProvider;
        this.getEmbeddingsProvider = params.getEmbeddingsProvider;
        this.getContradictionThreshold = params.getContradictionThreshold;
        this.chapterIdleDelayMs = params.chapterIdleDelayMs ?? 30_000;
        this.probeIntervalMs = params.probeIntervalMs ?? 15_000;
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
    toJobSummary(row) {
        let parsed = {};
        try {
            parsed = JSON.parse(row.payload || '{}');
        }
        catch {
            parsed = {};
        }
        return {
            id: row.id,
            type: row.type,
            sceneId: parsed.sceneId,
            paragraphId: parsed.paragraphId,
            paragraphIdx: parsed.paragraphIdx,
            status: row.status,
            priority: row.priority,
            attempts: row.attempts,
            error: parsed.error,
            createdAt: row.created_at,
        };
    }
    getStatusSnapshot(bookId) {
        const filePath = this.repo.bookFilePath(bookId);
        if (!fs_1.default.existsSync(filePath)) {
            return {
                bookId,
                pendingCount: 0,
                runningCount: 0,
                failedCount: 0,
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
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount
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
         LIMIT 25`)
            .all();
        const pause = this.pausedByBook.get(bookId);
        return {
            bookId,
            pendingCount: counts.pendingCount || 0,
            runningCount: counts.runningCount || 0,
            failedCount: counts.failedCount || 0,
            pausedReason: pause?.reason ?? null,
            pausedMessage: pause?.message ?? null,
            jobs: recentRows.map((r) => this.toJobSummary(r)),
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
            // Cancel running jobs with stale hash for this paragraph
            for (const row of activeRows) {
                if (row.status !== 'running')
                    continue;
                try {
                    const p = JSON.parse(row.payload);
                    if (p.paragraphId === item.pid && (forceNew || p.textHash !== item.textHash)) {
                        cancelStmt.run(row.id);
                        this.cancelledJobIds.add(row.id);
                    }
                }
                catch {
                    // Ignore malformed payload
                }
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
                sceneChapterId = scRow?.chapter_id ?? null;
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
        if (this.unreachableProbeTimer) {
            clearInterval(this.unreachableProbeTimer);
            this.unreachableProbeTimer = null;
        }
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
        const anyUnreachable = Array.from(this.pausedByBook.values()).some((p) => p.reason === 'model-unreachable');
        if (!anyUnreachable && this.unreachableProbeTimer) {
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
        }
        catch {
            return;
        }
        this.resumePausedBooks();
    }
    resumePausedBooks() {
        if (this.disposed)
            return;
        const candidates = new Set([
            ...this.pausedByBook.keys(),
            ...this.trackedBooks,
        ]);
        for (const bookId of candidates) {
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
        while (!this.disposed) {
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
                break;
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
                    db.prepare(`UPDATE jobs SET status = 'running', attempts = ? WHERE id = ?`).run(nextAttempts, next.id);
                    return {
                        ...next,
                        attempts: nextAttempts,
                        payloadObj: JSON.parse(next.payload),
                    };
                });
                return tx();
            });
            if (!claimed) {
                this.pausedByBook.delete(bookId);
                this.stopReachabilityProbeIfIdle();
                this.emitSnapshot(bookId);
                break;
            }
            this.pausedByBook.delete(bookId);
            this.stopReachabilityProbeIfIdle();
            this.emitSnapshot(bookId);
            try {
                let unreachablePause = false;
                await this.withDbAsync(bookId, async (db) => {
                    if (this.customAnalyzeHandler) {
                        await this.customAnalyzeHandler({
                            db,
                            bookId,
                            jobId: claimed.id,
                            payload: claimed.payloadObj,
                        });
                    }
                    else if (extractionPair) {
                        const registry = this.repo.getAttributeRegistry();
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
                        });
                        if (!res.extracted) {
                            const health = await extractionPair.provider.health().catch(() => ({
                                ok: false,
                                error: 'Model unreachable',
                            }));
                            if (!health.ok) {
                                unreachablePause = true;
                                return;
                            }
                        }
                        if (res.suggestedCreated > 0 && this.onSuggestedEntitiesChanged) {
                            this.onSuggestedEntitiesChanged({
                                bookId,
                                suggested: (0, db_1.getSuggestedEntitiesFromDb)(db),
                            });
                        }
                        if (res.extracted && !this.cancelledJobIds.has(claimed.id)) {
                            const verificationPair = this.getVerificationProvider?.() || null;
                            const contradictionRes = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                                db,
                                verificationProvider: verificationPair?.provider ?? null,
                                verificationModel: verificationPair?.model,
                                confidenceThreshold: this.getContradictionThreshold?.() ?? 0.8,
                                registry,
                            });
                            if (this.onIssuesChanged) {
                                this.onIssuesChanged({
                                    bookId,
                                    issues: contradictionRes.issues,
                                });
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
                // If the provider became unreachable, pause without marking paragraph analyzed
                if (unreachablePause) {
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
                    break;
                }
                // Run classify_scene_time on opening paragraphs (idx <= 2) when provider is available
                if (claimed.payloadObj.paragraphIdx <= 2 &&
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
                if (embeddingsPair && !this.cancelledJobIds.has(claimed.id)) {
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
                const errorMsg = err instanceof Error ? err.message : String(err);
                if (!this.cancelledJobIds.has(claimed.id) && !this.customAnalyzeHandler && extractionPair) {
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
                        break;
                    }
                }
                this.withDb(bookId, (db) => {
                    if (this.cancelledJobIds.has(claimed.id)) {
                        this.cancelledJobIds.delete(claimed.id);
                        db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE id = ?`).run(claimed.id);
                        return;
                    }
                    const updatedPayload = {
                        ...claimed.payloadObj,
                        error: errorMsg,
                    };
                    // Run sequentially with one retry (attempts 1 -> retry once, attempts >= 2 -> failed)
                    const nextStatus = claimed.attempts < 2 ? 'pending' : 'failed';
                    db.prepare(`UPDATE jobs SET status = ?, payload = ? WHERE id = ?`).run(nextStatus, JSON.stringify(updatedPayload), claimed.id);
                });
            }
            this.emitSnapshot(bookId);
        }
    }
}
exports.JobQueue = JobQueue;
