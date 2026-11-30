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
const issues_1 = require("../../db/issues");
const facts_1 = require("../../facts");
const jobQueue_1 = require("../../queue/jobQueue");
const contradictionDetector_1 = require("../contradictionDetector");
const verifyContradiction_1 = require("../verifyContradiction");
function makeMockProvider(handler) {
    return {
        id: 'mock',
        name: 'Mock',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        listModels: async () => [],
        generateJSON: async (schema, messages) => {
            const raw = handler(messages);
            const parsed = schema.safeParse(raw);
            return parsed.success ? parsed.data : null;
        },
        chat: async () => '',
        embed: async () => [],
        health: async () => ({
            ok: true,
            latencyMs: 1,
            checkedAt: new Date().toISOString(),
        }),
    };
}
function seedChaptersAndScenes(repo, bookId) {
    const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
    try {
        db.exec(`
      INSERT OR IGNORE INTO parts (id, book_id, title, type, sort_order)
      VALUES ('part1', '${bookId}', 'Part I', 'part', 1);

      INSERT OR IGNORE INTO chapters (id, part_id, title, chapter_number, sort_order) VALUES
        ('ch1', 'part1', 'Chapter 1', 1, 1),
        ('ch2', 'part1', 'Chapter 2', 2, 2),
        ('ch10', 'part1', 'Chapter 10', 10, 10),
        ('ch12', 'part1', 'Chapter 12', 12, 12);

      INSERT OR IGNORE INTO scenes (id, chapter_id, parent_id, title, chapter_number, sequence_index, story_time, time_mode, content_html) VALUES
        ('sc1', 'ch1', 'ch1', 'Opening', 1, 1, 1000, 'present', '<p>Scene 1</p>'),
        ('sc2', 'ch2', 'ch2', 'Aftermath', 2, 2, 2000, 'present', '<p>Scene 2</p>'),
        ('sc10', 'ch10', 'ch10', 'The Fall', 10, 10, 10000, 'present', '<p>Scene 10</p>'),
        ('sc12', 'ch12', 'ch12', 'The Return', 12, 12, 12000, 'present', '<p>Scene 12</p>');

      INSERT OR IGNORE INTO entities (id, name, category, status) VALUES
        ('jon', 'Jon Snow', 'character', 'confirmed'),
        ('aria', 'Aria', 'character', 'confirmed');
    `);
    }
    finally {
        db.close();
    }
}
(0, vitest_1.describe)('Step 7: Contradiction Detection, Verification & Issue Lifecycle', () => {
    let tmpDir;
    let repo;
    let bookId;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-contradictions-test-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
        const book = repo.createBook({ title: 'Test Book', author: 'Author' });
        bookId = book.id;
        seedChaptersAndScenes(repo, bookId);
    });
    (0, vitest_1.afterEach)(() => {
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('(1) green vs black eyes across chapters generates candidate and opens verified issue', async () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.exec(`
        INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status) VALUES
          ('p_sc1_1', 'sc1', 1, 'Jon stared across the courtyard with bright green eyes.', 'h1', 'analyzed'),
          ('p_sc2_1', 'sc2', 1, 'By candlelight, Jon lowered his black eyes.', 'h2', 'analyzed');
      `);
            (0, facts_1.upsertFact)(db, {
                id: 'f_jon_green',
                entityId: 'jon',
                attribute: 'eye_color',
                value: 'Green',
                certainty: 'stated',
                paragraphId: 'p_sc1_1',
                storyTime: 1000,
                evidence: 'green eyes',
            });
            (0, facts_1.upsertFact)(db, {
                id: 'f_jon_black',
                entityId: 'jon',
                attribute: 'eye_color',
                value: 'Black',
                certainty: 'stated',
                paragraphId: 'p_sc2_1',
                storyTime: 2000,
                evidence: 'black eyes',
            });
            const candidates = (0, contradictionDetector_1.generateContradictionCandidates)(db);
            (0, vitest_1.expect)(candidates).toHaveLength(1);
            (0, vitest_1.expect)(candidates[0].kind).toBe('trait_conflict');
            (0, vitest_1.expect)(candidates[0].attribute).toBe('eye_color');
            const verifier = makeMockProvider(() => ({
                verdict: 'true_contradiction',
                confidence: 0.94,
                explanation: 'Jon has green eyes in Ch. 1 but black eyes in Ch. 2 without explanation.',
                suggested_fix: 'green eyes',
            }));
            const result = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: verifier,
                confidenceThreshold: 0.8,
            });
            (0, vitest_1.expect)(result.openCreated).toBe(1);
            (0, vitest_1.expect)(result.issues.filter((i) => i.status === 'contradiction' && !i.isMaybe)).toHaveLength(1);
            (0, vitest_1.expect)(result.issues[0].conflictingText).toBe('black eyes');
            (0, vitest_1.expect)(result.issues[0].suggestedFix).toBe('green eyes');
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('(2) "dyed her hair black" explains change via state_change/verification with no flag', async () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.exec(`
        INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status) VALUES
          ('p_h1', 'sc1', 1, 'Aria brushed her blonde hair in the mirror.', 'h1', 'analyzed'),
          ('p_h2', 'sc2', 1, 'In the cellar, Aria dyed her hair black with soot and ink.', 'h2', 'analyzed');
      `);
            // Case A: Explicit state_change extracted -> zero candidates generated
            (0, facts_1.upsertFact)(db, {
                id: 'f_aria_blonde',
                entityId: 'aria',
                attribute: 'hair_color',
                value: 'Blonde',
                certainty: 'stated',
                paragraphId: 'p_h1',
                storyTime: 1000,
                evidence: 'blonde hair',
            });
            (0, facts_1.upsertFact)(db, {
                id: 'fact_sc_aria_black',
                entityId: 'aria',
                attribute: 'hair_color',
                value: 'Black',
                certainty: 'stated',
                paragraphId: 'p_h2',
                storyTime: 2000,
                scope: 'current',
                evidence: 'dyed her hair black',
                explicitSupersede: true,
            });
            db.prepare(`INSERT INTO state_changes (id, entity_id, attribute, from_value, from_norm, to_value, to_norm, paragraph_id, scene_id, story_time, evidence)
         VALUES ('sc_dye', 'aria', 'hair_color', 'Blonde', 'blonde', 'Black', 'black', 'p_h2', 'sc2', 2000, 'dyed her hair black')`).run();
            (0, vitest_1.expect)((0, contradictionDetector_1.generateContradictionCandidates)(db)).toHaveLength(0);
            // Case B: Even if extracted as a regular fact (no state_change row), Verification returns 'legit_change' -> no open issue
            db.prepare('DELETE FROM state_changes').run();
            db.prepare('DELETE FROM facts WHERE id = ?').run('fact_sc_aria_black');
            (0, facts_1.upsertFact)(db, {
                id: 'f_aria_black_raw',
                entityId: 'aria',
                attribute: 'hair_color',
                value: 'Black',
                certainty: 'stated',
                paragraphId: 'p_h2',
                storyTime: 2000,
                evidence: 'dyed her hair black',
            });
            const verifier = makeMockProvider((msgs) => {
                const userMsg = msgs.find((m) => m.role === 'user')?.content || '';
                if (userMsg.includes('dyed her hair black')) {
                    return {
                        verdict: 'legit_change',
                        confidence: 0.96,
                        explanation: 'Aria explicitly dyed her hair black in Chapter 2.',
                        suggested_fix: null,
                    };
                }
                return {
                    verdict: 'true_contradiction',
                    confidence: 0.9,
                    explanation: 'Contradiction.',
                    suggested_fix: null,
                };
            });
            const res = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: verifier,
            });
            (0, vitest_1.expect)(res.openCreated).toBe(0);
            (0, vitest_1.expect)(res.issues.filter((i) => i.status === 'contradiction')).toHaveLength(0);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('(3)(4)(5) Jon dead in ch.10 then speaking in ch.12 present flags, but flashback and dream do NOT flag', async () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.exec(`
        INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status) VALUES
          ('p_ch10_dead', 'sc10', 1, 'At dusk in the courtyard, Jon fell dead upon the snow.', 'hd', 'analyzed'),
          ('p_ch12_speak', 'sc12', 1, '“Hold the gate,” Jon called out from the battlement.', 'hs', 'analyzed');
      `);
            (0, facts_1.upsertFact)(db, {
                id: 'f_jon_dead',
                entityId: 'jon',
                attribute: 'status',
                value: 'Dead',
                certainty: 'stated',
                paragraphId: 'p_ch10_dead',
                storyTime: 10000,
                evidence: 'Jon fell dead',
            });
            // Jon is speaker (`claimed_by = 'jon'`) in Ch. 12 present scene
            (0, facts_1.upsertFact)(db, {
                id: 'f_jon_speaks',
                entityId: 'aria',
                attribute: 'location',
                value: 'Battlement',
                certainty: 'claim',
                claimedBy: 'jon',
                paragraphId: 'p_ch12_speak',
                storyTime: 12000,
                evidence: 'Hold the gate',
            });
            // (3) Present scene -> MUST flag
            const presentCandidates = (0, contradictionDetector_1.generateContradictionCandidates)(db);
            (0, vitest_1.expect)(presentCandidates).toHaveLength(1);
            (0, vitest_1.expect)(presentCandidates[0].kind).toBe('terminal_presence');
            (0, vitest_1.expect)(presentCandidates[0].chapterB).toBe(12);
            const verifier = makeMockProvider(() => ({
                verdict: 'true_contradiction',
                confidence: 0.95,
                explanation: 'Jon died in Chapter 10, so he cannot speak in Chapter 12.',
                suggested_fix: null,
            }));
            const presentRes = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: verifier,
            });
            (0, vitest_1.expect)(presentRes.openCreated).toBe(1);
            // (4) Mark same Ch. 12 scene as flashback -> MUST NOT flag (and auto-resolves prior issue)
            db.prepare(`UPDATE scenes SET time_mode = 'flashback' WHERE id = 'sc12'`).run();
            (0, vitest_1.expect)((0, contradictionDetector_1.generateContradictionCandidates)(db)).toHaveLength(0);
            const flashbackRes = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: verifier,
            });
            (0, vitest_1.expect)(flashbackRes.autoResolved).toBe(1);
            (0, vitest_1.expect)(flashbackRes.issues.filter((i) => i.status === 'contradiction')).toHaveLength(0);
            // (5) Mark Ch. 12 scene as dream -> MUST NOT flag
            db.prepare(`UPDATE scenes SET time_mode = 'dream' WHERE id = 'sc12'`).run();
            // Even a direct trait conflict placed in a dream scene does NOT flag
            (0, facts_1.upsertFact)(db, {
                id: 'f_aria_ch1_eyes',
                entityId: 'aria',
                attribute: 'eye_color',
                value: 'Blue',
                certainty: 'stated',
                paragraphId: 'p_ch10_dead',
                storyTime: 10000,
                evidence: 'Jon fell dead',
            });
            (0, facts_1.upsertFact)(db, {
                id: 'f_aria_dream_eyes',
                entityId: 'aria',
                attribute: 'eye_color',
                value: 'Crimson',
                certainty: 'stated',
                paragraphId: 'p_ch12_speak',
                storyTime: 12000,
                evidence: 'Hold the gate',
            });
            (0, vitest_1.expect)((0, contradictionDetector_1.generateContradictionCandidates)(db)).toHaveLength(0);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('(6) ignoring an issue persists across re-analysis; editing conflicting text auto-closes open issues', async () => {
        let ch2EyeText = 'green eyes';
        let ch2FactVal = 'Green';
        let extractionCalls = 0;
        let verificationCalls = 0;
        const queue = new jobQueue_1.JobQueue({
            repo,
            getExtractionProvider: () => ({
                model: 'mock-ext',
                provider: makeMockProvider((msgs) => {
                    extractionCalls += 1;
                    const userPrompt = msgs.find((m) => m.role === 'user')?.content || '';
                    if (userPrompt.includes('p_e1') || userPrompt.includes('black eyes')) {
                        return {
                            entities_mentioned: [
                                { surface: 'Jon', resolved_entity_id: 'jon', category: 'character' },
                            ],
                            facts: [
                                {
                                    entity: 'Jon',
                                    attribute: 'eye_color',
                                    value: 'Black',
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
                            { surface: 'Jon', resolved_entity_id: 'jon', category: 'character' },
                        ],
                        facts: [
                            {
                                entity: 'Jon',
                                attribute: 'eye_color',
                                value: ch2FactVal,
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: ch2EyeText,
                            },
                        ],
                        events: [],
                        relationships: [],
                        state_changes: [],
                    };
                }),
            }),
            getVerificationProvider: () => ({
                model: 'mock-ver',
                provider: makeMockProvider(() => {
                    verificationCalls += 1;
                    return {
                        verdict: 'true_contradiction',
                        confidence: 0.92,
                        explanation: 'Eye color changed from Black to Green without explanation.',
                        suggested_fix: 'black eyes',
                    };
                }),
            }),
        });
        // Write Ch. 1 and Ch. 2 conflicting paragraphs
        queue.syncParagraphs({
            bookId,
            sceneId: 'sc1',
            paragraphs: [{ pid: 'p_e1', idx: 1, text: 'Jon watched with cold black eyes.' }],
        });
        await queue.waitUntilIdle(bookId);
        queue.syncParagraphs({
            bookId,
            sceneId: 'sc2',
            paragraphs: [{ pid: 'p_e2', idx: 1, text: 'Jon smiled with bright green eyes.' }],
        });
        await queue.waitUntilIdle(bookId);
        let issues = repo.getIssues(bookId);
        const openIssues = issues.filter((i) => i.status === 'contradiction');
        (0, vitest_1.expect)(openIssues).toHaveLength(1);
        const issueId = openIssues[0].id;
        // Ignore the issue
        issues = repo.resolveConflict(bookId, issueId, 'ignore');
        (0, vitest_1.expect)(issues.find((i) => i.id === issueId)?.status).toBe('disguise');
        const prevVerificationCalls = verificationCalls;
        // Re-analyze Ch. 2 (rescanChapter + minor wording edit keeping 'green eyes')
        queue.rescanChapter(bookId, 2);
        await queue.waitUntilIdle(bookId);
        queue.syncParagraphs({
            bookId,
            sceneId: 'sc2',
            paragraphs: [
                { pid: 'p_e2', idx: 1, text: 'Jon smiled warmly with bright green eyes.' },
            ],
        });
        await queue.waitUntilIdle(bookId);
        // Ignored decision persists — verifier wasn't even re-called and no open contradiction returns
        (0, vitest_1.expect)(extractionCalls).toBeGreaterThanOrEqual(4);
        (0, vitest_1.expect)(verificationCalls).toBe(prevVerificationCalls);
        issues = repo.getIssues(bookId);
        (0, vitest_1.expect)(issues.filter((i) => i.status === 'contradiction')).toHaveLength(0);
        (0, vitest_1.expect)(issues.find((i) => i.id === issueId)?.status).toBe('disguise');
        // Now test auto-closing an OPEN issue when the conflicting paragraph text is fixed:
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.prepare('DELETE FROM decisions').run();
            db.prepare('DELETE FROM issues').run();
        }
        finally {
            db.close();
        }
        // Rescan Ch. 2 cleanly to re-open the issue (with no decision)
        queue.rescanChapter(bookId, 2);
        await queue.waitUntilIdle(bookId);
        (0, vitest_1.expect)(repo.getIssues(bookId).filter((i) => i.status === 'contradiction')).toHaveLength(1);
        // Edit p_e2 to fix the contradiction ('black eyes') -> open issue auto-closes to 'resolved'
        ch2EyeText = 'black eyes';
        ch2FactVal = 'Black';
        queue.syncParagraphs({
            bookId,
            sceneId: 'sc2',
            paragraphs: [
                { pid: 'p_e2', idx: 1, text: 'Jon smiled warmly with cold black eyes.' },
            ],
        });
        await queue.waitUntilIdle(bookId);
        const afterFix = repo.getIssues(bookId);
        (0, vitest_1.expect)(afterFix.filter((i) => i.status === 'contradiction')).toHaveLength(0);
        (0, vitest_1.expect)(afterFix.some((i) => i.status === 'resolved')).toBe(true);
    });
    (0, vitest_1.it)('handles overlapping state conflicts, impossible transitions, unclear Maybe routing, and threshold gating', async () => {
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.exec(`
        INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status) VALUES
          ('p_s1', 'sc1', 1, 'Jon waited inside the Citadel.', 'h1', 'analyzed'),
          ('p_s2', 'sc1', 2, 'Jon stood on the Harbor docks.', 'h2', 'analyzed'),
          ('p_d10', 'sc10', 1, 'Jon was slain at the gate.', 'h3', 'analyzed'),
          ('p_a12', 'sc12', 1, 'Jon was alive and well in the hall.', 'h4', 'analyzed');
      `);
            // Overlapping story_time location conflict
            (0, facts_1.upsertFact)(db, {
                id: 'f_loc_1',
                entityId: 'jon',
                attribute: 'location',
                value: 'Citadel',
                certainty: 'stated',
                paragraphId: 'p_s1',
                storyTime: 1000,
                evidence: 'Citadel',
            });
            (0, facts_1.upsertFact)(db, {
                id: 'f_loc_2',
                entityId: 'jon',
                attribute: 'location',
                value: 'Harbor',
                certainty: 'stated',
                paragraphId: 'p_s2',
                storyTime: 1000,
                evidence: 'Harbor',
            });
            // Impossible status transition dead -> alive
            (0, facts_1.upsertFact)(db, {
                id: 'f_st_dead',
                entityId: 'jon',
                attribute: 'status',
                value: 'Dead',
                certainty: 'stated',
                paragraphId: 'p_d10',
                storyTime: 10000,
                evidence: 'slain',
            });
            (0, facts_1.upsertFact)(db, {
                id: 'f_st_alive',
                entityId: 'jon',
                attribute: 'status',
                value: 'Alive',
                certainty: 'stated',
                paragraphId: 'p_a12',
                storyTime: 12000,
                evidence: 'alive and well',
            });
            const candidates = (0, contradictionDetector_1.generateContradictionCandidates)(db);
            (0, vitest_1.expect)(candidates.some((c) => c.kind === 'state_conflict')).toBe(true);
            (0, vitest_1.expect)(candidates.some((c) => c.kind === 'terminal_presence' || c.kind === 'impossible_transition')).toBe(true);
            // Unclear verdict goes to Maybe list; below-threshold true_contradiction does not create open issue
            let idx = 0;
            const mixedVerifier = makeMockProvider(() => {
                idx += 1;
                if (idx === 1) {
                    return {
                        verdict: 'unclear',
                        confidence: 0.55,
                        explanation: 'Could be two moments within the same scene.',
                        suggested_fix: null,
                    };
                }
                return {
                    verdict: 'true_contradiction',
                    confidence: 0.72, // Below default threshold 0.8 -> skipped
                    explanation: 'Low confidence.',
                    suggested_fix: null,
                };
            });
            const res = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: mixedVerifier,
                confidenceThreshold: 0.8,
            });
            (0, vitest_1.expect)(res.openCreated).toBe(0);
            (0, vitest_1.expect)(res.maybeCreated).toBe(1);
            (0, vitest_1.expect)(res.issues.filter((i) => i.isMaybe && i.status === 'contradiction')).toHaveLength(1);
            // Also verify update-canon resolution creates a state_change & sets accepted_as_canon
            const maybeId = res.issues.find((i) => i.isMaybe).id;
            const afterCanon = (0, issues_1.resolveIssueInDb)(db, {
                conflictId: maybeId,
                resolution: 'update-canon',
            });
            (0, vitest_1.expect)(afterCanon.find((i) => i.id === maybeId)?.status).toBe('resolved');
        }
        finally {
            db.close();
        }
    });
});
