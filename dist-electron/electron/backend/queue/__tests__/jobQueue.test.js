"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const db_1 = require("../../db");
const jobQueue_1 = require("../jobQueue");
(0, vitest_1.describe)('Paragraph Change Detection & Persistent JobQueue', () => {
    let tmpDir;
    let repo;
    let bookId;
    let sceneId;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-queue-test-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
        repo.listBooks();
        const book = repo.createBook({
            title: 'Queue Test Book',
            author: 'Tester',
        });
        bookId = book.id;
        sceneId = Object.keys(book.scenes)[0];
    });
    (0, vitest_1.afterEach)(() => {
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('only enqueues changed paragraphs, prioritizes activePid, and marks analyzed_hash', async () => {
        const processedOrder = [];
        const queue = new jobQueue_1.JobQueue({
            repo,
            analyzeHandler: ({ db, payload }) => {
                processedOrder.push(payload.paragraphId);
                db.prepare(`UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ? AND text_hash = ?`).run(payload.textHash, payload.paragraphId, payload.textHash);
            },
        });
        // Initial 3 paragraphs; p2 is active so it gets priority 10
        queue.syncParagraphs({
            bookId,
            sceneId,
            activePid: 'p2',
            paragraphs: [
                { pid: 'p1', idx: 1, text: 'First paragraph.' },
                { pid: 'p2', idx: 2, text: 'Second active paragraph.' },
                { pid: 'p3', idx: 3, text: 'Third paragraph.' },
            ],
        });
        await queue.waitUntilIdle(bookId);
        (0, vitest_1.expect)(processedOrder[0]).toBe('p2');
        (0, vitest_1.expect)(processedOrder).toHaveLength(3);
        // Sync again with no changes -> 0 new jobs enqueued
        processedOrder.length = 0;
        queue.syncParagraphs({
            bookId,
            sceneId,
            activePid: 'p1',
            paragraphs: [
                { pid: 'p1', idx: 1, text: 'First paragraph.' },
                { pid: 'p2', idx: 2, text: 'Second active paragraph.' },
                { pid: 'p3', idx: 3, text: 'Third paragraph.' },
            ],
        });
        await queue.waitUntilIdle(bookId);
        (0, vitest_1.expect)(processedOrder).toHaveLength(0);
        // Edit only p3 -> only p3 enqueued
        queue.syncParagraphs({
            bookId,
            sceneId,
            activePid: 'p3',
            paragraphs: [
                { pid: 'p1', idx: 1, text: 'First paragraph.' },
                { pid: 'p2', idx: 2, text: 'Second active paragraph.' },
                { pid: 'p3', idx: 3, text: 'Third paragraph edited.' },
            ],
        });
        await queue.waitUntilIdle(bookId);
        (0, vitest_1.expect)(processedOrder).toEqual(['p3']);
    });
    (0, vitest_1.it)('cascades deletion of removed paragraphs to facts, issues, events, and relationships', async () => {
        const queue = new jobQueue_1.JobQueue({ repo });
        queue.syncParagraphs({
            bookId,
            sceneId,
            paragraphs: [
                { pid: 'p_keep', idx: 1, text: 'Elena stayed.' },
                { pid: 'p_del', idx: 2, text: 'Elena had blue eyes and met Marcus.' },
            ],
        });
        await queue.waitUntilIdle(bookId);
        // Seed entity, fact, issue, event, relationship tied to p_del
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.exec(`
        INSERT INTO entities (id, name, category) VALUES ('elena', 'Elena', 'character');
        INSERT INTO entities (id, name, category) VALUES ('marcus', 'Marcus', 'character');
        INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, paragraph_id, source_hash, story_time, scope, evidence, status)
        VALUES ('f_del', 'elena', 'Eye Color', 'Blue', 'blue', 'stated', 'p_del', 'h1', 1, 'permanent', 'blue eyes', 'active');
        INSERT INTO issues (id, kind, fact_a_id, status, confidence, explanation, created_at)
        VALUES ('iss_del', 'contradiction', 'f_del', 'open', 0.9, 'test', '2026-01-01');
        INSERT INTO events (id, scene_id, paragraph_id, title, summary, story_time)
        VALUES ('ev_del', '${sceneId}', 'p_del', 'Meeting', 'Met Marcus', 1);
        INSERT INTO relationships (id, a_id, b_id, type, paragraph_id)
        VALUES ('rel_del', 'elena', 'marcus', 'Allies', 'p_del');
      `);
        }
        finally {
            db.close();
        }
        // Remove p_del
        queue.syncParagraphs({
            bookId,
            sceneId,
            paragraphs: [{ pid: 'p_keep', idx: 1, text: 'Elena stayed.' }],
        });
        await queue.waitUntilIdle(bookId);
        const dbCheck = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            (0, vitest_1.expect)(dbCheck.prepare('SELECT COUNT(*) AS c FROM facts WHERE id = ?').get('f_del')).toEqual({ c: 0 });
            (0, vitest_1.expect)(dbCheck.prepare('SELECT COUNT(*) AS c FROM issues WHERE id = ?').get('iss_del')).toEqual({ c: 0 });
            (0, vitest_1.expect)(dbCheck.prepare('SELECT COUNT(*) AS c FROM events WHERE id = ?').get('ev_del')).toEqual({ c: 0 });
            (0, vitest_1.expect)(dbCheck.prepare('SELECT COUNT(*) AS c FROM relationships WHERE id = ?').get('rel_del')).toEqual({ c: 0 });
        }
        finally {
            dbCheck.close();
        }
    });
    (0, vitest_1.it)('coalesces duplicate jobs, cancels stale running/pending jobs on rapid edits, and retries once on failure', async () => {
        let releaseFirstRun;
        const firstRunStarted = new Promise((resolve) => {
            // Used to pause in-flight job while rapid edit arrives
            void resolve;
        });
        void firstRunStarted;
        let calls = 0;
        const queue = new jobQueue_1.JobQueue({
            repo,
            analyzeHandler: async ({ db, payload }) => {
                calls += 1;
                if (calls === 1) {
                    await new Promise((r) => {
                        releaseFirstRun = r;
                    });
                }
                if (payload.textHash && calls === 2) {
                    // Simulate transient failure on first attempt of v2 -> should retry once
                    throw new Error('Temporary model timeout');
                }
                db.prepare(`UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ? AND text_hash = ?`).run(payload.textHash, payload.paragraphId, payload.textHash);
            },
        });
        // Version 1 starts running immediately
        queue.syncParagraphs({
            bookId,
            sceneId,
            activePid: 'p_fast',
            paragraphs: [{ pid: 'p_fast', idx: 1, text: 'Draft version 1' }],
        });
        // Wait a tick for job 1 to enter running state
        await new Promise((r) => setTimeout(r, 20));
        // Rapid edit to Version 2 while Version 1 is still running -> cancels running job 1
        queue.syncParagraphs({
            bookId,
            sceneId,
            activePid: 'p_fast',
            paragraphs: [{ pid: 'p_fast', idx: 1, text: 'Draft version 2' }],
        });
        // Coalesce duplicate Version 2 sync -> should NOT create another pending job
        queue.syncParagraphs({
            bookId,
            sceneId,
            activePid: 'p_fast',
            paragraphs: [{ pid: 'p_fast', idx: 1, text: 'Draft version 2' }],
        });
        releaseFirstRun();
        await queue.waitUntilIdle(bookId);
        const snap = queue.getStatusSnapshot(bookId);
        (0, vitest_1.expect)(snap.pendingCount).toBe(0);
        (0, vitest_1.expect)(snap.runningCount).toBe(0);
        (0, vitest_1.expect)(snap.failedCount).toBe(0);
        // Job 2 failed once (calls === 2) and succeeded on retry (calls === 3)
        (0, vitest_1.expect)(calls).toBe(3);
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            const row = db
                .prepare('SELECT text, text_hash, analyzed_hash, status FROM paragraphs WHERE id = ?')
                .get('p_fast');
            (0, vitest_1.expect)(row.text).toBe('Draft version 2');
            (0, vitest_1.expect)(row.analyzed_hash).toBe(row.text_hash);
            (0, vitest_1.expect)(row.status).toBe('analyzed');
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('recovers interrupted running jobs after a crash and supports rescanChapter / rescanBook', async () => {
        // Seed a paragraph and simulate a job stuck in 'running' status from a crash
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.prepare(`INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status)
         VALUES ('p_crash', ?, 1, 'Recovered text.', 'hash_crash_1', 'pending')`).run(sceneId);
            db.prepare(`INSERT INTO jobs (id, type, payload, status, priority, attempts, created_at)
         VALUES ('job_crashed', 'analyze_paragraph', ?, 'running', 10, 1, ?)`).run(JSON.stringify({
                sceneId,
                paragraphId: 'p_crash',
                paragraphIdx: 1,
                textHash: 'hash_crash_1',
            }), new Date().toISOString());
        }
        finally {
            db.close();
        }
        const queue = new jobQueue_1.JobQueue({ repo });
        queue.resumeBookQueue(bookId);
        await queue.waitUntilIdle(bookId);
        const dbAfter = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            const p = dbAfter
                .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
                .get('p_crash');
            (0, vitest_1.expect)(p.analyzed_hash).toBe('hash_crash_1');
            (0, vitest_1.expect)(p.status).toBe('analyzed');
        }
        finally {
            dbAfter.close();
        }
        // Exercise rescanChapter and rescanBook
        queue.rescanChapter(bookId, 1);
        await queue.waitUntilIdle(bookId);
        queue.rescanBook(bookId);
        await queue.waitUntilIdle(bookId);
        const snap = queue.getStatusSnapshot(bookId);
        (0, vitest_1.expect)(snap.pendingCount).toBe(0);
        (0, vitest_1.expect)(snap.runningCount).toBe(0);
        (0, vitest_1.expect)(snap.jobs.some((j) => j.status === 'completed')).toBe(true);
    });
});
