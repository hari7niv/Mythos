"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const networkGuard_1 = require("../../../security/networkGuard");
const db_1 = require("../../db");
const providers_1 = require("../../providers");
const jobQueue_1 = require("../../queue/jobQueue");
const seriesContinuity_1 = require("../seriesContinuity");
const verifyContradiction_1 = require("../verifyContradiction");
(0, vitest_1.describe)('Phase 7: Review Inbox, Precision Feedback, Privacy & Series Support', () => {
    let tmpDir;
    let repo;
    let activeQueue = null;
    let trackedBookId = null;
    (0, vitest_1.beforeEach)(() => {
        (0, providers_1.setGlobalNetworkBlocked)(false);
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-phase7-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
        repo.listBooks();
    });
    (0, vitest_1.afterEach)(async () => {
        (0, providers_1.setGlobalNetworkBlocked)(false);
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
    (0, vitest_1.it)('persists intentional/accept/ignore decisions and tunes per-book confidence threshold locally', async () => {
        const book = repo.createBook({ title: 'Inbox Test', author: 'Tester' });
        const sceneId = book.activeSceneId;
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
        try {
            (0, db_1.diffAndSyncSceneParagraphs)(db, sceneId, [
                { pid: 'p1', idx: 0, text: 'Elena opened her green eyes.' },
                { pid: 'p2', idx: 1, text: 'Elena narrowed her black eyes in the dark.' },
            ]);
            db.prepare(`DELETE FROM entities`).run();
            db.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES ('e1', 'Elena', 'character', 'Lead', '#333', 'E', 'confirmed', '{}')`).run();
            db.prepare(`INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, story_time, scope, paragraph_id, source_hash, evidence)
         VALUES
           ('f1', 'e1', 'eye_color', 'green', 'green', 'stated', 1000, 'permanent', 'p1', 'h1', 'green eyes'),
           ('f2', 'e1', 'eye_color', 'black', 'black', 'stated', 1001, 'permanent', 'p2', 'h2', 'black eyes')`).run();
            const mockVerifier = {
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
                    return [[0.1]];
                },
                async health() {
                    return { ok: true, latencyMs: 5, checkedAt: new Date().toISOString() };
                },
                async generateJSON() {
                    return {
                        verdict: 'true_contradiction',
                        confidence: 0.9,
                        explanation: 'Eye color differs with no change event.',
                        suggested_fix: 'Keep eye color consistent.',
                    };
                },
            };
            const res1 = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: mockVerifier,
                verificationModel: 'mock-m',
            });
            (0, vitest_1.expect)(res1.openCreated).toBe(1);
            const issue = res1.issues[0];
            (0, vitest_1.expect)(issue.ruleTriggered).toBe('trait_conflict');
            (0, vitest_1.expect)(issue.ruleExplanation).toBeTruthy();
            // Mark intentional ('flashback') -> never re-raised on re-scan
            db.close();
            const updatedIssues = repo.resolveConflict(book.id, issue.id, 'flashback');
            const feedbackAfter = repo.getPrecisionFeedback(book.id);
            (0, vitest_1.expect)(updatedIssues[0].intentionalKind).toBe('flashback');
            (0, vitest_1.expect)(updatedIssues[0].dbStatus).toBe('ignored');
            (0, vitest_1.expect)(feedbackAfter.intentionalCount).toBe(1);
            // Re-run detector -> skipped cleanly because decision persisted
            const dbReopen = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
            try {
                const res2 = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                    db: dbReopen,
                    verificationProvider: mockVerifier,
                    verificationModel: 'mock-m',
                });
                (0, vitest_1.expect)(res2.openCreated).toBe(0);
            }
            finally {
                dbReopen.close();
            }
        }
        finally {
            if (db.open)
                db.close();
        }
        // Precision threshold tuning math
        (0, vitest_1.expect)((0, db_1.computeTunedThreshold)(0, 0, 2, 0.8)).toBe(0.8); // < 3 reviews stays at base
        (0, vitest_1.expect)((0, db_1.computeTunedThreshold)(0, 3, 1, 0.8)).toBeGreaterThan(0.85); // high FP nudges threshold up
        (0, vitest_1.expect)((0, db_1.computeTunedThreshold)(4, 0, 0, 0.8)).toBeLessThan(0.8); // high accept lowers threshold slightly
    });
    (0, vitest_1.it)('enforces Block all network across providers & webRequest guard and builds accurate Privacy report', async () => {
        const store = new providers_1.ModelsConfigStore(tmpDir);
        store.upsertProvider({
            name: 'Local Ollama',
            type: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            enabled: true,
        });
        const cfgAfterAdd = store.upsertProvider({
            name: 'Cloud Anthropic',
            type: 'anthropic',
            baseUrl: 'https://api.anthropic.com',
            enabled: true,
        });
        store.setLocalOnly(false);
        store.assignRole('extraction', {
            providerId: cfgAfterAdd.savedId,
            model: 'claude-3-5-sonnet',
        });
        const openReport = store.buildPrivacyReport();
        (0, vitest_1.expect)(openReport.blockAllNetwork).toBe(false);
        (0, vitest_1.expect)(openReport.telemetryEnabled).toBe(false);
        (0, vitest_1.expect)(openReport.hasCloudProviderAssigned).toBe(true);
        (0, vitest_1.expect)(openReport.allowedHosts.some((h) => h.kind === 'local')).toBe(true);
        (0, vitest_1.expect)(openReport.allowedHosts.some((h) => h.kind === 'cloud')).toBe(true);
        // One-click Block all network switch
        store.setBlockAllNetwork(true);
        (0, providers_1.setGlobalNetworkBlocked)(true);
        const blockedReport = store.buildPrivacyReport();
        (0, vitest_1.expect)(blockedReport.blockAllNetwork).toBe(true);
        (0, vitest_1.expect)(blockedReport.allowedHosts).toHaveLength(0);
        // Provider immediately refuses outbound socket call
        const ollama = new providers_1.OllamaProvider({
            id: 'ol',
            name: 'Ollama',
            baseUrl: 'http://127.0.0.1:11434',
            localOnly: true,
        });
        await (0, vitest_1.expect)(ollama.listModels()).rejects.toThrow(providers_1.NetworkBlockedError);
        // Electron webRequest guard blocks even localhost provider origins when blockAllNetwork is on
        const reqDecision = (0, networkGuard_1.shouldAllowSessionRequest)({ url: 'http://127.0.0.1:11434/api/tags', resourceType: 'other' }, {
            isDev: false,
            localOnly: true,
            blockAllNetwork: true,
            allowedProviderOrigins: ['http://127.0.0.1:11434'],
        });
        (0, vitest_1.expect)(reqDecision.allowed).toBe(false);
    });
    (0, vitest_1.it)('shares canon across books in a Series and flags Book 1 vs Book 3 contradictions in story-time order', async () => {
        const book1 = repo.createBook({ title: 'Book 1: Dawn', author: 'Author' });
        const book2 = repo.createBook({ title: 'Book 2: Dusk', author: 'Author' });
        const book3 = repo.createBook({ title: 'Book 3: Ashes', author: 'Author' });
        trackedBookId = book3.id;
        const series = repo.createSeries({
            name: 'Ember Trilogy',
            bookIds: [book1.id, book2.id, book3.id],
        });
        (0, vitest_1.expect)(series.bookIds).toEqual([book1.id, book2.id, book3.id]);
        // Seed Book 1 canon: Elena has green eyes
        const db1 = (0, db_1.openBookDatabase)(repo.bookFilePath(book1.id));
        try {
            (0, db_1.diffAndSyncSceneParagraphs)(db1, book1.activeSceneId, [
                { pid: 'b1p1', idx: 0, text: 'Elena watched through emerald eyes.' },
            ]);
            db1.prepare(`DELETE FROM entities`).run();
            db1.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES ('b1_elena', 'Elena', 'character', 'Hero', '#333', 'E', 'confirmed', '{}')`).run();
            db1.prepare(`INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, story_time, scope, paragraph_id, source_hash, evidence)
         VALUES ('b1_f1', 'b1_elena', 'eye_color', 'green', 'green', 'stated', 1000, 'permanent', 'b1p1', 'h1', 'emerald eyes')`).run();
        }
        finally {
            db1.close();
        }
        // Seed Book 2 canon: Marcus dies
        const db2 = (0, db_1.openBookDatabase)(repo.bookFilePath(book2.id));
        try {
            (0, db_1.diffAndSyncSceneParagraphs)(db2, book2.activeSceneId, [
                { pid: 'b2p1', idx: 0, text: 'Marcus fell dead upon the bridge.' },
            ]);
            db2.prepare(`DELETE FROM entities`).run();
            db2.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES ('b2_marcus', 'Marcus', 'character', 'Knight', '#333', 'M', 'confirmed', '{}')`).run();
            db2.prepare(`INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, story_time, scope, paragraph_id, source_hash, evidence)
         VALUES ('b2_f1', 'b2_marcus', 'status', 'dead', 'dead', 'stated', 1000, 'current', 'b2p1', 'h2', 'fell dead upon the bridge')`).run();
        }
        finally {
            db2.close();
        }
        // Seed Book 3: Elena has black eyes + Marcus acts in present-time scene
        const db3 = (0, db_1.openBookDatabase)(repo.bookFilePath(book3.id));
        try {
            (0, db_1.diffAndSyncSceneParagraphs)(db3, book3.activeSceneId, [
                {
                    pid: 'b3p1',
                    idx: 0,
                    text: 'Elena blinked her black eyes as Marcus laughed beside her.',
                },
            ]);
            db3.prepare(`DELETE FROM entities`).run();
            db3.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES
           ('b3_elena', 'Elena', 'character', 'Hero', '#333', 'E', 'confirmed', '{}'),
           ('b3_marcus', 'Marcus', 'character', 'Knight', '#333', 'M', 'confirmed', '{}')`).run();
            db3.prepare(`UPDATE scenes SET cast_ids_json = ? WHERE id = ?`).run(JSON.stringify(['b3_elena', 'b3_marcus']), book3.activeSceneId);
            db3.prepare(`INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, story_time, scope, paragraph_id, source_hash, evidence)
         VALUES
           ('b3_f1', 'b3_elena', 'eye_color', 'black', 'black', 'stated', 1000, 'permanent', 'b3p1', 'h3', 'black eyes'),
           ('b3_f2', 'b3_marcus', 'status', 'alive', 'alive', 'stated', 1000, 'current', 'b3p1', 'h3', 'Marcus laughed')`).run();
            const candidates = (0, seriesContinuity_1.generateCrossBookCandidates)({
                currentBookId: book3.id,
                currentBookDb: db3,
                series,
                bookFilePath: (bid) => repo.bookFilePath(bid),
            });
            (0, vitest_1.expect)(candidates.length).toBeGreaterThanOrEqual(2);
            (0, vitest_1.expect)(candidates.some((c) => c.entityName === 'Elena' &&
                c.attribute === 'eye_color' &&
                c.sourceBookId === book1.id &&
                c.sourceBookOrder === 1 &&
                c.storyTimeB > c.storyTimeA)).toBe(true);
            (0, vitest_1.expect)(candidates.some((c) => c.entityName === 'Marcus' &&
                c.kind === 'terminal_presence' &&
                c.sourceBookId === book2.id &&
                c.sourceBookOrder === 2)).toBe(true);
        }
        finally {
            db3.close();
        }
        // Verify shared canon view spans books in story order
        const shared = repo.getSeriesSharedCanon(series.id);
        (0, vitest_1.expect)(shared).not.toBeNull();
        const elenaCanon = shared.entities.find((e) => e.name === 'Elena');
        (0, vitest_1.expect)(elenaCanon).toBeDefined();
        (0, vitest_1.expect)(elenaCanon.facts.map((f) => f.bookOrder)).toEqual([1, 3]);
        (0, vitest_1.expect)(elenaCanon.facts[0].globalStoryTime).toBeLessThan(elenaCanon.facts[1].globalStoryTime);
        // Run real JobQueue verification on Book 3 -> writes Book 1 & Book 2 conflicts cleanly to Book 3 DB
        const mockVerifier = {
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
                return [[0.1]];
            },
            async health() {
                return { ok: true, latencyMs: 5, checkedAt: new Date().toISOString() };
            },
            async generateJSON() {
                return {
                    verdict: 'true_contradiction',
                    confidence: 0.94,
                    explanation: 'Conflicts with canon established earlier in the series.',
                    suggested_fix: null,
                };
            },
        };
        const queue = new jobQueue_1.JobQueue({
            repo,
            getVerificationProvider: () => ({ provider: mockVerifier, model: 'mock-m' }),
        });
        activeQueue = queue;
        const finalScan = await queue.finishEntityReview(book3.id);
        (0, vitest_1.expect)(finalScan.state).toBe('done');
        (0, vitest_1.expect)(finalScan.issuesFound).toBeGreaterThanOrEqual(2);
        const book3Issues = repo.getIssues(book3.id);
        (0, vitest_1.expect)(book3Issues.some((iss) => iss.sourceBookId === book1.id &&
            iss.sourceBookOrder === 1 &&
            iss.entityName === 'Elena')).toBe(true);
    });
});
