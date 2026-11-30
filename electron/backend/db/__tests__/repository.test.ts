import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MIGRATIONS,
  SqliteBookRepository,
  openBookDatabase,
  runMigrations,
} from '../index';

describe('SQLite Book Storage Layer', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-db-test-'));
    repo = new SqliteBookRepository(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enables WAL + foreign keys, runs migrations idempotently, and creates all required tables', () => {
    const dbPath = path.join(tmpDir, 'books', 'test-schema.mythos');
    const db = openBookDatabase(dbPath);

    try {
      const wal = db.pragma('journal_mode', { simple: true });
      const fk = db.pragma('foreign_keys', { simple: true });
      expect(String(wal).toLowerCase()).toBe('wal');
      expect(fk).toBe(1);

      const applied = db
        .prepare('SELECT id, name FROM migrations ORDER BY id ASC')
        .all() as Array<{ id: number; name: string }>;
      expect(applied.length).toBe(MIGRATIONS.length);
      expect(applied[0].id).toBe(1);

      // Re-running migrations must be idempotent
      expect(runMigrations(db)).toEqual([]);

      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type IN ('table','shadow') OR type = 'table'"
        )
        .all() as Array<{ name: string }>;
      const tableNames = new Set(tables.map((t) => t.name));

      const requiredTables = [
        'migrations',
        'books_meta',
        'parts',
        'chapters',
        'scenes',
        'paragraphs',
        'paragraphs_fts',
        'entities',
        'aliases',
        'facts',
        'events',
        'event_participants',
        'relationships',
        'issues',
        'decisions',
        'chapter_summaries',
        'embeddings',
        'jobs',
        'settings',
      ];

      for (const tbl of requiredTables) {
        expect(tableNames.has(tbl)).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it('imports the sample manuscript once with paragraphs, facts, and FTS5 indexing', () => {
    const index = repo.listBooks();
    expect(index.books.length).toBe(1);
    expect(index.books[0].id).toBe('book-glass-meridian');
    expect(index.books[0].title).toBe('The Glass Meridian');
    expect(
      fs.existsSync(path.join(tmpDir, 'books', 'book-glass-meridian.mythos'))
    ).toBe(true);

    const payload = repo.loadProject();
    expect(payload.bookTitle).toBe('The Glass Meridian');
    expect(payload.conflicts.length).toBeGreaterThanOrEqual(1);

    // Check FTS5 search over imported paragraphs
    const ftsHits = repo.searchParagraphsFts('book-glass-meridian', 'lantern');
    expect(ftsHits.length).toBeGreaterThan(0);
    expect(ftsHits.some((h) => h.sceneId === 'scene-6' || h.sceneId === 'scene-12')).toBe(
      true
    );

    // Check facts & evidence substring integrity
    const db = openBookDatabase(repo.bookFilePath('book-glass-meridian'));
    try {
      const facts = db
        .prepare(
          `SELECT f.attribute, f.value, f.evidence, p.text AS paragraph_text
           FROM facts f
           JOIN paragraphs p ON p.id = f.paragraph_id`
        )
        .all() as Array<{
          attribute: string;
          value: string;
          evidence: string;
          paragraph_text: string;
        }>;
      expect(facts.length).toBeGreaterThanOrEqual(2);
      for (const fact of facts) {
        expect(fact.paragraph_text.includes(fact.evidence)).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it('supports createBook, openBook, saveScene with stable paragraph IDs, duplicateBook, exportBook, and deleteBook', async () => {
    // Prevent sample auto-seed side effect confusion by calling listBooks first
    repo.listBooks();

    const created = repo.createBook({
      title: 'Winter Harbor',
      author: 'A. Mercer',
      genre: 'Mystery',
    });

    expect(created.bookTitle).toBe('Winter Harbor');
    expect(fs.existsSync(repo.bookFilePath(created.id))).toBe(true);

    const opened = repo.openBook(created.id);
    expect(opened).not.toBeNull();
    expect(opened!.bookTitle).toBe('Winter Harbor');

    const sceneId = Object.keys(opened!.scenes)[0];
    const scene = opened!.scenes[sceneId];

    // Save initial paragraphs via saveScene
    const firstSave = repo.saveScene(
      {
        ...scene,
        contentHtml:
          '<p>The harbor bell rang three times before fog swallowed the pier.</p><p>Mira checked her brass compass.</p>',
        wordCount: 16,
      },
      created.id
    );
    expect(firstSave.ok).toBe(true);
    expect(firstSave.paragraphs?.length).toBe(2);
    const stableP1Id = firstSave.paragraphs![0].id;

    // Edit only paragraph 2; paragraph 1 must keep its exact stable ID
    const secondSave = repo.saveScene(
      {
        ...scene,
        contentHtml:
          '<p>The harbor bell rang three times before fog swallowed the pier.</p><p>Mira pocketed her silver compass and walked north.</p>',
        wordCount: 19,
      },
      created.id
    );
    expect(secondSave.paragraphs![0].id).toBe(stableP1Id);
    expect(secondSave.paragraphs![1].text).toContain('silver compass');

    // FTS5 reflects the updated text and no longer matches removed word "brass"
    expect(repo.searchParagraphsFts(created.id, 'compass').length).toBe(1);
    expect(repo.searchParagraphsFts(created.id, 'brass').length).toBe(0);

    // Export Markdown & JSON
    const mdExport = repo.exportBook(created.id, 'markdown');
    expect(mdExport.ok).toBe(true);
    expect(mdExport.filename).toBe('winter-harbor.md');
    expect(mdExport.content).toContain('# Winter Harbor');
    expect(mdExport.content).toContain('silver compass');

    const jsonExport = repo.exportBook(created.id, 'json');
    expect(jsonExport.ok).toBe(true);
    expect(jsonExport.filename).toBe('winter-harbor.json');
    expect(JSON.parse(jsonExport.content).bookTitle).toBe('Winter Harbor');

    // Duplicate
    const copy = repo.duplicateBook(created.id);
    expect(copy).not.toBeNull();
    expect(copy!.bookTitle).toBe('Winter Harbor (Copy)');
    expect(fs.existsSync(repo.bookFilePath(copy!.id))).toBe(true);

    // SaveBook creates automatic backups capped at 5
    const loadedCopy = repo.openBook(copy!.id)!;
    for (let i = 0; i < 6; i++) {
      await repo.saveBook({
        ...loadedCopy,
        bookTitle: `Winter Harbor Copy v${i}`,
      });
    }
    const backupDir = path.join(tmpDir, 'books', 'backups', copy!.id);
    const backups = fs.readdirSync(backupDir).filter((f) => f.endsWith('.mythos'));
    expect(backups.length).toBeLessThanOrEqual(5);

    // Delete
    repo.deleteBook(copy!.id);
    expect(fs.existsSync(repo.bookFilePath(copy!.id))).toBe(false);
    const afterDelete = repo.listBooks();
    expect(afterDelete.books.some((b) => b.id === copy!.id)).toBe(false);
  });
});
