"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const index_1 = require("../index");
(0, vitest_1.describe)('SQLite Book Storage Layer', () => {
    let tmpDir;
    let repo;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-db-test-'));
        repo = new index_1.SqliteBookRepository(tmpDir);
    });
    (0, vitest_1.afterEach)(() => {
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('enables WAL + foreign keys, runs migrations idempotently, and creates all required tables', () => {
        const dbPath = path_1.default.join(tmpDir, 'books', 'test-schema.mythos');
        const db = (0, index_1.openBookDatabase)(dbPath);
        try {
            const wal = db.pragma('journal_mode', { simple: true });
            const fk = db.pragma('foreign_keys', { simple: true });
            (0, vitest_1.expect)(String(wal).toLowerCase()).toBe('wal');
            (0, vitest_1.expect)(fk).toBe(1);
            const applied = db
                .prepare('SELECT id, name FROM migrations ORDER BY id ASC')
                .all();
            (0, vitest_1.expect)(applied.length).toBe(index_1.MIGRATIONS.length);
            (0, vitest_1.expect)(applied[0].id).toBe(1);
            // Re-running migrations must be idempotent
            (0, vitest_1.expect)((0, index_1.runMigrations)(db)).toEqual([]);
            const tables = db
                .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','shadow') OR type = 'table'")
                .all();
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
                (0, vitest_1.expect)(tableNames.has(tbl)).toBe(true);
            }
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('imports the sample manuscript once with paragraphs, facts, and FTS5 indexing', () => {
        const index = repo.listBooks();
        (0, vitest_1.expect)(index.books.length).toBe(1);
        (0, vitest_1.expect)(index.books[0].id).toBe('book-glass-meridian');
        (0, vitest_1.expect)(index.books[0].title).toBe('The Glass Meridian');
        (0, vitest_1.expect)(fs_1.default.existsSync(path_1.default.join(tmpDir, 'books', 'book-glass-meridian.mythos'))).toBe(true);
        const payload = repo.loadProject();
        (0, vitest_1.expect)(payload.bookTitle).toBe('The Glass Meridian');
        (0, vitest_1.expect)(payload.conflicts.length).toBeGreaterThanOrEqual(1);
        // Check FTS5 search over imported paragraphs
        const ftsHits = repo.searchParagraphsFts('book-glass-meridian', 'lantern');
        (0, vitest_1.expect)(ftsHits.length).toBeGreaterThan(0);
        (0, vitest_1.expect)(ftsHits.some((h) => h.sceneId === 'scene-6' || h.sceneId === 'scene-12')).toBe(true);
        // Check facts & evidence substring integrity
        const db = (0, index_1.openBookDatabase)(repo.bookFilePath('book-glass-meridian'));
        try {
            const facts = db
                .prepare(`SELECT f.attribute, f.value, f.evidence, p.text AS paragraph_text
           FROM facts f
           JOIN paragraphs p ON p.id = f.paragraph_id`)
                .all();
            (0, vitest_1.expect)(facts.length).toBeGreaterThanOrEqual(2);
            for (const fact of facts) {
                (0, vitest_1.expect)(fact.paragraph_text.includes(fact.evidence)).toBe(true);
            }
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('supports createBook, openBook, saveScene with stable paragraph IDs, duplicateBook, exportBook, and deleteBook', async () => {
        // Prevent sample auto-seed side effect confusion by calling listBooks first
        repo.listBooks();
        const created = repo.createBook({
            title: 'Winter Harbor',
            author: 'A. Mercer',
            genre: 'Mystery',
        });
        (0, vitest_1.expect)(created.bookTitle).toBe('Winter Harbor');
        (0, vitest_1.expect)(fs_1.default.existsSync(repo.bookFilePath(created.id))).toBe(true);
        const opened = repo.openBook(created.id);
        (0, vitest_1.expect)(opened).not.toBeNull();
        (0, vitest_1.expect)(opened.bookTitle).toBe('Winter Harbor');
        const sceneId = Object.keys(opened.scenes)[0];
        const scene = opened.scenes[sceneId];
        // Save initial paragraphs via saveScene
        const firstSave = repo.saveScene({
            ...scene,
            contentHtml: '<p>The harbor bell rang three times before fog swallowed the pier.</p><p>Mira checked her brass compass.</p>',
            wordCount: 16,
        }, created.id);
        (0, vitest_1.expect)(firstSave.ok).toBe(true);
        (0, vitest_1.expect)(firstSave.paragraphs?.length).toBe(2);
        const stableP1Id = firstSave.paragraphs[0].id;
        // Edit only paragraph 2; paragraph 1 must keep its exact stable ID
        const secondSave = repo.saveScene({
            ...scene,
            contentHtml: '<p>The harbor bell rang three times before fog swallowed the pier.</p><p>Mira pocketed her silver compass and walked north.</p>',
            wordCount: 19,
        }, created.id);
        (0, vitest_1.expect)(secondSave.paragraphs[0].id).toBe(stableP1Id);
        (0, vitest_1.expect)(secondSave.paragraphs[1].text).toContain('silver compass');
        // FTS5 reflects the updated text and no longer matches removed word "brass"
        (0, vitest_1.expect)(repo.searchParagraphsFts(created.id, 'compass').length).toBe(1);
        (0, vitest_1.expect)(repo.searchParagraphsFts(created.id, 'brass').length).toBe(0);
        // Export Markdown & JSON
        const mdExport = repo.exportBook(created.id, 'markdown');
        (0, vitest_1.expect)(mdExport.ok).toBe(true);
        (0, vitest_1.expect)(mdExport.filename).toBe('winter-harbor.md');
        (0, vitest_1.expect)(mdExport.content).toContain('# Winter Harbor');
        (0, vitest_1.expect)(mdExport.content).toContain('silver compass');
        const jsonExport = repo.exportBook(created.id, 'json');
        (0, vitest_1.expect)(jsonExport.ok).toBe(true);
        (0, vitest_1.expect)(jsonExport.filename).toBe('winter-harbor.json');
        (0, vitest_1.expect)(JSON.parse(jsonExport.content).bookTitle).toBe('Winter Harbor');
        // Duplicate
        const copy = repo.duplicateBook(created.id);
        (0, vitest_1.expect)(copy).not.toBeNull();
        (0, vitest_1.expect)(copy.bookTitle).toBe('Winter Harbor (Copy)');
        (0, vitest_1.expect)(fs_1.default.existsSync(repo.bookFilePath(copy.id))).toBe(true);
        // SaveBook creates automatic backups capped at 5
        const loadedCopy = repo.openBook(copy.id);
        for (let i = 0; i < 6; i++) {
            await repo.saveBook({
                ...loadedCopy,
                bookTitle: `Winter Harbor Copy v${i}`,
            });
        }
        const backupDir = path_1.default.join(tmpDir, 'books', 'backups', copy.id);
        const backups = fs_1.default.readdirSync(backupDir).filter((f) => f.endsWith('.mythos'));
        (0, vitest_1.expect)(backups.length).toBeLessThanOrEqual(5);
        // Delete
        repo.deleteBook(copy.id);
        (0, vitest_1.expect)(fs_1.default.existsSync(repo.bookFilePath(copy.id))).toBe(false);
        const afterDelete = repo.listBooks();
        (0, vitest_1.expect)(afterDelete.books.some((b) => b.id === copy.id)).toBe(false);
    });
});
