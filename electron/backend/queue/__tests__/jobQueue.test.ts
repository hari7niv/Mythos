import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBookRepository, openBookDatabase } from '../../db';
import type { LLMProvider } from '../../providers/types';
import { JobQueue, type AnalyzeParagraphHandler } from '../jobQueue';

const testStubAnalyzer: AnalyzeParagraphHandler = ({ db, payload }) => {
  db.prepare(
    `UPDATE paragraphs
     SET analyzed_hash = ?, status = 'analyzed'
     WHERE id = ? AND text_hash = ?`
  ).run(payload.textHash, payload.paragraphId, payload.textHash);
};

describe('Paragraph Change Detection & Persistent JobQueue', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;
  let bookId: string;
  let sceneId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-queue-test-'));
    repo = new SqliteBookRepository(tmpDir);
    repo.listBooks();
    const book = repo.createBook({
      title: 'Queue Test Book',
      author: 'Tester',
    });
    bookId = book.id;
    sceneId = Object.keys(book.scenes)[0];
  });

  afterEach(async () => {
    await repo.flushPendingBackups();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('only enqueues changed paragraphs, prioritizes activePid, and marks analyzed_hash', async () => {
    const processedOrder: string[] = [];
    const queue = new JobQueue({
      repo,
      analyzeHandler: ({ db, payload }) => {
        processedOrder.push(payload.paragraphId);
        db.prepare(
          `UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ? AND text_hash = ?`
        ).run(payload.textHash, payload.paragraphId, payload.textHash);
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
    expect(processedOrder[0]).toBe('p2');
    expect(processedOrder).toHaveLength(3);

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
    expect(processedOrder).toHaveLength(0);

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
    expect(processedOrder).toEqual(['p3']);
  });

  it('cascades deletion of removed paragraphs to facts, issues, events, and relationships', async () => {
    const queue = new JobQueue({ repo, analyzeHandler: testStubAnalyzer });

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
    const db = openBookDatabase(repo.bookFilePath(bookId));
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
    } finally {
      db.close();
    }

    // Remove p_del
    queue.syncParagraphs({
      bookId,
      sceneId,
      paragraphs: [{ pid: 'p_keep', idx: 1, text: 'Elena stayed.' }],
    });
    await queue.waitUntilIdle(bookId);

    const dbCheck = openBookDatabase(repo.bookFilePath(bookId));
    try {
      expect(
        dbCheck.prepare('SELECT COUNT(*) AS c FROM facts WHERE id = ?').get('f_del')
      ).toEqual({ c: 0 });
      expect(
        dbCheck.prepare('SELECT COUNT(*) AS c FROM issues WHERE id = ?').get('iss_del')
      ).toEqual({ c: 0 });
      expect(
        dbCheck.prepare('SELECT COUNT(*) AS c FROM events WHERE id = ?').get('ev_del')
      ).toEqual({ c: 0 });
      expect(
        dbCheck.prepare('SELECT COUNT(*) AS c FROM relationships WHERE id = ?').get('rel_del')
      ).toEqual({ c: 0 });
    } finally {
      dbCheck.close();
    }
  });

  it('coalesces duplicate jobs, cancels stale running/pending jobs on rapid edits, and retries once on failure', async () => {
    let releaseFirstRun!: () => void;
    const firstRunStarted = new Promise<void>((resolve) => {
      // Used to pause in-flight job while rapid edit arrives
      void resolve;
    });
    void firstRunStarted;

    let calls = 0;
    const queue = new JobQueue({
      repo,
      analyzeHandler: async ({ db, payload }) => {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((r) => {
            releaseFirstRun = r;
          });
        }
        if (payload.textHash && calls === 2) {
          // Simulate transient failure on first attempt of v2 -> should retry once
          throw new Error('Temporary model timeout');
        }
        db.prepare(
          `UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ? AND text_hash = ?`
        ).run(payload.textHash, payload.paragraphId, payload.textHash);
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
    expect(snap.pendingCount).toBe(0);
    expect(snap.runningCount).toBe(0);
    expect(snap.failedCount).toBe(0);

    // Job 2 failed once (calls === 2) and succeeded on retry (calls === 3)
    expect(calls).toBe(3);

    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const row = db
        .prepare('SELECT text, text_hash, analyzed_hash, status FROM paragraphs WHERE id = ?')
        .get('p_fast') as {
        text: string;
        text_hash: string;
        analyzed_hash: string;
        status: string;
      };
      expect(row.text).toBe('Draft version 2');
      expect(row.analyzed_hash).toBe(row.text_hash);
      expect(row.status).toBe('analyzed');
    } finally {
      db.close();
    }
  });

  it('recovers interrupted running jobs after a crash and supports rescanChapter / rescanBook', async () => {
    // Seed a paragraph and simulate a job stuck in 'running' status from a crash
    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      db.prepare(
        `INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status)
         VALUES ('p_crash', ?, 1, 'Recovered text.', 'hash_crash_1', 'pending')`
      ).run(sceneId);
      db.prepare(
        `INSERT INTO jobs (id, type, payload, status, priority, attempts, created_at)
         VALUES ('job_crashed', 'analyze_paragraph', ?, 'running', 10, 1, ?)`
      ).run(
        JSON.stringify({
          sceneId,
          paragraphId: 'p_crash',
          paragraphIdx: 1,
          textHash: 'hash_crash_1',
        }),
        new Date().toISOString()
      );
    } finally {
      db.close();
    }

    const queue = new JobQueue({ repo, analyzeHandler: testStubAnalyzer });
    queue.resumeBookQueue(bookId);
    await queue.waitUntilIdle(bookId);

    const dbAfter = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const p = dbAfter
        .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
        .get('p_crash') as { analyzed_hash: string; status: string };
      expect(p.analyzed_hash).toBe('hash_crash_1');
      expect(p.status).toBe('analyzed');
    } finally {
      dbAfter.close();
    }

    // Exercise rescanChapter and rescanBook
    queue.rescanChapter(bookId, 1);
    await queue.waitUntilIdle(bookId);
    queue.rescanBook(bookId);
    await queue.waitUntilIdle(bookId);

    const snap = queue.getStatusSnapshot(bookId);
    expect(snap.pendingCount).toBe(0);
    expect(snap.runningCount).toBe(0);
    expect(snap.jobs.some((j) => j.status === 'completed')).toBe(true);
  });

  it('never marks paragraphs analyzed when no model is configured or model is unreachable, and auto-resumes when healthy', async () => {
    // 1. No model configured -> pauses with 'no-model' and leaves paragraph pending
    let configuredProvider: LLMProvider | null = null;
    let serverReachable = false;
    const snapshots: Array<{ pausedReason?: string | null; pausedMessage?: string | null }> = [];

    const mockProvider: LLMProvider = {
      id: 'mock-ext',
      name: 'Mock',
      type: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      listModels: async () => [{ id: 'm1', name: 'm1' }],
      generateJSON: async (schema) => {
        if (!serverReachable) {
          throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
        }
        return schema.parse({
          entities_mentioned: [],
          facts: [],
          events: [],
          relationships: [],
          state_changes: [],
        });
      },
      chat: async () => '',
      embed: async () => [],
      health: async () => ({
        ok: serverReachable,
        latencyMs: 1,
        error: serverReachable ? undefined : 'ECONNREFUSED',
        checkedAt: new Date().toISOString(),
      }),
    };

    const queue = new JobQueue({
      repo,
      probeIntervalMs: 40,
      getExtractionProvider: () =>
        configuredProvider ? { provider: configuredProvider, model: 'm1' } : null,
      onStatusChanged: (s) =>
        snapshots.push({
          pausedReason: s.pausedReason,
          pausedMessage: s.pausedMessage,
        }),
    });

    try {
      queue.syncParagraphs({
        bookId,
        sceneId,
        paragraphs: [{ pid: 'p_wait', idx: 1, text: 'Elena watched the tide.' }],
      });
      await queue.waitUntilIdle(bookId);

      const snapNoModel = queue.getStatusSnapshot(bookId);
      expect(snapNoModel.pendingCount).toBe(1);
      expect(snapNoModel.pausedReason).toBe('no-model');
      expect(snapNoModel.pausedMessage).toBe('No model configured');

      const db1 = openBookDatabase(repo.bookFilePath(bookId));
      try {
        const p1 = db1
          .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
          .get('p_wait') as { analyzed_hash: string | null; status: string };
        expect(p1.analyzed_hash).toBeNull();
        expect(p1.status).toBe('pending');
      } finally {
        db1.close();
      }

      // 2. Model configured but unreachable -> pauses with 'model-unreachable'
      configuredProvider = mockProvider;
      queue.resumePausedBooks();
      await queue.waitUntilIdle(bookId);

      const snapUnreachable = queue.getStatusSnapshot(bookId);
      expect(snapUnreachable.pendingCount).toBe(1);
      expect(snapUnreachable.pausedReason).toBe('model-unreachable');
      expect(snapUnreachable.pausedMessage).toBe('Model unreachable');

      // 3. Provider becomes healthy -> probe auto-resumes and completes paragraph
      serverReachable = true;
      await new Promise((r) => setTimeout(r, 150));
      await queue.waitUntilIdle(bookId);

      const snapDone = queue.getStatusSnapshot(bookId);
      expect(snapDone.pendingCount).toBe(0);
      expect(snapDone.pausedReason).toBeNull();

      const db2 = openBookDatabase(repo.bookFilePath(bookId));
      try {
        const p2 = db2
          .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
          .get('p_wait') as { analyzed_hash: string | null; status: string };
        expect(p2.analyzed_hash).toBeTruthy();
        expect(p2.status).toBe('analyzed');
      } finally {
        db2.close();
      }
    } finally {
      queue.dispose();
    }
  });

  it('enqueues paragraphs already written by saveScene when analyzed_hash is null and guards missing scene FK', async () => {
    const book = repo.openBook(bookId)!;
    const baseScene = book.scenes[sceneId];

    // Missing scene row before saveBook lands must not throw FK error
    const missingSave = repo.saveScene(
      {
        ...baseScene,
        id: 'scene-not-yet-persisted',
        contentHtml: '<p data-pid="p_race">Typed early.</p>',
      },
      bookId
    );
    expect(missingSave.ok).toBe(false);

    // saveScene writes paragraph with analyzed_hash = null and status = 'pending'
    const firstSave = repo.saveScene(
      {
        ...baseScene,
        contentHtml: '<p data-pid="p_typed">Elena opened her green eyes.</p>',
        wordCount: 5,
      },
      bookId
    );
    expect(firstSave.ok).toBe(true);

    const processed: string[] = [];
    const queue = new JobQueue({
      repo,
      analyzeHandler: ({ db, payload }) => {
        processed.push(payload.paragraphId);
        testStubAnalyzer({ db, bookId, jobId: '', payload });
      },
    });
    try {
      queue.syncParagraphs({
        bookId,
        sceneId,
        activePid: 'p_typed',
        paragraphs: [
          { pid: 'p_typed', idx: 1, text: 'Elena opened her green eyes.' },
        ],
      });
      await queue.waitUntilIdle(bookId);
      expect(processed).toEqual(['p_typed']);

      // Re-syncing identical analyzed text must not re-enqueue
      queue.syncParagraphs({
        bookId,
        sceneId,
        activePid: 'p_typed',
        paragraphs: [
          { pid: 'p_typed', idx: 1, text: 'Elena opened her green eyes.' },
        ],
      });
      await queue.waitUntilIdle(bookId);
      expect(processed).toEqual(['p_typed']);
    } finally {
      queue.dispose();
    }
  });
});
