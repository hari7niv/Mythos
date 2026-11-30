"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const jobQueue_1 = require("../../queue/jobQueue");
const index_1 = require("../index");
function makeMockProvider(handler) {
    return {
        id: 'mock',
        name: 'Mock',
        type: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        listModels: async () => [],
        generateJSON: async (schema, messages) => {
            const parsed = schema.safeParse(handler(messages));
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
(0, vitest_1.describe)('Step 8: Derived Timeline, Relationship Graph, Scrubber & project:delta', () => {
    let tmpDir;
    let repo;
    let bookId;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-tlgraph-test-'));
        repo = new index_1.SqliteBookRepository(tmpDir);
        const book = repo.createBook({ title: 'Chronicle', author: 'Writer' });
        bookId = book.id;
        const db = (0, index_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            db.exec(`
        INSERT OR IGNORE INTO parts (id, book_id, title, type, sort_order)
        VALUES ('part1', '${bookId}', 'Part I', 'part', 1);

        INSERT OR IGNORE INTO chapters (id, part_id, title, chapter_number, sort_order) VALUES
          ('ch1', 'part1', 'Chapter 1', 1, 1),
          ('ch2', 'part1', 'Chapter 2', 2, 2),
          ('ch3', 'part1', 'Chapter 3', 3, 3);

        INSERT OR IGNORE INTO entities (id, name, category, status, initials) VALUES
          ('elena', 'Elena Vance', 'character', 'confirmed', 'EV'),
          ('marcus', 'Marcus Thorne', 'character', 'confirmed', 'MT'),
          ('sera', 'Sera Kael', 'character', 'confirmed', 'SK'),
          ('citadel', 'Glass Citadel', 'location', 'confirmed', 'GC'),
          ('harbor', 'Harbor Ward', 'location', 'confirmed', 'HW');

        INSERT OR IGNORE INTO scenes (
          id, chapter_id, parent_id, title, chapter_number, sequence_index,
          story_time, time_mode, pov_entity_id, location_entity_id, cast_ids_json, content_html
        ) VALUES
          ('sc1', 'ch1', 'ch1', 'Scene 1', 1, 1, 1000, 'present', 'elena', 'citadel', '["elena","marcus"]', '<p>S1</p>'),
          ('sc2', 'ch2', 'ch2', 'Scene 2', 2, 2, 2000, 'present', 'marcus', 'harbor', '["elena","marcus","sera"]', '<p>S2</p>'),
          ('sc3_fb', 'ch3', 'ch3', 'Early Memory', 3, 3, 500, 'flashback', 'sera', 'citadel', '["sera","elena"]', '<p>S3</p>');
      `);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.afterEach)(() => {
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('orders timeline by story_time vs reading order and applies any-of/all-of, chapter, location, and POV filters', () => {
        const db = (0, index_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            const e1 = (0, index_1.createManualEventInDb)(db, {
                chapterNumber: 1,
                title: 'Council Meeting',
                summary: 'Elena and Marcus argue.',
                sceneId: 'sc1',
                participantIds: ['elena', 'marcus'],
            });
            const e2 = (0, index_1.createManualEventInDb)(db, {
                chapterNumber: 2,
                title: 'Dock Ambush',
                summary: 'Marcus meets Sera.',
                sceneId: 'sc2',
                participantIds: ['marcus', 'sera'],
            });
            const e3 = (0, index_1.createManualEventInDb)(db, {
                chapterNumber: 3,
                title: 'Childhood Vow',
                summary: 'Sera and Elena make a pact.',
                sceneId: 'sc3_fb', // Flashback story_time = 500
                participantIds: ['sera', 'elena'],
            });
            // Story order places sc3_fb (500) first
            const storyOrder = (0, index_1.queryTimelineEventsInDb)(db, { orderMode: 'story' });
            (0, vitest_1.expect)(storyOrder.map((e) => e.id)).toEqual([e3.id, e1.id, e2.id]);
            // Reading order places Chapter 1 -> Chapter 2 -> Chapter 3
            const readingOrder = (0, index_1.queryTimelineEventsInDb)(db, { orderMode: 'reading' });
            (0, vitest_1.expect)(readingOrder.map((e) => e.id)).toEqual([e1.id, e2.id, e3.id]);
            // Character any-of filter
            const anySeraOrElena = (0, index_1.queryTimelineEventsInDb)(db, {
                characterIds: ['sera', 'elena'],
                matchMode: 'any',
            });
            (0, vitest_1.expect)(anySeraOrElena).toHaveLength(3);
            // Character all-of filter (must include both sera and elena -> sc2 only has marcus+sera unless scene cast includes elena; sc2 cast HAS elena, e1 has no sera!)
            const allSeraAndMarcus = (0, index_1.queryTimelineEventsInDb)(db, {
                characterIds: ['sera', 'marcus'],
                matchMode: 'all',
            });
            (0, vitest_1.expect)(allSeraAndMarcus.map((e) => e.id)).toEqual([e2.id]);
            // POV-only filter (only events whose scene POV is Elena -> sc1)
            const povElena = (0, index_1.queryTimelineEventsInDb)(db, {
                characterIds: ['elena'],
                povOnly: true,
            });
            (0, vitest_1.expect)(povElena.map((e) => e.id)).toEqual([e1.id]);
            // Chapter range filter
            const ch2Only = (0, index_1.queryTimelineEventsInDb)(db, {
                chapterFrom: 2,
                chapterTo: 2,
            });
            (0, vitest_1.expect)(ch2Only.map((e) => e.id)).toEqual([e2.id]);
            // Location filter
            const harborEvents = (0, index_1.queryTimelineEventsInDb)(db, {
                locationId: 'harbor',
            });
            (0, vitest_1.expect)(harborEvents.map((e) => e.id)).toEqual([e2.id]);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('derives relationship graph with appearance sizing, co-occurrence strength, scrubber states, and open-issue highlighting', () => {
        const db = (0, index_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            // Elena appears in sc1, sc2, sc3_fb (3 scenes); Marcus in sc1, sc2 (2 scenes); Sera in sc2, sc3_fb (2 scenes)
            // Co-occurrence: Elena+Marcus = 2 scenes (sc1, sc2); Marcus+Sera = 1 scene (sc2)
            db.exec(`
        INSERT INTO relationships (id, a_id, b_id, type, directed, from_story_time, broken_at_chapter, revealed_at_chapter, is_secret, label)
        VALUES
          ('rel_em', 'elena', 'marcus', 'Allies', 1, 1, 2, NULL, 0, 'Sworn Partners'),
          ('rel_ms', 'marcus', 'sera', 'Secretly Betrayed', 1, 2, NULL, 3, 1, 'Secret Pact');

        INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, source_hash, story_time, scope, evidence, status)
        VALUES
          ('f_m_dead', 'marcus', 'status', 'Dead', 'dead', 'stated', 'h_dead', 2000, 'current', 'fell dead', 'active');

        INSERT INTO issues (id, kind, fact_a_id, status, confidence, explanation, created_at, is_maybe, scene_id, extra_json)
        VALUES
          ('iss_em', 'contradiction', 'f_m_dead', 'open', 0.95, 'Conflict involving Elena and Marcus.', '2026-01-01', 0, 'sc1',
           '{"entityId":"elena","conflictingText":"Marcus smiled","sceneId":"sc1"}');
      `);
            // Scrubber at Chapter 1 (upToStoryTime = 1500):
            // - rel_em exists and is NOT broken yet; rel_ms (ch 2) does NOT exist yet!
            // - Marcus is alive at Ch 1 (death is at 2000)
            const gCh1 = (0, index_1.getDerivedRelationshipGraphInDb)(db, 1500);
            (0, vitest_1.expect)(gCh1.edges.map((e) => e.id)).toEqual(['rel_em']);
            (0, vitest_1.expect)(gCh1.edges[0].isBroken).toBe(false);
            (0, vitest_1.expect)(gCh1.edges[0].directed).toBe(true);
            (0, vitest_1.expect)(gCh1.edges[0].hasOpenIssue).toBe(true);
            const marcusCh1 = gCh1.nodes.find((n) => n.id === 'marcus');
            (0, vitest_1.expect)(marcusCh1.status).toBe('alive');
            // Scrubber at Chapter 2 (upToStoryTime = 2500):
            // - rel_em IS broken at Ch. 2; rel_ms appears as secret (not yet revealed until Ch. 3)
            // - Elena has 3 appearances (larger nodeScale than Marcus's 2 appearances)
            // - rel_em co-occurrence strength (2 scenes) > rel_ms (1 scene)
            const gCh2 = (0, index_1.getDerivedRelationshipGraphInDb)(db, 2500);
            const elenaNode = gCh2.nodes.find((n) => n.id === 'elena');
            const marcusNode = gCh2.nodes.find((n) => n.id === 'marcus');
            (0, vitest_1.expect)(elenaNode.appearanceCount).toBe(3);
            (0, vitest_1.expect)(marcusNode.appearanceCount).toBe(2);
            (0, vitest_1.expect)(elenaNode.nodeScale).toBeGreaterThan(marcusNode.nodeScale);
            (0, vitest_1.expect)(marcusNode.status).toBe('dead');
            const edgeEM = gCh2.edges.find((e) => e.id === 'rel_em');
            const edgeMS = gCh2.edges.find((e) => e.id === 'rel_ms');
            (0, vitest_1.expect)(edgeEM.isBroken).toBe(true);
            (0, vitest_1.expect)(edgeEM.coOccurrenceCount).toBe(2);
            (0, vitest_1.expect)(edgeMS.isSecret).toBe(true);
            (0, vitest_1.expect)(edgeMS.isRevealed).toBe(false);
            (0, vitest_1.expect)(edgeEM.strength).toBeGreaterThan(edgeMS.strength);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('emits project:delta after analysis jobs and preserves user-edited/manual events across re-analysis', async () => {
        const deltas = [];
        let extractionPass = 1;
        const queue = new jobQueue_1.JobQueue({
            repo,
            onProjectDelta: (d) => deltas.push(d),
            getExtractionProvider: () => ({
                model: 'mock-ext',
                provider: makeMockProvider(() => {
                    if (extractionPass === 1) {
                        return {
                            entities_mentioned: [
                                { surface: 'Elena', resolved_entity_id: 'elena', category: 'character' },
                            ],
                            facts: [
                                {
                                    entity: 'Elena',
                                    attribute: 'eye_color',
                                    value: 'Green',
                                    scope: 'permanent',
                                    certainty: 'stated',
                                    claimed_by: null,
                                    evidence: 'green eyes',
                                },
                            ],
                            events: [
                                {
                                    title: 'Extracted Beat V1',
                                    summary: 'Elena inspected the ledger.',
                                    participants: ['Elena'],
                                    location: 'Glass Citadel',
                                },
                            ],
                            relationships: [
                                {
                                    a: 'Elena',
                                    b: 'Marcus',
                                    type: 'Allies',
                                    directed: false,
                                    evidence: 'allied beside Marcus',
                                },
                            ],
                            state_changes: [],
                        };
                    }
                    return {
                        entities_mentioned: [],
                        facts: [
                            {
                                entity: 'Elena',
                                attribute: 'eye_color',
                                value: 'Black',
                                scope: 'permanent',
                                certainty: 'stated',
                                claimed_by: null,
                                evidence: 'black eyes',
                            },
                        ],
                        events: [
                            {
                                title: 'Extracted Beat V2',
                                summary: 'Elena slammed the ledger.',
                                participants: ['Elena'],
                                location: null,
                            },
                        ],
                        relationships: [],
                        state_changes: [],
                    };
                }),
            }),
            getVerificationProvider: () => ({
                model: 'mock-ver',
                provider: makeMockProvider(() => ({
                    verdict: 'true_contradiction',
                    confidence: 0.91,
                    explanation: 'Eye color changed between passages.',
                    suggested_fix: 'green eyes',
                })),
            }),
        });
        // Pass 1 extraction in sc1
        queue.syncParagraphs({
            bookId,
            sceneId: 'sc1',
            paragraphs: [
                {
                    pid: 'p_delta_1',
                    idx: 1,
                    text: 'Elena had green eyes and allied beside Marcus in the Glass Citadel.',
                },
            ],
        });
        await queue.waitUntilIdle(bookId);
        (0, vitest_1.expect)(deltas.length).toBeGreaterThanOrEqual(1);
        const firstDelta = deltas[deltas.length - 1];
        (0, vitest_1.expect)(firstDelta.bookId).toBe(bookId);
        (0, vitest_1.expect)(firstDelta.changedIds.entities).toContain('elena');
        (0, vitest_1.expect)(firstDelta.changedIds.facts.length).toBeGreaterThanOrEqual(1);
        (0, vitest_1.expect)(firstDelta.changedIds.events).toHaveLength(1);
        (0, vitest_1.expect)(firstDelta.changedIds.relationships).toHaveLength(1);
        // User creates a manual event AND edits the extracted event (flagging it 'user')
        const dbEdit = (0, index_1.openBookDatabase)(repo.bookFilePath(bookId));
        let manualId = '';
        let editedExtractedId = '';
        try {
            const m = (0, index_1.createManualEventInDb)(dbEdit, {
                chapterNumber: 1,
                title: 'Author Note Beat',
                summary: 'Handmade story beat.',
                sceneId: 'sc1',
            });
            manualId = m.id;
            editedExtractedId = firstDelta.changedIds.events[0];
            (0, index_1.updateEventInDb)(dbEdit, editedExtractedId, {
                title: 'Author Renamed Beat',
                summary: 'Kept even after re-analysis.',
            });
            (0, index_1.reorderEventsInDb)(dbEdit, manualId, editedExtractedId, 'story');
        }
        finally {
            dbEdit.close();
        }
        // Pass 2 re-analysis on sc2 (triggers contradiction) + re-edit sc1 p_delta_1
        extractionPass = 2;
        queue.syncParagraphs({
            bookId,
            sceneId: 'sc1',
            paragraphs: [
                {
                    pid: 'p_delta_1',
                    idx: 1,
                    text: 'Elena had black eyes and slammed the ledger.',
                },
            ],
        });
        await queue.waitUntilIdle(bookId);
        // Verify user manual event + user-edited event both survived re-analysis intact, while new extracted event V2 was added
        const dbCheck = (0, index_1.openBookDatabase)(repo.bookFilePath(bookId));
        try {
            const allEvents = (0, index_1.queryTimelineEventsInDb)(dbCheck);
            const titles = allEvents.map((e) => e.title);
            (0, vitest_1.expect)(titles).toContain('Author Note Beat');
            (0, vitest_1.expect)(titles).toContain('Author Renamed Beat');
            (0, vitest_1.expect)(titles).toContain('Extracted Beat V2');
            (0, vitest_1.expect)(allEvents.find((e) => e.id === editedExtractedId)?.origin).toBe('user');
            (0, vitest_1.expect)(allEvents.find((e) => e.id === manualId)?.origin).toBe('user');
        }
        finally {
            dbCheck.close();
        }
    });
});
