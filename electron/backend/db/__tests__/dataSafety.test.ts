import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type { RebuildProgressEvent } from '../../../../src/types/studio';
import { JobQueue } from '../../queue/jobQueue';
import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  SqliteBookRepository,
  checkBookIntegrityOnDisk,
  openBookDatabase,
} from '../index';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createDbAtSchemaVersion(filePath: string, maxVersion: number): void {
  const db = new Database(filePath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const ins = db.prepare(
      'INSERT INTO migrations (id, name, applied_at) VALUES (?, ?, ?)'
    );
    const now = new Date().toISOString();

    for (const m of MIGRATIONS) {
      if (m.id > maxVersion) break;
      m.up(db);
      ins.run(m.id, m.name, now);
    }

    // Seed baseline v1 rows so upgrade migrations preserve real data
    db.prepare(`
      INSERT INTO books_meta (id, title, author, total_chapters, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('book-legacy', 'Legacy Book', 'Old Author', 1, now, now);
    db.prepare(
      'INSERT INTO parts (id, book_id, title, type, sort_order) VALUES (?, ?, ?, ?, ?)'
    ).run('p1', 'book-legacy', 'Part I', 'part', 0);
    db.prepare(
      'INSERT INTO chapters (id, part_id, title, chapter_number, sort_order) VALUES (?, ?, ?, ?, ?)'
    ).run('c1', 'p1', 'Chapter 1', 1, 0);
    db.prepare(`
      INSERT INTO scenes (id, chapter_id, parent_id, title, chapter_number, sequence_index, content_html, word_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('s1', 'c1', 'c1', 'Scene 1', 1, 0, '<p>Legacy prose line.</p>', 3);
    db.prepare(
      'INSERT INTO paragraphs (id, scene_id, idx, text, text_hash) VALUES (?, ?, ?, ?, ?)'
    ).run('para1', 's1', 0, 'Legacy prose line.', 'hash1');
    db.prepare(
      'INSERT INTO entities (id, name, category) VALUES (?, ?, ?)'
    ).run('ent1', 'Elena', 'character');
    db.prepare(
      'INSERT INTO events (id, scene_id, paragraph_id, title, story_time, chapter_number) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('ev-user', null, null, 'Manual Event', 500, 1);
  } finally {
    db.close();
  }
}

describe('Phase 5: Data Safety, Backups, Integrity, Rebuild & Migrations', () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('creates automatic SQLite backups on open and activity, caps at 5, and restores cleanly', async () => {
    const tmpDir = createTempDir('mythos-p5-backups-');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repo = new SqliteBookRepository(tmpDir, { autoBackupIntervalMs: 1 });
    const book = repo.createBook({ title: 'Vaulted Ink', author: 'A. Writer' });
    const sceneId = book.activeSceneId!;

    // Open triggers backup
    await repo.openBookWithBackup(book.id);
    await repo.flushPendingBackups();
    let backups = repo.listBackups(book.id);
    expect(backups.length).toBe(1);
    expect(backups[0].integrityOk).toBe(true);

    // Edit scene and save across >1ms intervals -> triggers automatic activity backups capped at 5
    const savedV1 = {
      ...book.scenes[sceneId],
      contentHtml: '<p>Version ONE safe draft.</p>',
      wordCount: 4,
    };
    repo.saveScene(savedV1, book.id);
    await repo.flushPendingBackups();

    for (let i = 2; i <= 7; i++) {
      await new Promise((r) => setTimeout(r, 5));
      repo.saveScene(
        {
          ...savedV1,
          contentHtml: `<p>Version ${i} edited draft.</p>`,
        },
        book.id
      );
      await repo.flushPendingBackups();
    }

    backups = repo.listBackups(book.id);
    expect(backups.length).toBe(5);
    expect(backups.every((b) => b.integrityOk)).toBe(true);

    // Restore from an older backup (e.g. oldest retained, before latest edit)
    const oldestRetained = backups[backups.length - 1];
    const restored = await repo.restoreBackup(book.id, oldestRetained.filename);
    expect(restored).not.toBeNull();
    expect(restored!.scenes[sceneId].contentHtml).not.toContain('Version 7 edited draft');
  });

  it('detects SQLite corruption via quick_check and future schema versions, and recovers from backup', async () => {
    const tmpDir = createTempDir('mythos-p5-corrupt-');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repo = new SqliteBookRepository(tmpDir);
    const book = repo.createBook({ title: 'Fragile Draft', author: 'Tester' });
    const sceneId = book.activeSceneId!;
    repo.saveScene(
      { ...book.scenes[sceneId], contentHtml: '<p>Clean backup text.</p>', wordCount: 3 },
      book.id
    );
    const backup = await repo.createBackup(book.id);
    expect(backup).not.toBeNull();

    // Corrupt the active .mythos SQLite file directly on disk
    const activePath = repo.bookFilePath(book.id);
    fs.writeFileSync(activePath, 'CORRUPTED_NON_SQLITE_BYTES_XXXX');

    const report = repo.checkBookIntegrity(book.id);
    expect(report.ok).toBe(false);
    expect(report.backups.length).toBeGreaterThanOrEqual(1);
    expect(() => repo.openBook(book.id)).toThrow(/CORRUPT_BOOK:/);

    // Recover using restoreBackup
    const recovered = await repo.restoreBackup(book.id, backup!.filename);
    expect(recovered).not.toBeNull();
    expect(recovered!.scenes[sceneId].contentHtml).toContain('Clean backup text.');
    expect(repo.checkBookIntegrity(book.id).ok).toBe(true);

    // Future schema version check
    const rawDb = new Database(activePath);
    rawDb
      .prepare('INSERT INTO migrations (id, name, applied_at) VALUES (?, ?, ?)')
      .run(999, '999_future', new Date().toISOString());
    rawDb.close();

    const futureReport = repo.checkBookIntegrity(book.id);
    expect(futureReport.ok).toBe(false);
    expect(futureReport.schemaVersion).toBe(999);
    expect(futureReport.expectedVersion).toBe(LATEST_SCHEMA_VERSION);
  });

  it('rebuilds derived analysis from paragraphs with progress, cancel, and resume', async () => {
    const tmpDir = createTempDir('mythos-p5-rebuild-');
    cleanups.push(() =>
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      })
    );

    const repo = new SqliteBookRepository(tmpDir);
    const book = repo.createBook({ title: 'Rebuild Test', author: 'Tester' });
    const sceneId = book.activeSceneId!;
    repo.saveScene(
      {
        ...book.scenes[sceneId],
        contentHtml:
          '<p>Paragraph zero.</p><p>Paragraph one.</p><p>Paragraph two.</p><p>Paragraph three.</p>',
        wordCount: 8,
      },
      book.id
    );

    // Pre-seed stale derived data + a user manual event
    const db = openBookDatabase(repo.bookFilePath(book.id));
    db.prepare(
      'INSERT INTO entities (id, name, category) VALUES (?, ?, ?)'
    ).run('e-stale', 'Stale', 'character');
    db.prepare(
      "INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, source_hash, story_time, evidence) VALUES ('f1','e-stale','eye_color','blue','blue','stated','h',1,'blue')"
    ).run();
    db.prepare(
      "INSERT INTO events (id, title, story_time, chapter_number, origin) VALUES ('ev-user','Keep Me',100,1,'user')"
    ).run();
    db.prepare(
      "INSERT INTO events (id, title, story_time, chapter_number, origin) VALUES ('ev-ai','Wipe Me',200,1,'extracted')"
    ).run();
    db.prepare(
      "UPDATE paragraphs SET analyzed_hash = text_hash, status = 'analyzed'"
    ).run();
    db.close();

    const events: RebuildProgressEvent[] = [];
    const processedPids: string[] = [];
    let cancelAfterTwo = true;
    let queue!: JobQueue;

    queue = new JobQueue({
      repo,
      onRebuildProgress: (ev) => events.push(ev),
      analyzeHandler: async ({ db: jobDb, payload }) => {
        jobDb
          .prepare("UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ?")
          .run(payload.textHash, payload.paragraphId);
        processedPids.push(payload.paragraphId);
        if (cancelAfterTwo && processedPids.length === 2) {
          queue.cancelRebuildAnalysis(book.id);
        }
      },
    });
    cleanups.push(async () => {
      queue.dispose();
      await queue.waitUntilIdle(book.id);
      await repo.flushPendingBackups();
    });

    await queue.startRebuildAnalysis(book.id);
    await queue.waitUntilIdle(book.id);

    // Derived extracted rows wiped while user manual event stays
    const checkDb = openBookDatabase(repo.bookFilePath(book.id));
    const factCnt = (checkDb.prepare('SELECT COUNT(*) AS c FROM facts').get() as { c: number }).c;
    const evRows = checkDb
      .prepare('SELECT id, origin FROM events')
      .all() as Array<{ id: string; origin: string }>;
    checkDb.close();

    expect(factCnt).toBe(0);
    expect(evRows).toEqual([{ id: 'ev-user', origin: 'user' }]);
    expect(processedPids.length).toBe(2);

    const midProg = queue.getRebuildProgress(book.id);
    expect(midProg.state).toBe('cancelled');
    expect(midProg.completedParagraphs).toBe(2);
    expect(midProg.remainingParagraphs).toBe(2);

    // Resume rebuild -> runs ONLY remaining 2 paragraphs without repeating first 2
    cancelAfterTwo = false;
    queue.resumeRebuildAnalysis(book.id);
    await queue.waitUntilIdle(book.id);

    expect(processedPids.length).toBe(4);
    expect(new Set(processedPids).size).toBe(4);
    const finalProg = queue.getRebuildProgress(book.id);
    expect(finalProg.completedParagraphs).toBe(4);
    expect(finalProg.percent).toBe(100);
  });

  it('survives SIGKILL mid-typing without losing committed keystrokes or corrupting SQLite WAL', async () => {
    const tmpDir = createTempDir('mythos-p5-crash-');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repo = new SqliteBookRepository(tmpDir);
    const book = repo.createBook({ title: 'Crash Proof', author: 'Tester' });
    const dbPath = repo.bookFilePath(book.id);
    const sceneId = book.activeSceneId!;

    // Spawn real separate Node child process writing rapid keystroke saves in WAL mode
    const childScript = `
      const Database = require('better-sqlite3');
      const db = new Database(${JSON.stringify(dbPath)});
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      let count = 0;
      function step() {
        count += 1;
        const html = '<p>Keystroke commit #' + count + ' intact.</p>';
        db.transaction(() => {
          db.prepare('UPDATE scenes SET content_html = ?, word_count = ? WHERE id = ?')
            .run(html, 4, ${JSON.stringify(sceneId)});
        })();
        process.stdout.write('SAVED:' + count + '\\n');
        setTimeout(step, 15);
      }
      step();
    `;

    let maxSaved = 0;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', childScript], {
        cwd: process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (buf: Buffer) => {
        const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          if (line.startsWith('SAVED:')) {
            maxSaved = Number(line.slice(6));
            if (maxSaved >= 3) {
              child.kill('SIGKILL');
            }
          }
        }
      });
      child.on('error', reject);
      child.on('exit', () => resolve());
    });

    expect(maxSaved).toBeGreaterThanOrEqual(3);

    // Reopen from fresh repository instance after abrupt SIGKILL
    const integrity = checkBookIntegrityOnDisk(dbPath);
    expect(integrity.ok).toBe(true);
    expect(integrity.quickCheckResult).toBe('ok');

    const freshRepo = new SqliteBookRepository(tmpDir);
    const reopened = freshRepo.openBook(book.id);
    expect(reopened).not.toBeNull();
    expect(reopened!.scenes[sceneId].contentHtml).toContain(
      `Keystroke commit #${maxSaved} intact.`
    );
  });

  it('exports and imports full .mythos copy and JSON packages without clobbering original book', async () => {
    const tmpDir = createTempDir('mythos-p5-pkg-');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repo = new SqliteBookRepository(tmpDir);
    const original = repo.createBook({ title: 'Portable Novel', author: 'J. Doe' });
    const scId = original.activeSceneId!;
    repo.saveScene(
      { ...original.scenes[scId], contentHtml: '<p>Full archive paragraph.</p>', wordCount: 3 },
      original.id
    );

    const mythosExport = await repo.exportBookMythos(original.id);
    expect(mythosExport.ok).toBe(true);
    expect(mythosExport.filename).toBe('portable-novel.mythos');

    const pkgPath = path.join(tmpDir, mythosExport.filename);
    fs.writeFileSync(pkgPath, Buffer.from(mythosExport.contentBase64!, 'base64'));

    const importedFromMythos = await repo.importBookPackage(pkgPath);
    expect(importedFromMythos.id).not.toBe(original.id);
    expect(importedFromMythos.bookTitle).toBe('Portable Novel');
    expect(importedFromMythos.scenes[scId].contentHtml).toContain(
      'Full archive paragraph.'
    );

    // JSON round-trip export & import
    const jsonExport = repo.exportBook(original.id, 'json');
    const jsonPath = path.join(tmpDir, jsonExport.filename);
    fs.writeFileSync(jsonPath, jsonExport.content, 'utf-8');
    const importedFromJson = await repo.importBookPackage(jsonPath);
    expect(importedFromJson.id).not.toBe(original.id);
    expect(importedFromJson.scenes[scId].contentHtml).toContain(
      'Full archive paragraph.'
    );
  });

  it('migrates databases cleanly from every prior schema version (v1 through v6)', () => {
    const tmpDir = createTempDir('mythos-p5-migrations-');
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    for (let ver = 1; ver <= LATEST_SCHEMA_VERSION; ver++) {
      const dbPath = path.join(tmpDir, `book-v${ver}.mythos`);
      createDbAtSchemaVersion(dbPath, ver);

      const db = openBookDatabase(dbPath);
      try {
        const applied = (
          db.prepare('SELECT id FROM migrations ORDER BY id ASC').all() as Array<{
            id: number;
          }>
        ).map((r) => r.id);
        expect(applied).toEqual(MIGRATIONS.map((m) => m.id));

        // Legacy data survived intact across migrations
        const meta = db
          .prepare('SELECT title FROM books_meta LIMIT 1')
          .get() as { title: string };
        expect(meta.title).toBe('Legacy Book');
        const para = db
          .prepare('SELECT text FROM paragraphs WHERE id = ?')
          .get('para1') as { text: string };
        expect(para.text).toBe('Legacy prose line.');
      } finally {
        db.close();
      }

      const integrity = checkBookIntegrityOnDisk(dbPath);
      expect(integrity.ok).toBe(true);
      expect(integrity.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    }
  });
});
