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
function createTestBook(repo) {
    const book = repo.createBook({
        title: 'Phase 6 Scan Test',
        author: 'Tester',
    });
    return {
        bookId: book.id,
        sceneId: Object.keys(book.scenes)[0],
    };
}
function seedParagraphs(repo, bookId, sceneId, paragraphs) {
    const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
    try {
        (0, db_1.diffAndSyncSceneParagraphs)(db, sceneId, paragraphs);
    }
    finally {
        db.close();
    }
}
(0, vitest_1.describe)('Phase 6: Whole-Book Scan & Entity Review Flow', () => {
    let tmpDir;
    let repo;
    let activeQueue = null;
    let trackedBookId = null;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-phase6-scan-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
        repo.listBooks();
    });
    (0, vitest_1.afterEach)(async () => {
        if (activeQueue) {
            activeQueue.dispose();
            if (trackedBookId) {
                await activeQueue.waitUntilIdle(trackedBookId);
            }
            activeQueue = null;
        }
        trackedBookId = null;
        fs_1.default.rmSync(tmpDir, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 50,
        });
    });
    (0, vitest_1.it)('computes nickname/partial merge suggestions and applies bulk entity resolution', () => {
        const { bookId, sceneId } = createTestBook(repo);
        seedParagraphs(repo, bookId, sceneId, [
            { pid: 'p1', idx: 0, text: 'Elena waited while Elly spoke to Jon.' },
        ]);
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.prepare(`DELETE FROM entities`).run();
            db.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES ('ent_jonathan', 'Jonathan Vance', 'character', 'Protagonist', '#333', 'JV', 'confirmed', '{}')`).run();
            db.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, source_paragraph_id, data_json)
         VALUES
           ('sug_jon', 'Jon', 'character', 'Mentioned', '#333', 'J', 'suggested', 'p1', '{}'),
           ('sug_elena', 'Elena Ashford', 'character', 'Mentioned', '#333', 'EA', 'suggested', 'p1', '{}'),
           ('sug_elly', 'Elly', 'character', 'Mentioned', '#333', 'E', 'suggested', 'p1', '{}'),
           ('sug_noise', 'Tavern Mug', 'artifact', 'Mentioned', '#333', 'TM', 'suggested', 'p1', '{}')`).run();
            db.prepare(`INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, story_time, scope, paragraph_id, source_hash, evidence)
         VALUES ('f_elly_hair', 'sug_elly', 'hair_color', 'auburn', 'auburn', 'stated', 1000, 'permanent', 'p1', 'h1', 'Elly')`).run();
        }
        finally {
            db.close();
        }
        const bundle = repo.getEntityReviewBundle(bookId);
        (0, vitest_1.expect)(bundle.mergeSuggestions.some((m) => m.suggestedId === 'sug_jon' && m.targetEntityId === 'ent_jonathan')).toBe(true);
        (0, vitest_1.expect)(bundle.mergeSuggestions.some((m) => m.suggestedId === 'sug_elly' && m.targetEntityId === 'sug_elena')).toBe(true);
        const directSuggestions = (0, db_1.computeEntityMergeSuggestions)(bundle.suggested, bundle.confirmed);
        (0, vitest_1.expect)(directSuggestions.length).toBeGreaterThanOrEqual(2);
        const afterBulk = repo.bulkResolveSuggestedEntities(bookId, {
            mergePairs: [
                { suggestedId: 'sug_jon', targetEntityId: 'ent_jonathan' },
                { suggestedId: 'sug_elly', targetEntityId: 'sug_elena' },
            ],
            confirmIds: ['sug_elena'],
            ignoreIds: ['sug_noise'],
        });
        (0, vitest_1.expect)(afterBulk.suggested).toHaveLength(0);
        (0, vitest_1.expect)(afterBulk.confirmed.some((c) => c.id === 'sug_elena')).toBe(true);
        const verifyDb = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            const migratedFact = verifyDb
                .prepare(`SELECT entity_id FROM facts WHERE id = 'f_elly_hair'`)
                .get();
            (0, vitest_1.expect)(migratedFact.entity_id).toBe('sug_elena');
            const aliases = verifyDb
                .prepare(`SELECT alias FROM aliases WHERE entity_id = 'sug_elena'`)
                .all();
            (0, vitest_1.expect)(aliases.map((a) => a.alias)).toContain('Elly');
        }
        finally {
            verifyDb.close();
        }
    });
    (0, vitest_1.it)('computes accurate pre-scan estimate scaled by measured tokens/sec', () => {
        const { bookId, sceneId } = createTestBook(repo);
        seedParagraphs(repo, bookId, sceneId, [
            { pid: 'p1', idx: 0, text: 'First paragraph with several words inside it.' },
            { pid: 'p2', idx: 1, text: 'Second paragraph with several more words inside it.' },
        ]);
        const slowEst = repo.getBookScanEstimate(bookId, 10);
        const fastEst = repo.getBookScanEstimate(bookId, 40);
        (0, vitest_1.expect)(slowEst.totalParagraphs).toBe(2);
        (0, vitest_1.expect)(slowEst.pendingParagraphs).toBe(2);
        (0, vitest_1.expect)(slowEst.measuredTokensPerSec).toBe(10);
        (0, vitest_1.expect)(slowEst.fullEstimatedSeconds).toBeGreaterThan(slowEst.quickEstimatedSeconds);
        (0, vitest_1.expect)(fastEst.quickEstimatedSeconds).toBeLessThan(slowEst.quickEstimatedSeconds);
    });
    (0, vitest_1.it)('runs Quick scan (traits/status only) vs Full scan (events & relationships)', async () => {
        const { bookId, sceneId } = createTestBook(repo);
        trackedBookId = bookId;
        seedParagraphs(repo, bookId, sceneId, [
            {
                pid: 'p1',
                idx: 0,
                text: 'Elena with emerald eyes handed Marcus the iron key inside the vault.',
            },
        ]);
        const dbInit = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        dbInit.prepare(`DELETE FROM entities`).run();
        dbInit.prepare(`DELETE FROM facts`).run();
        dbInit.prepare(`DELETE FROM events`).run();
        dbInit.prepare(`DELETE FROM relationships`).run();
        dbInit.close();
        const mockProvider = {
            id: 'mock',
            name: 'Mock',
            type: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            async listModels() {
                return [];
            },
            async chat() {
                return '';
            },
            async embed() {
                return [[0.1, 0.2]];
            },
            async health() {
                return {
                    ok: true,
                    latencyMs: 5,
                    checkedAt: new Date().toISOString(),
                };
            },
            async generateJSON(_schema) {
                return {
                    entities_mentioned: [
                        { surface: 'Elena', resolved_entity_id: null, category: 'character' },
                        { surface: 'Marcus', resolved_entity_id: null, category: 'character' },
                    ],
                    facts: [
                        {
                            entity: 'Elena',
                            attribute: 'eye_color',
                            value: 'emerald',
                            scope: 'permanent',
                            certainty: 'stated',
                            claimed_by: null,
                            evidence: 'emerald eyes',
                        },
                    ],
                    events: [
                        {
                            title: 'Key handoff',
                            summary: 'Elena handed Marcus the iron key.',
                            participants: ['Elena', 'Marcus'],
                            location: null,
                        },
                    ],
                    relationships: [
                        {
                            a: 'Elena',
                            b: 'Marcus',
                            type: 'Allies',
                            directed: false,
                            evidence: 'handed Marcus the iron key',
                        },
                    ],
                    state_changes: [],
                };
            },
        };
        const queue = new jobQueue_1.JobQueue({
            repo,
            getExtractionProvider: () => ({ provider: mockProvider, model: 'mock-m' }),
        });
        activeQueue = queue;
        // Quick scan skips events & relationships
        await queue.startBookScan(bookId, 'quick', {
            reviewEntitiesBeforeChecks: false,
        });
        await queue.waitUntilIdle(bookId);
        const dbQuick = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            (0, vitest_1.expect)(dbQuick.prepare(`SELECT COUNT(*) AS c FROM facts`).get().c).toBe(1);
            (0, vitest_1.expect)(dbQuick.prepare(`SELECT COUNT(*) AS c FROM events`).get().c).toBe(0);
            (0, vitest_1.expect)(dbQuick.prepare(`SELECT COUNT(*) AS c FROM relationships`).get()
                .c).toBe(0);
        }
        finally {
            dbQuick.close();
        }
        // Full scan persists events & relationships
        await queue.startBookScan(bookId, 'full', {
            reviewEntitiesBeforeChecks: false,
        });
        await queue.waitUntilIdle(bookId);
        const dbFull = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            (0, vitest_1.expect)(dbFull.prepare(`SELECT COUNT(*) AS c FROM events`).get().c).toBe(1);
            (0, vitest_1.expect)(dbFull.prepare(`SELECT COUNT(*) AS c FROM relationships`).get()
                .c).toBe(1);
        }
        finally {
            dbFull.close();
        }
    });
    (0, vitest_1.it)('supports pause, resume, and cancel during background scan with per-chapter progress', async () => {
        const { bookId, sceneId } = createTestBook(repo);
        trackedBookId = bookId;
        seedParagraphs(repo, bookId, sceneId, [
            { pid: 'p1', idx: 0, text: 'Alpha paragraph.' },
            { pid: 'p2', idx: 1, text: 'Beta paragraph.' },
            { pid: 'p3', idx: 2, text: 'Gamma paragraph.' },
        ]);
        let calls = 0;
        const queue = new jobQueue_1.JobQueue({
            repo,
            analyzeHandler: async ({ db, payload }) => {
                calls += 1;
                await new Promise((r) => setTimeout(r, 25));
                db.prepare(`UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ? AND text_hash = ?`).run(payload.textHash, payload.paragraphId, payload.textHash);
            },
        });
        activeQueue = queue;
        await queue.startBookScan(bookId, 'quick', {
            reviewEntitiesBeforeChecks: false,
        });
        // Pause after letting first paragraph start
        await new Promise((r) => setTimeout(r, 10));
        const paused = queue.pauseBookScan(bookId);
        (0, vitest_1.expect)(paused.state).toBe('paused');
        await queue.waitUntilIdle(bookId);
        const callsAtPause = calls;
        (0, vitest_1.expect)(callsAtPause).toBeGreaterThanOrEqual(1);
        (0, vitest_1.expect)(callsAtPause).toBeLessThan(3);
        // Resume and complete
        queue.resumeBookScan(bookId);
        await queue.waitUntilIdle(bookId);
        const doneProg = queue.getBookScanProgress(bookId);
        (0, vitest_1.expect)(doneProg.state).toBe('done');
        (0, vitest_1.expect)(doneProg.completedParagraphs).toBe(3);
        (0, vitest_1.expect)(doneProg.percent).toBe(100);
        (0, vitest_1.expect)(doneProg.chapters[0]?.status).toBe('done');
        // Start again and cancel
        calls = 0;
        await queue.startBookScan(bookId, 'quick', {
            reviewEntitiesBeforeChecks: false,
        });
        await new Promise((r) => setTimeout(r, 10));
        const cancelled = await queue.cancelBookScan(bookId);
        (0, vitest_1.expect)(cancelled.state).toBe('cancelled');
        (0, vitest_1.expect)(cancelled.completedParagraphs).toBeLessThan(3);
    });
    (0, vitest_1.it)('defers continuity checks until Entity Review merges duplicate entities', async () => {
        const { bookId, sceneId } = createTestBook(repo);
        trackedBookId = bookId;
        seedParagraphs(repo, bookId, sceneId, [
            { pid: 'p1', idx: 0, text: 'Elena narrowed her green eyes.' },
            { pid: 'p2', idx: 1, text: 'Elly blinked her black eyes.' },
        ]);
        const dbInit = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        dbInit.prepare(`DELETE FROM entities`).run();
        dbInit.prepare(`DELETE FROM facts`).run();
        dbInit.prepare(`DELETE FROM issues`).run();
        dbInit.close();
        let extractCount = 0;
        const mockProvider = {
            id: 'mock',
            name: 'Mock',
            type: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            async listModels() {
                return [];
            },
            async chat() {
                return '';
            },
            async embed() {
                return [[0.1, 0.2]];
            },
            async health() {
                return {
                    ok: true,
                    latencyMs: 5,
                    checkedAt: new Date().toISOString(),
                };
            },
            async generateJSON(_schema, messages) {
                const prompt = messages.map((m) => m.content).join('\n');
                // Verification call vs extraction call
                if (prompt.includes('contradiction') || prompt.includes('verdict') || prompt.includes('Statement A')) {
                    return {
                        verdict: 'true_contradiction',
                        confidence: 0.95,
                        explanation: 'Eye color changed from green to black with no change event.',
                        suggested_fix: 'Make both passages green or black.',
                    };
                }
                extractCount += 1;
                if (prompt.includes('Elly blinked her black eyes')) {
                    return {
                        entities_mentioned: [
                            {
                                surface: 'Elly',
                                resolved_entity_id: null,
                                category: 'character',
                            },
                        ],
                        facts: [
                            {
                                entity: 'Elly',
                                attribute: 'eye_color',
                                value: 'black',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'black eyes',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                return {
                    entities_mentioned: [
                        {
                            surface: 'Elena',
                            resolved_entity_id: null,
                            category: 'character',
                        },
                    ],
                    facts: [
                        {
                            entity: 'Elena',
                            attribute: 'eye_color',
                            value: 'green',
                            scope: 'permanent',
                            certainty: 'stated',
                            claimed_by: null,
                            evidence: 'green eyes',
                        },
                    ],
                    events: [],
                    relationships: [],
                    state_changes: [],
                };
            },
        };
        const scanEvents = [];
        const queue = new jobQueue_1.JobQueue({
            repo,
            getExtractionProvider: () => ({ provider: mockProvider, model: 'mock-m' }),
            getVerificationProvider: () => ({ provider: mockProvider, model: 'mock-m' }),
            onScanProgress: (ev) => scanEvents.push(ev.state),
        });
        activeQueue = queue;
        await queue.startBookScan(bookId, 'quick', {
            reviewEntitiesBeforeChecks: true,
        });
        await queue.waitUntilIdle(bookId);
        (0, vitest_1.expect)(extractCount).toBe(2);
        // Scan paused in entity-review BEFORE contradiction checks ran -> 0 issues so far
        const midProgress = queue.getBookScanProgress(bookId);
        (0, vitest_1.expect)(midProgress.state).toBe('entity-review');
        (0, vitest_1.expect)(repo.getIssues(bookId)).toHaveLength(0);
        // User sees merge suggestion (Elly -> Elena), merges and confirms Elena
        const bundle = repo.getEntityReviewBundle(bookId);
        const ellyToElena = bundle.mergeSuggestions.find((m) => m.suggestedName === 'Elly' && m.targetName === 'Elena');
        (0, vitest_1.expect)(ellyToElena).toBeDefined();
        repo.bulkResolveSuggestedEntities(bookId, {
            mergePairs: [
                {
                    suggestedId: ellyToElena.suggestedId,
                    targetEntityId: ellyToElena.targetEntityId,
                },
            ],
            confirmIds: [ellyToElena.targetEntityId],
        });
        // Now finish entity review -> continuity check runs & flags green vs black on merged Elena!
        const finalProg = await queue.finishEntityReview(bookId);
        (0, vitest_1.expect)(finalProg.state).toBe('done');
        (0, vitest_1.expect)(finalProg.issuesFound).toBeGreaterThanOrEqual(1);
        const issues = repo.getIssues(bookId);
        (0, vitest_1.expect)(issues.length).toBeGreaterThanOrEqual(1);
        (0, vitest_1.expect)(scanEvents).toContain('entity-review');
        (0, vitest_1.expect)(scanEvents).toContain('done');
    });
});
