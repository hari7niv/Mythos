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
const jobQueue_1 = require("../../queue/jobQueue");
const index_1 = require("../index");
(0, vitest_1.describe)('Step 10: Local Spelling (nspell) & Optional LanguageTool Grammar', () => {
    let tmpDir;
    let repo;
    (0, vitest_1.beforeEach)(() => {
        tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-writing-test-'));
        repo = new db_1.SqliteBookRepository(tmpDir);
    });
    (0, vitest_1.afterEach)(() => {
        vitest_1.vi.restoreAllMocks();
        fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
    });
    (0, vitest_1.it)('checks spelling offline with bundled en-US and en-GB Hunspell dictionaries and flags typos without network calls', () => {
        const fetchSpy = vitest_1.vi.spyOn(globalThis, 'fetch');
        const book = repo.createBook({ title: 'Spell Test', author: 'Author' });
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
        try {
            const usIssues = (0, index_1.checkParagraphSpelling)({
                db,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'The colour of teh sky seemed mysterius.',
                locale: 'en-US',
            });
            const usWords = usIssues.map((i) => i.word);
            (0, vitest_1.expect)(usWords).toContain('colour');
            (0, vitest_1.expect)(usWords).toContain('teh');
            (0, vitest_1.expect)(usWords).toContain('mysterius');
            (0, vitest_1.expect)(usIssues.find((i) => i.word === 'teh')?.suggestions?.length).toBeGreaterThan(0);
            // Switching to en-GB accepts "colour" while still catching "teh" and "mysterius"
            const gbIssues = (0, index_1.checkParagraphSpelling)({
                db,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'The colour of teh sky seemed mysterius.',
                locale: 'en-GB',
            });
            const gbWords = gbIssues.map((i) => i.word);
            (0, vitest_1.expect)(gbWords).not.toContain('colour');
            (0, vitest_1.expect)(gbWords).toContain('teh');
            (0, vitest_1.expect)(gbWords).toContain('mysterius');
            (0, vitest_1.expect)(fetchSpy).not.toHaveBeenCalled();
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('auto-excludes entity names, multi-word parts, possessives, and aliases from spellcheck', () => {
        const book = repo.createBook({ title: 'Entity Exclusion', author: 'Author' });
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
        try {
            db.prepare(`INSERT INTO entities (id, name, category, status)
         VALUES ('e1', 'Kaelen Thorne', 'character', 'confirmed'),
                ('e2', 'Vaeloria', 'place', 'confirmed')`).run();
            db.prepare(`INSERT INTO aliases (entity_id, alias) VALUES ('e1', 'Shadowwalker')`).run();
            const issues = (0, index_1.checkParagraphSpelling)({
                db,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: "Kaelen Thorne rode across Vaeloria with Shadowwalker's lantern and dropped a speling error.",
                locale: 'en-US',
            });
            const flagged = issues.map((i) => i.word);
            (0, vitest_1.expect)(flagged).not.toContain('Kaelen');
            (0, vitest_1.expect)(flagged).not.toContain('Thorne');
            (0, vitest_1.expect)(flagged).not.toContain('Vaeloria');
            (0, vitest_1.expect)(flagged).not.toContain("Shadowwalker's");
            (0, vitest_1.expect)(flagged).toEqual(['speling']);
        }
        finally {
            db.close();
        }
    });
    (0, vitest_1.it)('isolates per-book custom dictionary and ignore entries across separate books', () => {
        const bookA = repo.createBook({ title: 'Book A', author: 'Author' });
        const bookB = repo.createBook({ title: 'Book B', author: 'Author' });
        const dbA = (0, db_1.openBookDatabase)(repo.bookFilePath(bookA.id));
        const dbB = (0, db_1.openBookDatabase)(repo.bookFilePath(bookB.id));
        try {
            // Both flag invented word "starsteel" initially
            (0, vitest_1.expect)((0, index_1.checkParagraphSpelling)({
                db: dbA,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'She forged the starsteel blade.',
            }).map((i) => i.word)).toEqual(['starsteel']);
            (0, vitest_1.expect)((0, index_1.checkParagraphSpelling)({
                db: dbB,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'She forged the starsteel blade.',
            }).map((i) => i.word)).toEqual(['starsteel']);
            // Add "starsteel" ONLY to Book A's dictionary
            (0, index_1.addWordToBookDictionary)(dbA, 'starsteel', 'custom');
            (0, vitest_1.expect)((0, index_1.checkParagraphSpelling)({
                db: dbA,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'She forged the starsteel blade.',
            })).toEqual([]);
            // Book B still flags "starsteel"
            (0, vitest_1.expect)((0, index_1.checkParagraphSpelling)({
                db: dbB,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'She forged the starsteel blade.',
            }).map((i) => i.word)).toEqual(['starsteel']);
            // Removing from Book A dictionary flags it again
            (0, index_1.removeWordFromBookDictionary)(dbA, 'starsteel');
            (0, vitest_1.expect)((0, index_1.checkParagraphSpelling)({
                db: dbA,
                paragraphId: 'p1',
                paragraphIndex: 1,
                text: 'She forged the starsteel blade.',
            }).map((i) => i.word)).toEqual(['starsteel']);
        }
        finally {
            dbA.close();
            dbB.close();
        }
    });
    (0, vitest_1.it)('reports clear Java/JAR setup hints when LanguageTool is missing and filters dialogue fragments when fiction toggle is enabled', async () => {
        const noJavaLt = new index_1.LocalLanguageToolManager({
            userDataPath: tmpDir,
            javaDetector: async () => ({ available: false }),
        });
        const missingJavaStatus = await noJavaLt.ensureStatus({
            dictionaryLocale: 'en-US',
            languageToolEnabled: true,
            allowFragmentsInFiction: true,
        });
        (0, vitest_1.expect)(missingJavaStatus.state).toBe('missing-java');
        (0, vitest_1.expect)(missingJavaStatus.downloadHint).toContain('Java 17+');
        const noJarLt = new index_1.LocalLanguageToolManager({
            userDataPath: tmpDir,
            javaDetector: async () => ({ available: true, version: '21.0.1' }),
        });
        const missingJarStatus = await noJarLt.ensureStatus({
            dictionaryLocale: 'en-US',
            languageToolEnabled: true,
            allowFragmentsInFiction: true,
        });
        (0, vitest_1.expect)(missingJarStatus.state).toBe('missing-jar');
        (0, vitest_1.expect)(missingJarStatus.downloadHint).toContain('languagetool-server.jar');
        // Local fetcher test + dialogue fragment skipping toggle
        const requestedUrls = [];
        const text = '"Wait here." The guards walks toward the gate.';
        const fragOffset = text.indexOf('Wait here.');
        const gramOffset = text.indexOf('walks');
        const mockLt = new index_1.LocalLanguageToolManager({
            userDataPath: tmpDir,
            fetcher: async (url) => {
                requestedUrls.push(url);
                return {
                    matches: [
                        {
                            message: 'Consider revising this sentence fragment.',
                            shortMessage: 'Sentence fragment',
                            offset: fragOffset,
                            length: 'Wait here.'.length,
                            replacements: [{ value: 'Please wait here.' }],
                            rule: {
                                id: 'SENTENCE_FRAGMENT',
                                description: 'Sentence fragment',
                                issueType: 'style',
                            },
                        },
                        {
                            message: 'Use "walk" with plural subject "guards".',
                            shortMessage: 'Subject-verb agreement',
                            offset: gramOffset,
                            length: 'walks'.length,
                            replacements: [{ value: 'walk' }],
                            rule: {
                                id: 'SUBJECT_VERB_AGREEMENT_PLURAL',
                                description: 'Subject-verb agreement',
                                issueType: 'grammar',
                            },
                        },
                    ],
                };
            },
        });
        // With allowFragmentsInFiction: true -> fragment skipped, grammar agreement kept
        const fictionFiltered = await mockLt.checkParagraph({
            text,
            paragraphId: 'p1',
            paragraphIndex: 1,
            locale: 'en-US',
            allowFragmentsInFiction: true,
            overridePort: 8081,
        });
        (0, vitest_1.expect)(requestedUrls[0]).toBe('http://127.0.0.1:8081/v2/check');
        (0, vitest_1.expect)(fictionFiltered.map((i) => i.word)).toEqual(['walks']);
        (0, vitest_1.expect)(fictionFiltered[0].type).toBe('grammar');
        // With allowFragmentsInFiction: false -> both fragment and agreement error returned
        const strictGrammar = await mockLt.checkParagraph({
            text,
            paragraphId: 'p1',
            paragraphIndex: 1,
            locale: 'en-US',
            allowFragmentsInFiction: false,
            overridePort: 8081,
        });
        (0, vitest_1.expect)(strictGrammar.map((i) => i.word)).toEqual(['Wait here.', 'walks']);
    });
    (0, vitest_1.it)('runs offline spellchecking automatically on paragraph completion inside JobQueue without any LLM configured', async () => {
        const book = repo.createBook({ title: 'Queue Spellcheck', author: 'Author' });
        const sceneId = Object.keys(book.scenes)[0];
        const emitted = [];
        const queue = new jobQueue_1.JobQueue({
            repo,
            getSpellGrammarSettings: () => ({
                dictionaryLocale: 'en-US',
                languageToolEnabled: false,
                allowFragmentsInFiction: true,
            }),
            onWritingIssuesChanged: (payload) => {
                emitted.push({ sceneId: payload.sceneId, issues: payload.issues });
            },
        });
        try {
            queue.syncParagraphs({
                bookId: book.id,
                sceneId,
                activePid: 'p1',
                paragraphs: [
                    {
                        pid: 'p1',
                        idx: 1,
                        text: 'Elena opened teh wooden chest carefully.',
                    },
                ],
            });
            await queue.waitUntilIdle(book.id);
            (0, vitest_1.expect)(emitted.length).toBeGreaterThan(0);
            const lastEmitted = emitted[emitted.length - 1];
            (0, vitest_1.expect)(lastEmitted.issues.some((i) => i.word === 'teh')).toBe(true);
            const db = (0, db_1.openBookDatabase)(repo.bookFilePath(book.id));
            try {
                const persisted = (0, index_1.getSceneWritingIssuesFromDb)(db, sceneId);
                (0, vitest_1.expect)(persisted.some((i) => i.word === 'teh')).toBe(true);
                // Verify direct checkAndPersistParagraphWritingIssues clears issues when corrected
                const cleaned = await (0, index_1.checkAndPersistParagraphWritingIssues)({
                    db,
                    sceneId,
                    paragraphId: 'p1',
                    paragraphIndex: 1,
                    text: 'Elena opened the wooden chest carefully.',
                    sourceHash: 'clean-hash',
                    settings: {
                        dictionaryLocale: 'en-US',
                        languageToolEnabled: false,
                        allowFragmentsInFiction: true,
                    },
                });
                (0, vitest_1.expect)(cleaned).toEqual([]);
            }
            finally {
                db.close();
            }
        }
        finally {
            queue.dispose();
        }
    });
});
