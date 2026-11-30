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
const index_1 = require("../index");
(0, vitest_1.describe)('Fact Store, Attribute Registry, State Queries & Dossier', () => {
    let tmpDir;
    let repo;
    let bookId;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-facts-test-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
        repo.listBooks(); // Imports sample book: book-glass-meridian
        bookId = 'book-glass-meridian';
    });
    (0, vitest_1.afterEach)(() => {
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('seeds attribute registry with traits/states/mutables, persists user extensions, and normalizes synonyms', () => {
        const store = new index_1.AttributeRegistryStore(tmpDir);
        const cfg = store.readConfig();
        const keys = new Set(cfg.attributes.map((a) => a.key));
        for (const expected of [
            'eye_color',
            'hair_color',
            'height',
            'build',
            'scar/mark',
            'birthplace',
            'status',
            'location',
            'holding/inventory',
            'injury',
            'age',
            'occupation',
            'allegiance',
            'title',
        ]) {
            (0, vitest_1.expect)(keys.has(expected)).toBe(true);
        }
        const statusDef = cfg.attributes.find((a) => a.key === 'status');
        (0, vitest_1.expect)(statusDef.terminalValues).toContain('dead');
        // Synonym normalization
        (0, vitest_1.expect)((0, index_1.normalizeValue)('eye_color', 'Emerald', cfg)).toBe('green');
        (0, vitest_1.expect)((0, index_1.normalizeValue)('Eye Color', 'jade', cfg)).toBe('green');
        (0, vitest_1.expect)((0, index_1.normalizeValue)('hair_color', 'Raven', cfg)).toBe('black');
        (0, vitest_1.expect)((0, index_1.normalizeValue)('hair_color', 'raven black', cfg)).toBe('black');
        (0, vitest_1.expect)((0, index_1.normalizeValue)('status', 'Deceased', cfg)).toBe('dead');
        // User-extensible via JSON config
        const updated = store.writeConfig({
            ...cfg,
            attributes: [
                ...cfg.attributes,
                {
                    key: 'aura',
                    label: 'Aura',
                    kind: 'state',
                    cardinality: 'single',
                    aliases: ['magical_aura'],
                    synonyms: { cerulean: 'blue' },
                    terminalValues: [],
                },
            ],
        });
        (0, vitest_1.expect)((0, index_1.normalizeValue)('magical_aura', 'Cerulean', updated)).toBe('blue');
        (0, vitest_1.expect)(fs_1.default.existsSync(path_1.default.join(tmpDir, 'attribute-registry.json'))).toBe(true);
    });
    (0, vitest_1.it)('handles supersede logic by story_time, multi-cardinality preservation, and terminal status rules', () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            // Single-cardinality state supersedes older state by story_time
            const f1 = (0, index_1.upsertFact)(db, {
                entityId: 'marcus',
                attribute: 'location',
                value: 'Inn',
                certainty: 'stated',
                storyTime: 1000,
                evidence: 'Inn',
            });
            const f2 = (0, index_1.upsertFact)(db, {
                entityId: 'marcus',
                attribute: 'location',
                value: 'Harbor',
                certainty: 'stated',
                storyTime: 2000,
                evidence: 'Harbor',
            });
            const status1 = db.prepare('SELECT status FROM facts WHERE id = ?').get(f1.id).status;
            const status2 = db.prepare('SELECT status FROM facts WHERE id = ?').get(f2.id).status;
            (0, vitest_1.expect)(status1).toBe('superseded');
            (0, vitest_1.expect)(status2).toBe('active');
            (0, vitest_1.expect)((0, index_1.getStateAt)(db, 'marcus', 1500).attributes['location']?.value).toBe('Inn');
            (0, vitest_1.expect)((0, index_1.getStateAt)(db, 'marcus', 2500).attributes['location']?.value).toBe('Harbor');
            // Multi-cardinality holding/inventory retains multiple distinct active items
            (0, index_1.upsertFact)(db, {
                entityId: 'marcus',
                attribute: 'holding/inventory',
                value: 'Brass Compass',
                certainty: 'stated',
                storyTime: 2100,
                evidence: 'Brass Compass',
            });
            const multiSnap = (0, index_1.getStateAt)(db, 'marcus', 3000);
            const carriedValues = (multiSnap.multiAttributes?.['holding/inventory'] || []).map((x) => x.valueNorm);
            (0, vitest_1.expect)(carriedValues).toContain('silver key');
            (0, vitest_1.expect)(carriedValues).toContain('brass compass');
            // Terminal status ("dead") cannot be silently superseded by later non-terminal status
            const deadFact = (0, index_1.upsertFact)(db, {
                entityId: 'marcus',
                attribute: 'status',
                value: 'Deceased',
                certainty: 'stated',
                storyTime: 5000,
                evidence: 'deceased',
            });
            (0, vitest_1.expect)(deadFact.valueNorm).toBe('dead');
            const postMortem = (0, index_1.upsertFact)(db, {
                entityId: 'marcus',
                attribute: 'status',
                value: 'Alive',
                certainty: 'stated',
                storyTime: 6000,
                evidence: 'alive',
            });
            const deadStatusInDb = db.prepare('SELECT status FROM facts WHERE id = ?').get(deadFact.id).status;
            const postMortemStatusInDb = db.prepare('SELECT status FROM facts WHERE id = ?').get(postMortem.id).status;
            (0, vitest_1.expect)(deadStatusInDb).toBe('active');
            (0, vitest_1.expect)(postMortemStatusInDb).toBe('active');
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('distinguishes permanent traits from temporal states and preserves flashback ordering', () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            // Establish a permanent trait in Ch. 4 (storyTime = 4000) and a mutable/state in Ch. 2 (2000) & Ch. 4 (4000)
            (0, index_1.upsertFact)(db, {
                entityId: 'sera',
                attribute: 'hair_color',
                value: 'Raven',
                certainty: 'stated',
                storyTime: 4000,
                evidence: 'raven hair',
            });
            (0, index_1.upsertFact)(db, {
                entityId: 'sera',
                attribute: 'location',
                value: 'Apothecary',
                certainty: 'stated',
                storyTime: 2000,
                evidence: 'Apothecary',
            });
            (0, index_1.upsertFact)(db, {
                entityId: 'sera',
                attribute: 'location',
                value: 'Bell Tower',
                certainty: 'stated',
                storyTime: 4000,
                evidence: 'Bell Tower',
            });
            // Now insert an out-of-order flashback fact at storyTime = 500 AFTER Bell Tower (4000) exists
            const flashbackLoc = (0, index_1.upsertFact)(db, {
                entityId: 'sera',
                attribute: 'location',
                value: 'Old Orphanage',
                certainty: 'stated',
                storyTime: 500,
                evidence: 'Old Orphanage',
            });
            // Flashback should NOT clobber Bell Tower (4000) as timeline head
            (0, vitest_1.expect)(flashbackLoc.status).toBe('superseded');
            // Flashback query (storyTime = 500):
            // - Permanent trait hair_color ("Raven" -> "black") STILL applies at all times!
            // - Flashback location is "Old Orphanage"
            // - Future Ch. 2/4 locations do NOT leak into flashback
            const atFlashback = (0, index_1.getStateAt)(db, 'sera', 500);
            (0, vitest_1.expect)(atFlashback.attributes['hair_color']?.valueNorm).toBe('black');
            (0, vitest_1.expect)(atFlashback.attributes['location']?.value).toBe('Old Orphanage');
            // Before flashback (storyTime = 100): trait still applies, location does not
            const beforeFlashback = (0, index_1.getStateAt)(db, 'sera', 100);
            (0, vitest_1.expect)(beforeFlashback.attributes['hair_color']?.valueNorm).toBe('black');
            (0, vitest_1.expect)(beforeFlashback.attributes['location']).toBeUndefined();
            // Forward scrub checkpoints
            (0, vitest_1.expect)((0, index_1.getStateAt)(db, 'sera', 2500).attributes['location']?.value).toBe('Apothecary');
            (0, vitest_1.expect)((0, index_1.getStateAt)(db, 'sera', 5000).attributes['location']?.value).toBe('Bell Tower');
            // Conflicting permanent trait values BOTH stay active (no silent supersede)
            const hairConflict = (0, index_1.upsertFact)(db, {
                entityId: 'sera',
                attribute: 'hair_color',
                value: 'Auburn',
                certainty: 'stated',
                storyTime: 8000,
                evidence: 'auburn hair',
            });
            (0, vitest_1.expect)(hairConflict.supersededIds).toHaveLength(0);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('builds entity dossier respecting upToStoryTime scrubber, evidence links, and claim isolation', () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            const sc1P1 = db
                .prepare('SELECT id, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 1')
                .get('scene-1');
            const sc4P1 = db
                .prepare('SELECT id, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 1')
                .get('scene-4');
            const sc1Time = db.prepare('SELECT story_time FROM scenes WHERE id = ?').get('scene-1').story_time;
            const sc4Time = db.prepare('SELECT story_time FROM scenes WHERE id = ?').get('scene-4').story_time;
            // Narrator fact in Ch. 1
            (0, index_1.upsertFact)(db, {
                entityId: 'elena',
                attribute: 'location',
                value: 'Glass Citadel',
                certainty: 'stated',
                paragraphId: sc1P1.id,
                sourceHash: sc1P1.text_hash,
                storyTime: sc1Time,
                evidence: 'prism gallery',
            });
            // Narrator state change in Ch. 4
            (0, index_1.upsertFact)(db, {
                entityId: 'elena',
                attribute: 'location',
                value: 'Pier Nine',
                certainty: 'stated',
                paragraphId: sc4P1.id,
                sourceHash: sc4P1.text_hash,
                storyTime: sc4Time,
                evidence: 'Pier Nine',
            });
            // Dialogue claim by Marcus in Ch. 1 -> must NOT become canon state, shown separately as claim
            (0, index_1.upsertFact)(db, {
                entityId: 'elena',
                attribute: 'eye_color',
                value: 'Violet',
                certainty: 'claim',
                claimedBy: 'marcus',
                paragraphId: sc1P1.id,
                sourceHash: sc1P1.text_hash,
                storyTime: sc1Time,
                evidence: 'blue eyes',
            });
            // Scrub to Chapter 1 (sc1Time)
            const dossierCh1 = (0, index_1.getEntityDossier)(db, 'elena', sc1Time, index_1.DEFAULT_ATTRIBUTE_REGISTRY);
            (0, vitest_1.expect)(dossierCh1).not.toBeNull();
            // Trait shows canon blue eyes (NOT Marcus's Violet claim) with evidence & chapter link
            const eyeTrait = dossierCh1.traits.find((t) => t.attribute === 'eye_color');
            (0, vitest_1.expect)(eyeTrait.valueNorm).toBe('blue');
            (0, vitest_1.expect)(eyeTrait.evidence).toBe('blue eyes');
            (0, vitest_1.expect)(eyeTrait.chapterNumber).toBe(1);
            (0, vitest_1.expect)(eyeTrait.sceneId).toBe('scene-1');
            (0, vitest_1.expect)(eyeTrait.paragraphIndex).toBe(1);
            // Canon state at Ch. 1 is Glass Citadel (NOT Pier Nine from Ch. 4)
            const locCh1 = dossierCh1.states.find((s) => s.attribute === 'location');
            (0, vitest_1.expect)(locCh1.value).toBe('Glass Citadel');
            (0, vitest_1.expect)(locCh1.chapterNumber).toBe(1);
            // Claims stored separately as "what X says"
            (0, vitest_1.expect)(dossierCh1.claims).toHaveLength(1);
            (0, vitest_1.expect)(dossierCh1.claims[0].claimedByName).toBe('Marcus Thorne');
            (0, vitest_1.expect)(dossierCh1.claims[0].value).toBe('Violet');
            // Ch. 4 appearances & Ch. 12 conflicts are excluded when scrubbing at Ch. 1
            (0, vitest_1.expect)(dossierCh1.appearances.every((a) => a.chapterNumber <= 1)).toBe(true);
            (0, vitest_1.expect)(dossierCh1.relationships.every((r) => (r.chapterNumber ?? 1) <= 1)).toBe(true);
            // Scrub forward to Chapter 4 (sc4Time) -> Pier Nine and Ch. 4 scenes appear
            const dossierCh4 = (0, index_1.getEntityDossier)(db, 'elena', sc4Time, index_1.DEFAULT_ATTRIBUTE_REGISTRY);
            const locCh4 = dossierCh4.states.find((s) => s.attribute === 'location');
            (0, vitest_1.expect)(locCh4.value).toBe('Pier Nine');
            (0, vitest_1.expect)(locCh4.chapterNumber).toBe(4);
            (0, vitest_1.expect)(dossierCh4.appearances.some((a) => a.chapterNumber === 4)).toBe(true);
        }
        finally {
            db.close();
        }
    });
});
