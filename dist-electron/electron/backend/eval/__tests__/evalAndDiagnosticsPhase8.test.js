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
const logger_1 = require("../../logging/logger");
const jobQueue_1 = require("../../queue/jobQueue");
const runner_1 = require("../runner");
(0, vitest_1.describe)('Phase 8: Structured Logs, Eval Harness & 100k Performance Budget', () => {
    const cleanups = [];
    (0, vitest_1.afterEach)(async () => {
        while (cleanups.length > 0) {
            const fn = cleanups.pop();
            await fn();
        }
    });
    (0, vitest_1.it)('rotates structured logs, redacts manuscript text, and caps recentErrors at 50', () => {
        const tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-log-test-'));
        cleanups.push(() => fs_1.default.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
        const logger = new logger_1.StructuredLogger(tmpDir, {
            maxBytes: 400,
            maxFiles: 3,
            minLevel: 'info',
        });
        for (let i = 0; i < 65; i++) {
            logger.error('worker', `failure_${i}`, new Error(`Provider failure #${i}`), {
                bookId: 'b1',
                text: 'SECRET_MANUSCRIPT_PROSE_DO_NOT_LOG',
                evidence: 'SECRET_QUOTE_PROSE',
                contentHtml: '<p>SECRET_HTML</p>',
            });
        }
        const logDir = path_1.default.join(tmpDir, 'logs');
        (0, vitest_1.expect)(fs_1.default.existsSync(path_1.default.join(logDir, 'mythos.log'))).toBe(true);
        (0, vitest_1.expect)(fs_1.default.existsSync(path_1.default.join(logDir, 'mythos.1.log'))).toBe(true);
        const allLogContents = fs_1.default
            .readdirSync(logDir)
            .map((f) => fs_1.default.readFileSync(path_1.default.join(logDir, f), 'utf-8'))
            .join('\n');
        (0, vitest_1.expect)(allLogContents).not.toContain('SECRET_MANUSCRIPT_PROSE_DO_NOT_LOG');
        (0, vitest_1.expect)(allLogContents).not.toContain('SECRET_QUOTE_PROSE');
        (0, vitest_1.expect)(allLogContents).not.toContain('SECRET_HTML');
        (0, vitest_1.expect)(allLogContents).toContain('[REDACTED]');
        const errors = logger.getRecentErrors(100);
        (0, vitest_1.expect)(errors).toHaveLength(50);
        (0, vitest_1.expect)(errors[0].event).toBe('failure_64');
    });
    (0, vitest_1.it)('runs npm eval harness over public-domain corpus and computes per-attribute recall/precision + negative traps', async () => {
        const tmpOutDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-eval-out-'));
        cleanups.push(() => fs_1.default.rmSync(tmpOutDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
        const outPath = path_1.default.join(tmpOutDir, 'eval-report.json');
        const mockProvider = {
            id: 'eval-mock',
            name: 'Eval Mock Ollama',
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
            async generateJSON(_schema, messages) {
                const prompt = messages.map((m) => m.content).join('\n');
                // Verification prompt
                if (prompt.includes('CANDIDATE TYPE:') ||
                    prompt.includes('EVIDENCE A')) {
                    return {
                        verdict: 'true_contradiction',
                        confidence: 0.93,
                        explanation: 'Deterministic contradiction verified against surrounding context.',
                        suggested_fix: null,
                    };
                }
                // Extraction prompt keyed by the final TARGET PARAGRAPH section
                const userMsg = messages[messages.length - 1]?.content || '';
                const targetParts = userMsg.split('TARGET PARAGRAPH');
                const curBlock = targetParts[targetParts.length - 1] || userMsg;
                if (curBlock.includes('bright blue eyes')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Elizabeth Bennet', resolved_entity_id: 'ent_elizabeth', category: 'character' },
                            { surface: 'Lydia Bennet', resolved_entity_id: 'ent_lydia', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Elizabeth Bennet',
                                attribute: 'eye_color',
                                value: 'blue',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'bright blue eyes',
                            },
                            {
                                entity: 'Elizabeth Bennet',
                                attribute: 'hair_color',
                                value: 'chestnut',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'chestnut hair',
                            },
                            {
                                entity: 'Lydia Bennet',
                                attribute: 'hair_color',
                                value: 'blonde',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'golden blonde curls',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('confined him strictly to his sickroom')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Mr. Darcy', resolved_entity_id: 'ent_darcy', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Mr. Darcy',
                                attribute: 'location',
                                value: 'Pemberley',
                                scope: 'current',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'remained in Derbyshire at Pemberley',
                            },
                            {
                                entity: 'Mr. Darcy',
                                attribute: 'status',
                                value: 'injured',
                                scope: 'current',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'severe riding injury',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('lifted her hazel eyes')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Elizabeth Bennet', resolved_entity_id: 'ent_elizabeth', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Elizabeth Bennet',
                                attribute: 'eye_color',
                                value: 'hazel',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'hazel eyes',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('carefully dyed her chestnut hair jet black')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Elizabeth Bennet', resolved_entity_id: 'ent_elizabeth', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Elizabeth Bennet',
                                attribute: 'hair_color',
                                value: 'black',
                                scope: 'current',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'jet black',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [
                            {
                                entity: 'Elizabeth Bennet',
                                attribute: 'hair_color',
                                from: 'chestnut',
                                to: 'black',
                                evidence: 'dyed her chestnut hair jet black',
                            },
                        ],
                    };
                }
                if (curBlock.includes('theatrical disguise')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Jane Bennet', resolved_entity_id: 'ent_jane', category: 'character' },
                        ],
                        facts: [],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('collapsed dead')) {
                    return {
                        entities_mentioned: [
                            { surface: 'George Wickham', resolved_entity_id: 'ent_wickham', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'George Wickham',
                                attribute: 'status',
                                value: 'dead',
                                scope: 'current',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'collapsed dead',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('shook her jet-black hair')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Lydia Bennet', resolved_entity_id: 'ent_lydia', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Lydia Bennet',
                                attribute: 'hair_color',
                                value: 'black',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'jet-black hair',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('stood hale and uninjured in Bath')) {
                    return {
                        entities_mentioned: [
                            { surface: 'Mr. Darcy', resolved_entity_id: 'ent_darcy', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Mr. Darcy',
                                attribute: 'location',
                                value: 'Bath',
                                scope: 'current',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'in Bath',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                if (curBlock.includes('spoke cheerfully to Mr. Gardiner')) {
                    return {
                        entities_mentioned: [
                            { surface: 'George Wickham', resolved_entity_id: 'ent_wickham', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'George Wickham',
                                attribute: 'status',
                                value: 'alive',
                                scope: 'current',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'spoke cheerfully',
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }
                return {
                    entities_mentioned: [],
                    facts: [],
                    events: [],
                    relationships: [],
                    state_changes: [],
                };
            },
        };
        const report = await (0, runner_1.runEvaluationHarness)({
            extractionProvider: mockProvider,
            extractionModel: 'eval-mock-8b',
            verificationProvider: mockProvider,
            verificationModel: 'eval-mock-8b',
            outPath,
        });
        (0, vitest_1.expect)(report.modelName).toBe('eval-mock-8b');
        (0, vitest_1.expect)({
            missed: report.matchedCases.filter((c) => !c.passed),
            unmatched: report.unmatchedOpenIssues,
        }).toEqual({ missed: [], unmatched: [] });
        (0, vitest_1.expect)(report.overallRecall).toBe(1);
        (0, vitest_1.expect)(report.overallPrecision).toBe(1);
        (0, vitest_1.expect)(report.negativeCases.every((n) => n.passed)).toBe(true);
        (0, vitest_1.expect)(fs_1.default.existsSync(outPath)).toBe(true);
        const saved = JSON.parse(fs_1.default.readFileSync(outPath, 'utf-8'));
        (0, vitest_1.expect)(saved.perAttribute.length).toBeGreaterThanOrEqual(4);
        (0, vitest_1.expect)((0, runner_1.formatEvalReportTable)(report)).toContain('Eval Mock Ollama');
    });
    (0, vitest_1.it)('keeps typing responsive and supports cancelable/resumable scan on a 100k-word book', async () => {
        const tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-100k-perf-'));
        const repo = new db_1.SqliteBookRepository(tmpDir);
        const created = repo.createBook({ title: '100k Novel', author: 'Author' });
        // Seed 20 chapters * 1 scene * 100 paragraphs (~52 words each => ~104,000 words)
        const paraText = 'Elizabeth walked along the rain-slicked gravel terrace watching the lantern light shimmer across the distant parkland while thunder gathered softly beyond the ridge of hills.'; // 26 words * 2
        const doublePara = `${paraText} ${paraText}`;
        const scenesObj = {};
        const binderChapters = [];
        for (let ch = 1; ch <= 20; ch++) {
            const sid = `perf_sc_${ch}`;
            const paras = Array.from({ length: 100 }, (_, i) => `<p data-pid="p_${ch}_${i}">${doublePara}</p>`).join('');
            scenesObj[sid] = {
                id: sid,
                parentId: `perf_ch_${ch}`,
                type: 'scene',
                title: `Scene ${ch}`,
                chapterNumber: ch,
                sequenceIndex: ch - 1,
                storyTime: ch * 1000,
                timeMode: 'present',
                povCharacterId: '',
                dateline: '',
                beatSummary: '',
                locationId: '',
                castIds: [],
                contentHtml: paras,
                wordCount: 5200,
                spellingIssues: [],
            };
            binderChapters.push({
                id: `perf_ch_${ch}`,
                title: `Chapter ${ch}`,
                type: 'chapter',
                chapterNumber: ch,
                children: [
                    {
                        id: `b-${sid}`,
                        title: `Scene ${ch}`,
                        type: 'scene',
                        chapterNumber: ch,
                        sceneId: sid,
                    },
                ],
            });
        }
        await repo.saveBook({
            ...created,
            totalChapters: 20,
            binder: [{ id: 'part_1', title: 'Part I', type: 'part', children: binderChapters }],
            scenes: scenesObj,
            activeSceneId: 'perf_sc_1',
        });
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(created.id));
        try {
            for (let ch = 1; ch <= 20; ch++) {
                const sid = `perf_sc_${ch}`;
                (0, db_1.diffAndSyncSceneParagraphs)(db, sid, Array.from({ length: 100 }, (_, i) => ({
                    pid: `p_${ch}_${i}`,
                    idx: i,
                    text: doublePara,
                })));
            }
        }
        finally {
            db.close();
        }
        let processed = 0;
        const queue = new jobQueue_1.JobQueue({
            repo,
            analyzeHandler: async ({ db: jobDb, payload }) => {
                processed += 1;
                await new Promise((r) => setTimeout(r, 1));
                jobDb
                    .prepare(`UPDATE paragraphs SET analyzed_hash = ?, status = 'analyzed' WHERE id = ?`)
                    .run(payload.textHash, payload.paragraphId);
            },
        });
        cleanups.push(async () => {
            queue.dispose();
            await queue.waitUntilIdle(created.id);
            await repo.flushPendingBackups().catch(() => { });
            fs_1.default.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        });
        // Start 100k-word scan
        await queue.startBookScan(created.id, 'quick', {
            reviewEntitiesBeforeChecks: false,
        });
        await new Promise((r) => setTimeout(r, 40));
        // Active typing simulation while 2000-paragraph scan runs: syncParagraphs must stay fast
        const tStart = performance.now();
        queue.syncParagraphs({
            bookId: created.id,
            sceneId: 'perf_sc_1',
            activePid: 'p_1_0',
            paragraphs: [
                { pid: 'p_1_0', idx: 0, text: `${doublePara} Freshly typed sentence.` },
                ...Array.from({ length: 99 }, (_, i) => ({
                    pid: `p_1_${i + 1}`,
                    idx: i + 1,
                    text: doublePara,
                })),
            ],
        });
        const syncElapsedMs = performance.now() - tStart;
        (0, vitest_1.expect)(syncElapsedMs).toBeLessThan(1000);
        // Cancel background scan mid-way cleanly
        const cancelled = await queue.cancelBookScan(created.id);
        (0, vitest_1.expect)(cancelled.state).toBe('cancelled');
        const doneAtCancel = processed;
        (0, vitest_1.expect)(doneAtCancel).toBeGreaterThan(0);
        (0, vitest_1.expect)(doneAtCancel).toBeLessThan(2000);
        // Resume resumes remaining paragraphs cleanly
        const resumed = queue.resumeBookScan(created.id);
        (0, vitest_1.expect)(resumed.state).toBe('scanning');
    }, 20000);
});
