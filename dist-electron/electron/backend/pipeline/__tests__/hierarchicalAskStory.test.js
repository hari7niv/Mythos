"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const db_1 = require("../../db");
const jobQueue_1 = require("../../queue/jobQueue");
const askStory_1 = require("../askStory");
const contextPack_1 = require("../contextPack");
const embeddings_1 = require("../embeddings");
const summaries_1 = require("../summaries");
function hashText(text) {
    return crypto_1.default.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}
function makeSemanticVector(text) {
    const lower = text.toLowerCase();
    const compassScore = (lower.includes('compass') ? 1.0 : 0) +
        (lower.includes('silver') ? 0.8 : 0) +
        (lower.includes('drawer') ? 0.6 : 0) +
        (lower.includes('brass') ? 0.4 : 0);
    const traitorScore = (lower.includes('traitor') ? 1.0 : 0) +
        (lower.includes('cassian') ? 0.9 : 0) +
        (lower.includes('cipher') ? 0.8 : 0) +
        (lower.includes('crypt') ? 0.5 : 0);
    const weatherScore = (lower.includes('rain') ? 1.0 : 0) +
        (lower.includes('harbor') ? 0.8 : 0) +
        (lower.includes('fog') ? 0.6 : 0);
    return [compassScore + 0.05, traitorScore + 0.05, weatherScore + 0.05];
}
function makeMockHierarchicalProvider(options) {
    return {
        id: 'mock-step9',
        name: 'Mock Step 9 Provider',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        listModels: async () => [{ id: 'mock-model', name: 'mock-model' }],
        generateJSON: async (schema, messages) => {
            const sys = messages.find((m) => m.role === 'system')?.content || '';
            const usr = messages.map((m) => m.content).join('\n');
            options?.onGenerateJson?.(sys, usr);
            if (sys.includes('Summarize the fiction scene')) {
                const isV2 = usr.includes('red lantern');
                const payload = {
                    summary: isV2
                        ? 'Elena hung the red lantern in the observatory.'
                        : 'Elena locked the silver compass inside the desk drawer.',
                    evidence_quotes: [
                        isV2
                            ? 'Elena hung the red lantern'
                            : 'Elena locked the silver compass',
                    ],
                };
                const parsed = schema.safeParse(payload);
                return parsed.success ? parsed.data : null;
            }
            if (sys.includes('Summarize this chapter')) {
                const isCh1 = usr.includes('CHAPTER 1');
                const isV2 = usr.includes('red lantern');
                const payload = isCh1
                    ? {
                        summary: isV2
                            ? 'Elena signals from the observatory with the red lantern.'
                            : 'Elena secures the silver compass in the observatory.',
                        end_state: {
                            who_is_alive: [{ entity: 'Elena', status: 'alive' }],
                            locations: [{ entity: 'Elena', location: 'Observatory' }],
                            secrets_known: isV2
                                ? [{ holder: 'Elena', secret: 'Red lantern signal is active' }]
                                : [{ holder: 'Elena', secret: 'Silver compass is hidden in desk' }],
                            open_threads: ['Reach the northern crypt'],
                        },
                        evidence_quotes: [],
                    }
                    : {
                        summary: 'Cassian confesses in the crypt that he stole the cipher.',
                        end_state: {
                            who_is_alive: [{ entity: 'Cassian', status: 'alive' }],
                            locations: [{ entity: 'Cassian', location: 'Northern Crypt' }],
                            secrets_known: [{ holder: 'Elena', secret: 'Cassian is the traitor' }],
                            open_threads: ['Recover the cipher'],
                        },
                        evidence_quotes: [],
                    };
                const parsed = schema.safeParse(payload);
                return parsed.success ? parsed.data : null;
            }
            if (sys.includes('Synthesize a concise book-level synopsis')) {
                const isV2 = usr.includes('red lantern');
                const payload = {
                    synopsis: isV2
                        ? 'Elena lights the red lantern signal while uncovering treachery in the north.'
                        : 'Elena hides the silver compass and pursues the cipher thief north.',
                };
                const parsed = schema.safeParse(payload);
                return parsed.success ? parsed.data : null;
            }
            return null;
        },
        chat: async (messages, _opts, onToken) => {
            const prompt = messages.map((m) => m.content).join('\n');
            const reply = options?.chatResponder
                ? options.chatResponder(prompt)
                : "I couldn't find that in your manuscript.";
            if (onToken) {
                for (const chunk of reply.split(/(\s+)/)) {
                    if (chunk)
                        onToken(chunk);
                }
            }
            return reply;
        },
        embed: async (texts) => {
            options?.onEmbedBatch?.(texts);
            return texts.map((t) => makeSemanticVector(t));
        },
        health: async () => ({
            ok: true,
            latencyMs: 1,
            checkedAt: new Date().toISOString(),
        }),
    };
}
function seedFixtureManuscript(repo) {
    const created = repo.createBook({
        title: 'The Compass Cipher',
        author: 'Test Author',
    });
    const bookId = created.id;
    const db = (0, db_1.openBookDatabase)(repo.bookFilePath(bookId));
    try {
        const ch1 = db
            .prepare(`SELECT id, part_id, chapter_number FROM chapters ORDER BY chapter_number ASC LIMIT 1`)
            .get();
        const ch1Id = ch1.id;
        const sc1 = db
            .prepare(`SELECT id FROM scenes WHERE chapter_id = ? LIMIT 1`)
            .get(ch1Id);
        const ch2Id = 'ch-fixture-2';
        const sc2Id = 'sc-fixture-2';
        db.prepare(`INSERT INTO chapters (id, part_id, title, chapter_number, sort_order) VALUES (?, ?, 'Chapter 2: The Crypt', 2, 1)`).run(ch2Id, ch1.part_id);
        db.prepare(`INSERT INTO scenes (id, chapter_id, parent_id, title, chapter_number, sequence_index, story_time, time_mode, pov_entity_id, location_entity_id, cast_ids_json, content_html, word_count)
       VALUES (?, ?, ?, 'The Northern Crypt', 2, 0, 2000, 'present', 'ent-elena', 'loc-crypt', '["ent-elena","ent-cassian"]', '', 24)`).run(sc2Id, ch2Id, ch2Id);
        db.prepare(`UPDATE scenes SET title = 'The Observatory', story_time = 1000 WHERE id = ?`).run(sc1.id);
        // Seed paragraphs across Chapter 1 and Chapter 2
        db.prepare(`DELETE FROM paragraphs`).run();
        const p1Id = 'par-ch1-compass';
        const p1Text = 'Elena locked the silver compass inside the oak desk drawer at dawn.';
        const p2Id = 'par-ch1-rain';
        const p2Text = 'Cold rain rattled against the harbor glass all afternoon.';
        const p3Id = 'par-ch2-traitor';
        const p3Text = 'Inside the northern crypt, Cassian confessed he was the traitor who stole the cipher.';
        const insertPar = db.prepare(`INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status)
       VALUES (?, ?, ?, ?, ?, 'done')`);
        insertPar.run(p1Id, sc1.id, 1, p1Text, hashText(p1Text));
        insertPar.run(p2Id, sc1.id, 2, p2Text, hashText(p2Text));
        insertPar.run(p3Id, sc2Id, 1, p3Text, hashText(p3Text));
        // Seed entities and verified direct facts
        db.prepare(`INSERT OR IGNORE INTO entities (id, name, category)
       VALUES ('ent-elena', 'Elena', 'character'),
              ('ent-cassian', 'Cassian', 'character')`).run();
        db.prepare(`INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, paragraph_id, source_hash, story_time, scope, evidence, status)
       VALUES ('fact-1', 'ent-elena', 'possession', 'silver compass in desk drawer', 'silver compass in desk drawer', 'stated', ?, ?, 1001, 'current', 'silver compass inside the oak desk drawer', 'active'),
              ('fact-2', 'ent-cassian', 'allegiance', 'traitor who stole the cipher', 'traitor who stole the cipher', 'stated', ?, ?, 2001, 'current', 'Cassian confessed he was the traitor', 'active')`).run(p1Id, hashText(p1Text), p3Id, hashText(p3Text));
        return { bookId, ch1Id, ch2Id, p1Id, p2Id, p3Id };
    }
    finally {
        db.close();
    }
}
(0, vitest_1.describe)('Step 9: Hierarchical Memory Layers & Ask-Story', () => {
    let tmpDir;
    let repo;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-step9-test-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
    });
    (0, vitest_1.afterEach)(() => {
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('generates scene summaries, chapter end_state_json, and book synopsis, and regenerates only on paragraph edits', async () => {
        const fixture = seedFixtureManuscript(repo);
        let jsonCallCount = 0;
        const provider = makeMockHierarchicalProvider({
            onGenerateJson: () => {
                jsonCallCount += 1;
            },
        });
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
        try {
            const first = await (0, summaries_1.generateChapterAndBookSummaries)({
                db,
                provider,
                model: 'mock-model',
                chapterId: fixture.ch1Id,
            });
            (0, vitest_1.expect)(first?.updated).toBe(true);
            (0, vitest_1.expect)(first?.scenesUpdated).toBe(1);
            (0, vitest_1.expect)(first?.synopsisUpdated).toBe(true);
            (0, vitest_1.expect)(first?.endState.locations[0].location).toBe('Observatory');
            (0, vitest_1.expect)(first?.endState.secrets_known[0].secret).toContain('Silver compass');
            const sceneRow = db
                .prepare(`SELECT summary FROM scene_summaries LIMIT 1`)
                .get();
            (0, vitest_1.expect)(sceneRow?.summary).toContain('silver compass');
            const metaRow = db
                .prepare(`SELECT synopsis FROM books_meta WHERE id = ?`)
                .get(fixture.bookId);
            (0, vitest_1.expect)(metaRow?.synopsis).toContain('silver compass');
            // Re-running with unchanged hashes should skip LLM calls
            const beforeSecondCalls = jsonCallCount;
            const second = await (0, summaries_1.generateChapterAndBookSummaries)({
                db,
                provider,
                model: 'mock-model',
                chapterId: fixture.ch1Id,
            });
            (0, vitest_1.expect)(second?.updated).toBe(false);
            (0, vitest_1.expect)(jsonCallCount).toBe(beforeSecondCalls);
            // Edit Chapter 1 paragraph -> should regenerate scene, chapter, and book synopsis
            const editedText = 'Elena hung the red lantern in the observatory window at midnight.';
            db.prepare(`UPDATE paragraphs SET text = ?, text_hash = ? WHERE id = ?`).run(editedText, hashText(editedText), fixture.p1Id);
            const third = await (0, summaries_1.generateChapterAndBookSummaries)({
                db,
                provider,
                model: 'mock-model',
                chapterId: fixture.ch1Id,
            });
            (0, vitest_1.expect)(third?.updated).toBe(true);
            (0, vitest_1.expect)(third?.synopsisUpdated).toBe(true);
            (0, vitest_1.expect)(third?.summary).toContain('red lantern');
            const updatedMeta = db
                .prepare(`SELECT synopsis FROM books_meta WHERE id = ?`)
                .get(fixture.bookId);
            (0, vitest_1.expect)(updatedMeta.synopsis).toContain('red lantern');
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('triggers chapter summary via flushChapterSummary and idle timer, and injects previous end_state_json in story_time order into contextPack', async () => {
        const fixture = seedFixtureManuscript(repo);
        const provider = makeMockHierarchicalProvider();
        const queue = new jobQueue_1.JobQueue({
            repo,
            chapterIdleDelayMs: 60,
            getExtractionProvider: () => ({ provider, model: 'mock-model' }),
        });
        try {
            // Flush immediately (simulates leaving chapter)
            await queue.flushChapterSummary(fixture.bookId, 1);
            const dbCheck = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
            try {
                const ch1Sum = dbCheck
                    .prepare(`SELECT summary FROM chapter_summaries WHERE chapter_id = ?`)
                    .get(fixture.ch1Id);
                (0, vitest_1.expect)(ch1Sum?.summary).toContain('silver compass');
            }
            finally {
                dbCheck.close();
            }
            // Verify contextPack for Chapter 2 receives Chapter 1's end_state_json in story order without Ch 1 prose
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
            try {
                const pack = (0, contextPack_1.buildExtractionContextPack)(db, 'sc-fixture-2', 1, 'Inside the northern crypt, Cassian confessed.');
                (0, vitest_1.expect)(pack.previousChapterEndStates.length).toBeGreaterThan(0);
                (0, vitest_1.expect)(pack.promptText).toContain('PREVIOUS CHAPTERS END STATES (STORY ORDER)');
                (0, vitest_1.expect)(pack.promptText).toContain('Silver compass is hidden in desk');
                (0, vitest_1.expect)(pack.promptText).not.toContain('Cold rain rattled against the harbor glass');
                (0, vitest_1.expect)(pack.estimatedTokens).toBeLessThanOrEqual(2500);
            }
            finally {
                db.close();
            }
            // Test automatic idle timer firing after edits to Chapter 2
            queue.scheduleChapterSummary(fixture.bookId, fixture.ch2Id);
            await new Promise((r) => setTimeout(r, 180));
            const db2 = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
            try {
                const ch2Sum = db2
                    .prepare(`SELECT summary, end_state_json FROM chapter_summaries WHERE chapter_id = ?`)
                    .get(fixture.ch2Id);
                (0, vitest_1.expect)(ch2Sum?.summary).toContain('Cassian confesses');
                (0, vitest_1.expect)(ch2Sum?.end_state_json).toContain('Cassian is the traitor');
            }
            finally {
                db2.close();
            }
        }
        finally {
            queue.dispose();
        }
    });
    (0, vitest_1.it)('embeds only new or modified paragraphs and skips unchanged ones', async () => {
        const fixture = seedFixtureManuscript(repo);
        const embeddedBatches = [];
        const provider = makeMockHierarchicalProvider({
            onEmbedBatch: (texts) => embeddedBatches.push(texts),
        });
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
        try {
            const run1 = await (0, embeddings_1.embedChangedParagraphs)({
                db,
                provider,
                model: 'nomic-embed-text',
            });
            (0, vitest_1.expect)(run1.embeddedCount).toBe(3);
            (0, vitest_1.expect)(run1.skippedUnchangedCount).toBe(0);
            // Second run with no changes skips all 3
            const run2 = await (0, embeddings_1.embedChangedParagraphs)({
                db,
                provider,
                model: 'nomic-embed-text',
            });
            (0, vitest_1.expect)(run2.embeddedCount).toBe(0);
            (0, vitest_1.expect)(run2.skippedUnchangedCount).toBe(3);
            // Modify 1 paragraph -> only that 1 paragraph is embedded
            const newText = 'Elena hid the brass astrolabe behind the bookshelf.';
            db.prepare(`UPDATE paragraphs SET text = ?, text_hash = ? WHERE id = ?`).run(newText, hashText(newText), fixture.p1Id);
            embeddedBatches.length = 0;
            const run3 = await (0, embeddings_1.embedChangedParagraphs)({
                db,
                provider,
                model: 'nomic-embed-text',
            });
            (0, vitest_1.expect)(run3.embeddedCount).toBe(1);
            (0, vitest_1.expect)(run3.skippedUnchangedCount).toBe(2);
            (0, vitest_1.expect)(embeddedBatches[0]).toEqual([newText]);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('ranks hybrid retrieval accurately and strictly enforces maxChapter spoiler scoping', async () => {
        const fixture = seedFixtureManuscript(repo);
        const provider = makeMockHierarchicalProvider();
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
        try {
            await (0, embeddings_1.embedChangedParagraphs)({ db, provider, model: 'nomic-embed-text' });
            // Query Chapter 1 question -> ranks compass paragraph #1
            const compassRetrieval = await (0, askStory_1.retrieveAskStoryContext)({
                db,
                query: 'Where did Elena hide the silver compass?',
                scope: { maxChapter: 1 },
                embeddingsProvider: provider,
                embeddingsModel: 'nomic-embed-text',
            });
            (0, vitest_1.expect)(compassRetrieval.passages.length).toBeGreaterThan(0);
            (0, vitest_1.expect)(compassRetrieval.passages[0].paragraphId).toBe(fixture.p1Id);
            (0, vitest_1.expect)(compassRetrieval.passages.every((p) => p.chapterNumber <= 1)).toBe(true);
            // Query Chapter 2 spoiler while maxChapter=1 -> Chapter 2 paragraph & fact must NOT appear
            const scopedOut = await (0, askStory_1.retrieveAskStoryContext)({
                db,
                query: 'Who is the traitor who stole the cipher?',
                scope: { maxChapter: 1 },
                embeddingsProvider: provider,
                embeddingsModel: 'nomic-embed-text',
            });
            (0, vitest_1.expect)(scopedOut.passages.some((p) => p.paragraphId === fixture.p3Id)).toBe(false);
            (0, vitest_1.expect)(scopedOut.directFacts.some((f) => f.paragraphId === fixture.p3Id)).toBe(false);
            // Query with maxChapter=2 -> finds and ranks Chapter 2 confession paragraph first
            const scopedIn = await (0, askStory_1.retrieveAskStoryContext)({
                db,
                query: 'Who is the traitor who stole the cipher?',
                scope: { maxChapter: 2 },
                embeddingsProvider: provider,
                embeddingsModel: 'nomic-embed-text',
            });
            (0, vitest_1.expect)(scopedIn.passages[0]?.paragraphId).toBe(fixture.p3Id);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('streams Ask-story tokens, validates cited paragraph IDs in SQLite, and drops ungrounded answers', async () => {
        const fixture = seedFixtureManuscript(repo);
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(fixture.bookId));
        try {
            const validProvider = makeMockHierarchicalProvider({
                chatResponder: () => `Elena locked the silver compass in the oak desk drawer [pid:${fixture.p1Id}].`,
            });
            await (0, embeddings_1.embedChangedParagraphs)({
                db,
                provider: validProvider,
                model: 'nomic-embed-text',
            });
            const tokens = [];
            const goodAnswer = await (0, askStory_1.answerAskStory)({
                db,
                query: 'Where is the silver compass?',
                scope: { maxChapter: 1 },
                chatProvider: validProvider,
                chatModel: 'mock-model',
                embeddingsProvider: validProvider,
                embeddingsModel: 'nomic-embed-text',
                onToken: (tok) => tokens.push(tok),
            });
            (0, vitest_1.expect)(tokens.join('')).toContain('silver compass');
            (0, vitest_1.expect)(goodAnswer.answer).toContain('oak desk drawer');
            (0, vitest_1.expect)(goodAnswer.answer).not.toContain('[pid:');
            (0, vitest_1.expect)(goodAnswer.citations).toHaveLength(1);
            (0, vitest_1.expect)(goodAnswer.citations[0].paragraphIndex).toBe(1);
            (0, vitest_1.expect)(goodAnswer.citations[0].chapterNumber).toBe(1);
            // Hallucinated or out-of-scope citation IDs must be rejected -> fallback NO_MANUSCRIPT_ANSWER
            const hallucinatingProvider = makeMockHierarchicalProvider({
                chatResponder: () => `Cassian stole the cipher [pid:${fixture.p3Id}] [pid:nonexistent-pid].`,
            });
            const rejected = await (0, askStory_1.answerAskStory)({
                db,
                query: 'Who stole the cipher?',
                scope: { maxChapter: 1 },
                chatProvider: hallucinatingProvider,
                chatModel: 'mock-model',
            });
            (0, vitest_1.expect)(rejected.answer).toBe(askStory_1.NO_MANUSCRIPT_ANSWER);
            (0, vitest_1.expect)(rejected.citations).toEqual([]);
        }
        finally {
            db.close();
        }
    });
});
