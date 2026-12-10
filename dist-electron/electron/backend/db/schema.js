"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LATEST_SCHEMA_VERSION = exports.MIGRATIONS = void 0;
exports.runMigrations = runMigrations;
exports.checkBookIntegrityOnDisk = checkBookIntegrityOnDisk;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
const fs_1 = __importDefault(require("fs"));
exports.MIGRATIONS = [
    {
        id: 1,
        name: '001_initial_book_schema',
        up: (db) => {
            db.exec(`
        CREATE TABLE IF NOT EXISTS books_meta (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          author TEXT NOT NULL,
          genre TEXT,
          cover_variant TEXT NOT NULL DEFAULT 'slate',
          total_chapters INTEGER NOT NULL DEFAULT 1,
          active_scene_id TEXT,
          expanded_node_ids_json TEXT NOT NULL DEFAULT '[]',
          typography_override_json TEXT,
          theme_override TEXT,
          timeline_filters_json TEXT,
          causal_links_json TEXT NOT NULL DEFAULT '[]',
          lore_history_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS parts (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL REFERENCES books_meta(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'part',
          sort_order INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chapters (
          id TEXT PRIMARY KEY,
          part_id TEXT NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          chapter_number INTEGER NOT NULL,
          sort_order INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS scenes (
          id TEXT PRIMARY KEY,
          chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,
          parent_id TEXT NOT NULL,
          title TEXT NOT NULL,
          chapter_number INTEGER NOT NULL,
          sequence_index INTEGER NOT NULL,
          story_time REAL NOT NULL DEFAULT 1,
          time_mode TEXT NOT NULL DEFAULT 'present'
            CHECK (time_mode IN ('present','flashback','flashforward','dream','unknown')),
          pov_entity_id TEXT,
          location_entity_id TEXT,
          dateline TEXT NOT NULL DEFAULT '',
          epigraph TEXT,
          beat_summary TEXT NOT NULL DEFAULT '',
          cast_ids_json TEXT NOT NULL DEFAULT '[]',
          content_html TEXT NOT NULL DEFAULT '<p></p>',
          word_count INTEGER NOT NULL DEFAULT 0,
          spelling_issues_json TEXT NOT NULL DEFAULT '[]'
        );

        CREATE TABLE IF NOT EXISTS paragraphs (
          id TEXT PRIMARY KEY,
          scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
          idx INTEGER NOT NULL,
          text TEXT NOT NULL,
          text_hash TEXT NOT NULL,
          analyzed_hash TEXT,
          status TEXT NOT NULL DEFAULT 'pending'
        );

        CREATE INDEX IF NOT EXISTS idx_paragraphs_scene_idx
          ON paragraphs(scene_id, idx);

        CREATE VIRTUAL TABLE IF NOT EXISTS paragraphs_fts USING fts5(
          paragraph_id UNINDEXED,
          scene_id UNINDEXED,
          text,
          content='paragraphs',
          content_rowid='rowid'
        );

        CREATE TRIGGER IF NOT EXISTS paragraphs_ai AFTER INSERT ON paragraphs BEGIN
          INSERT INTO paragraphs_fts(rowid, paragraph_id, scene_id, text)
          VALUES (new.rowid, new.id, new.scene_id, new.text);
        END;

        CREATE TRIGGER IF NOT EXISTS paragraphs_ad AFTER DELETE ON paragraphs BEGIN
          INSERT INTO paragraphs_fts(paragraphs_fts, rowid, paragraph_id, scene_id, text)
          VALUES ('delete', old.rowid, old.id, old.scene_id, old.text);
        END;

        CREATE TRIGGER IF NOT EXISTS paragraphs_au AFTER UPDATE ON paragraphs BEGIN
          INSERT INTO paragraphs_fts(paragraphs_fts, rowid, paragraph_id, scene_id, text)
          VALUES ('delete', old.rowid, old.id, old.scene_id, old.text);
          INSERT INTO paragraphs_fts(rowid, paragraph_id, scene_id, text)
          VALUES (new.rowid, new.id, new.scene_id, new.text);
        END;

        CREATE TABLE IF NOT EXISTS entities (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          color TEXT NOT NULL DEFAULT '#52525B',
          notes TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL DEFAULT '',
          initials TEXT NOT NULL DEFAULT '',
          data_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS aliases (
          entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
          alias TEXT NOT NULL,
          PRIMARY KEY (entity_id, alias)
        );

        CREATE TABLE IF NOT EXISTS facts (
          id TEXT PRIMARY KEY,
          entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
          attribute TEXT NOT NULL,
          value TEXT NOT NULL,
          value_norm TEXT NOT NULL,
          certainty TEXT NOT NULL DEFAULT 'stated'
            CHECK (certainty IN ('stated','implied','claim','belief')),
          claimed_by TEXT,
          paragraph_id TEXT REFERENCES paragraphs(id) ON DELETE SET NULL,
          source_hash TEXT NOT NULL,
          story_time REAL NOT NULL,
          scope TEXT NOT NULL DEFAULT 'current'
            CHECK (scope IN ('permanent','current','past')),
          evidence TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active','superseded'))
        );

        CREATE INDEX IF NOT EXISTS idx_facts_entity_attr
          ON facts(entity_id, attribute, story_time);

        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          scene_id TEXT REFERENCES scenes(id) ON DELETE SET NULL,
          paragraph_id TEXT REFERENCES paragraphs(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          story_time REAL NOT NULL,
          location_id TEXT,
          chapter_number INTEGER NOT NULL DEFAULT 1,
          track TEXT NOT NULL DEFAULT 'Story event',
          color TEXT NOT NULL DEFAULT '#2F5D62',
          order_index INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS event_participants (
          event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'participant',
          PRIMARY KEY (event_id, entity_id, role)
        );

        CREATE TABLE IF NOT EXISTS relationships (
          id TEXT PRIMARY KEY,
          a_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
          b_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          directed INTEGER NOT NULL DEFAULT 0,
          from_story_time REAL NOT NULL DEFAULT 1,
          to_story_time REAL,
          paragraph_id TEXT REFERENCES paragraphs(id) ON DELETE SET NULL,
          evidence TEXT NOT NULL DEFAULT '',
          label TEXT NOT NULL DEFAULT '',
          broken_at_chapter INTEGER,
          revealed_at_chapter INTEGER,
          is_secret INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS issues (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL DEFAULT 'contradiction',
          fact_a_id TEXT REFERENCES facts(id) ON DELETE SET NULL,
          fact_b_id TEXT REFERENCES facts(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'open'
            CHECK (status IN ('open','resolved','ignored','accepted_as_canon')),
          confidence REAL NOT NULL DEFAULT 1.0,
          explanation TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          extra_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS decisions (
          issue_signature TEXT PRIMARY KEY,
          decision TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chapter_summaries (
          chapter_id TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
          summary TEXT NOT NULL DEFAULT '',
          end_state_json TEXT NOT NULL DEFAULT '{}',
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS embeddings (
          paragraph_id TEXT NOT NULL REFERENCES paragraphs(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          vector BLOB NOT NULL,
          PRIMARY KEY (paragraph_id, model)
        );

        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          payload TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'pending',
          priority INTEGER NOT NULL DEFAULT 0,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
        },
    },
    {
        id: 2,
        name: '002_entity_suggestion_status',
        up: (db) => {
            db.exec(`
        ALTER TABLE entities ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed';
        ALTER TABLE entities ADD COLUMN source_paragraph_id TEXT REFERENCES paragraphs(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_entities_status ON entities(status);
      `);
        },
    },
    {
        id: 3,
        name: '003_contradictions_and_changes',
        up: (db) => {
            db.exec(`
        CREATE TABLE IF NOT EXISTS state_changes (
          id TEXT PRIMARY KEY,
          entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
          attribute TEXT NOT NULL,
          from_value TEXT,
          from_norm TEXT,
          to_value TEXT NOT NULL,
          to_norm TEXT NOT NULL,
          paragraph_id TEXT REFERENCES paragraphs(id) ON DELETE CASCADE,
          scene_id TEXT REFERENCES scenes(id) ON DELETE CASCADE,
          story_time REAL NOT NULL,
          evidence TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_state_changes_entity_attr
          ON state_changes(entity_id, attribute, story_time);

        ALTER TABLE issues ADD COLUMN issue_signature TEXT;
        ALTER TABLE issues ADD COLUMN verdict TEXT NOT NULL DEFAULT 'true_contradiction';
        ALTER TABLE issues ADD COLUMN is_maybe INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE issues ADD COLUMN suggested_fix TEXT;
        ALTER TABLE issues ADD COLUMN scene_id TEXT;
        ALTER TABLE issues ADD COLUMN paragraph_id TEXT;

        CREATE INDEX IF NOT EXISTS idx_issues_signature ON issues(issue_signature);
        CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status, is_maybe);
      `);
        },
    },
    {
        id: 4,
        name: '004_manual_events_origin',
        up: (db) => {
            db.exec(`
        ALTER TABLE events ADD COLUMN origin TEXT NOT NULL DEFAULT 'extracted';
        ALTER TABLE events ADD COLUMN paragraph_idx INTEGER;
        UPDATE events SET origin = 'user' WHERE paragraph_id IS NULL;
        CREATE INDEX IF NOT EXISTS idx_events_origin ON events(origin);
      `);
        },
    },
    {
        id: 5,
        name: '005_hierarchical_summaries',
        up: (db) => {
            db.exec(`
        CREATE TABLE IF NOT EXISTS scene_summaries (
          scene_id TEXT PRIMARY KEY REFERENCES scenes(id) ON DELETE CASCADE,
          summary TEXT NOT NULL DEFAULT '',
          source_hash TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );

        ALTER TABLE chapter_summaries ADD COLUMN source_hash TEXT NOT NULL DEFAULT '';
        ALTER TABLE chapter_summaries ADD COLUMN chapter_number INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE chapter_summaries ADD COLUMN max_story_time REAL NOT NULL DEFAULT 1000;

        ALTER TABLE books_meta ADD COLUMN synopsis TEXT NOT NULL DEFAULT '';
        ALTER TABLE books_meta ADD COLUMN synopsis_hash TEXT NOT NULL DEFAULT '';
        ALTER TABLE books_meta ADD COLUMN synopsis_updated_at TEXT;

        ALTER TABLE embeddings ADD COLUMN text_hash TEXT NOT NULL DEFAULT '';
      `);
        },
    },
    {
        id: 6,
        name: '006_spelling_and_grammar',
        up: (db) => {
            db.exec(`
        CREATE TABLE IF NOT EXISTS book_dictionary (
          word_lower TEXT PRIMARY KEY,
          word TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('custom','ignored')),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS paragraph_writing_issues (
          id TEXT PRIMARY KEY,
          scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
          paragraph_id TEXT NOT NULL REFERENCES paragraphs(id) ON DELETE CASCADE,
          paragraph_idx INTEGER NOT NULL,
          source_hash TEXT NOT NULL,
          issue_type TEXT NOT NULL CHECK (issue_type IN ('spelling','grammar')),
          word TEXT NOT NULL,
          offset INTEGER NOT NULL DEFAULT 0,
          length INTEGER NOT NULL DEFAULT 0,
          suggestions_json TEXT NOT NULL DEFAULT '[]',
          rule TEXT NOT NULL DEFAULT '',
          message TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_writing_issues_scene
          ON paragraph_writing_issues(scene_id, paragraph_idx);
      `);
        },
    },
    {
        id: 7,
        name: '007_inbox_precision_and_series',
        up: (db) => {
            db.exec(`
        ALTER TABLE books_meta ADD COLUMN series_id TEXT;
        ALTER TABLE books_meta ADD COLUMN series_order INTEGER NOT NULL DEFAULT 1;

        CREATE TABLE IF NOT EXISTS precision_feedback (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          accepted_count INTEGER NOT NULL DEFAULT 0,
          ignored_count INTEGER NOT NULL DEFAULT 0,
          intentional_count INTEGER NOT NULL DEFAULT 0,
          tuned_threshold REAL NOT NULL DEFAULT 0.8,
          updated_at TEXT NOT NULL
        );
      `);
        },
    },
];
function runMigrations(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
    const appliedRows = db
        .prepare('SELECT id FROM migrations')
        .all();
    const appliedIds = new Set(appliedRows.map((r) => r.id));
    const newlyApplied = [];
    const insertMigration = db.prepare('INSERT INTO migrations (id, name, applied_at) VALUES (?, ?, ?)');
    for (const migration of exports.MIGRATIONS) {
        if (appliedIds.has(migration.id))
            continue;
        const applyTx = db.transaction(() => {
            migration.up(db);
            insertMigration.run(migration.id, migration.name, new Date().toISOString());
        });
        applyTx();
        newlyApplied.push(migration.id);
    }
    return newlyApplied;
}
exports.LATEST_SCHEMA_VERSION = exports.MIGRATIONS[exports.MIGRATIONS.length - 1].id;
function checkBookIntegrityOnDisk(filePath) {
    if (!fs_1.default.existsSync(filePath)) {
        return {
            ok: false,
            quickCheckResult: 'missing',
            schemaVersion: 0,
            expectedVersion: exports.LATEST_SCHEMA_VERSION,
            error: 'Book database file does not exist.',
        };
    }
    let db = null;
    try {
        db = new better_sqlite3_1.default(filePath, { fileMustExist: true });
        const qcRows = db.pragma('quick_check(10)');
        const qcText = qcRows.map((r) => r.quick_check).filter(Boolean).join('; ') || 'unknown';
        const quickOk = qcRows.length > 0 &&
            qcRows.every((r) => (r.quick_check || '').toLowerCase() === 'ok');
        if (!quickOk) {
            return {
                ok: false,
                quickCheckResult: qcText,
                schemaVersion: 0,
                expectedVersion: exports.LATEST_SCHEMA_VERSION,
                error: `SQLite quick_check failed: ${qcText}`,
            };
        }
        const migrationsTable = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'migrations'")
            .get();
        let schemaVersion = 0;
        if (migrationsTable) {
            const verRow = db
                .prepare('SELECT COALESCE(MAX(id), 0) AS ver FROM migrations')
                .get();
            schemaVersion = verRow?.ver ?? 0;
            if (schemaVersion > exports.LATEST_SCHEMA_VERSION) {
                return {
                    ok: false,
                    quickCheckResult: 'ok',
                    schemaVersion,
                    expectedVersion: exports.LATEST_SCHEMA_VERSION,
                    error: `Book schema version v${schemaVersion} is newer than supported v${exports.LATEST_SCHEMA_VERSION}. Please update Mythos.`,
                };
            }
        }
        // If book has been migrated, ensure core tables exist
        const coreTables = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('books_meta','scenes','paragraphs')")
            .all();
        if (schemaVersion > 0 && coreTables.length < 3) {
            return {
                ok: false,
                quickCheckResult: 'missing-tables',
                schemaVersion,
                expectedVersion: exports.LATEST_SCHEMA_VERSION,
                error: 'Book database is missing required core manuscript tables.',
            };
        }
        return {
            ok: true,
            quickCheckResult: 'ok',
            schemaVersion,
            expectedVersion: exports.LATEST_SCHEMA_VERSION,
        };
    }
    catch (err) {
        return {
            ok: false,
            quickCheckResult: 'corrupt',
            schemaVersion: 0,
            expectedVersion: exports.LATEST_SCHEMA_VERSION,
            error: err instanceof Error ? err.message : String(err),
        };
    }
    finally {
        try {
            db?.close();
        }
        catch {
            // Ignore close error on corrupt DB
        }
    }
}
