"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const docx_1 = require("docx");
const vitest_1 = require("vitest");
const importPreviewOps_1 = require("../../../../src/utils/importPreviewOps");
const db_1 = require("../../db");
const index_1 = require("../index");
function createTempDir(prefix) {
    return fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), prefix));
}
(0, vitest_1.describe)('Phase H1: Manuscript Import, Preview Splitting & Round-Trip Export', () => {
    const dirsToClean = [];
    (0, vitest_1.afterEach)(() => {
        while (dirsToClean.length > 0) {
            const dir = dirsToClean.pop();
            fs_1.default.rmSync(dir, { recursive: true, force: true });
        }
    });
    (0, vitest_1.it)('detects chapter boundaries from Markdown headings, Chapter N, page breaks, and *** scene breaks while preserving formatting', async () => {
        const md = [
            '# The Glass Tide',
            '',
            '## Chapter 1: Arrival at Dusk',
            '',
            'Mara gripped the **brass lantern** with *steady* hands.',
            '',
            '***',
            '',
            '### Later at the Pier',
            '',
            '> The harbor bell rang twice.',
            '',
            'Chapter II: The Vault',
            '',
            'Inside the vault stood *Rowan*, silent as stone.',
            '',
            '<!-- pagebreak -->',
            '',
            'Beneath the floor, water stirred.',
        ].join('\n');
        const preview = await (0, index_1.parseManuscriptTextToPreview)({
            kind: 'md',
            text: md,
            sourceName: 'glass-tide.md',
        });
        (0, vitest_1.expect)(preview.suggestedTitle).toBe('The Glass Tide');
        (0, vitest_1.expect)(preview.chapters).toHaveLength(3);
        (0, vitest_1.expect)(preview.chapters[0].title).toBe('Chapter 1: Arrival at Dusk');
        (0, vitest_1.expect)(preview.chapters[0].breakReason).toBe('h2');
        (0, vitest_1.expect)(preview.chapters[0].scenes).toHaveLength(2);
        (0, vitest_1.expect)(preview.chapters[0].scenes[0].contentHtml).toContain('<strong>brass lantern</strong>');
        (0, vitest_1.expect)(preview.chapters[0].scenes[0].contentHtml).toContain('<em>steady</em>');
        (0, vitest_1.expect)(preview.chapters[0].scenes[1].contentHtml).toContain('<h3>Later at the Pier</h3>');
        (0, vitest_1.expect)(preview.chapters[0].scenes[1].contentHtml).toContain('<blockquote>');
        (0, vitest_1.expect)(preview.chapters[1].title).toBe('Chapter II: The Vault');
        (0, vitest_1.expect)(preview.chapters[1].breakReason).toBe('heading-keyword');
        (0, vitest_1.expect)(preview.chapters[1].scenes[0].contentHtml).toContain('<em>Rowan</em>');
        (0, vitest_1.expect)(preview.chapters[2].breakReason).toBe('page-break');
        (0, vitest_1.expect)(preview.chapters[2].scenes[0].contentHtml).toContain('water stirred');
    });
    (0, vitest_1.it)('supports preview rename, merge, scene-split, promote ***, and paragraph-split operations', async () => {
        const plain = [
            'Chapter 1',
            '',
            'First paragraph in opening.',
            '',
            'Second paragraph in opening.',
            '',
            '***',
            '',
            'Scene two paragraph.',
            '',
            'Chapter 2',
            '',
            'Second chapter prose.',
        ].join('\n');
        const preview = await (0, index_1.parseManuscriptTextToPreview)({
            kind: 'txt',
            text: plain,
            sourceName: 'draft.txt',
        });
        (0, vitest_1.expect)(preview.chapters).toHaveLength(2);
        (0, vitest_1.expect)(preview.chapters[0].scenes).toHaveLength(2);
        // Rename
        const renamed = (0, importPreviewOps_1.renameChapterDraft)(preview.chapters, preview.chapters[1].id, 'Aftermath');
        (0, vitest_1.expect)(renamed[1].title).toBe('Aftermath');
        // Merge Chapter 2 into Chapter 1
        const merged = (0, importPreviewOps_1.mergeChapterWithPrevious)(renamed, renamed[1].id);
        (0, vitest_1.expect)(merged).toHaveLength(1);
        (0, vitest_1.expect)(merged[0].scenes).toHaveLength(3);
        // Split back at scene index 2
        const splitAtScene = (0, importPreviewOps_1.splitChapterAtScene)(merged, merged[0].id, 2);
        (0, vitest_1.expect)(splitAtScene).toHaveLength(2);
        (0, vitest_1.expect)(splitAtScene[1].chapterNumber).toBe(2);
        // Split Chapter 1 first scene at paragraph 1
        const splitAtPara = (0, importPreviewOps_1.splitChapterAtParagraph)(splitAtScene, splitAtScene[0].id, splitAtScene[0].scenes[0].id, 1);
        (0, vitest_1.expect)(splitAtPara).toHaveLength(3);
        (0, vitest_1.expect)(splitAtPara[0].scenes[0].paragraphCount).toBe(1);
        // Promote remaining *** breaks to chapters
        const promoted = (0, importPreviewOps_1.promoteSceneBreaksToChapters)(preview.chapters);
        (0, vitest_1.expect)(promoted).toHaveLength(3);
    });
    (0, vitest_1.it)('imports .docx via mammoth preserving italics/bold/headings/page breaks without altering source file, and round-trips through .docx and .md export', async () => {
        const tmpDir = createTempDir('mythos-h1-roundtrip-');
        dirsToClean.push(tmpDir);
        const sourceDocxPath = path_1.default.join(tmpDir, 'source-novel.docx');
        const doc = new docx_1.Document({
            sections: [
                {
                    children: [
                        new docx_1.Paragraph({
                            heading: docx_1.HeadingLevel.TITLE,
                            children: [new docx_1.TextRun('The Ashwood Chronicle')],
                        }),
                        new docx_1.Paragraph({
                            heading: docx_1.HeadingLevel.HEADING_1,
                            children: [new docx_1.TextRun('Chapter 1: Brass & Bone')],
                        }),
                        new docx_1.Paragraph({
                            children: [
                                new docx_1.TextRun('Elena held the '),
                                new docx_1.TextRun({ text: 'obsidian seal', bold: true }),
                                new docx_1.TextRun(' and whispered '),
                                new docx_1.TextRun({ text: 'never again', italics: true }),
                                new docx_1.TextRun('.'),
                            ],
                        }),
                        new docx_1.Paragraph({
                            children: [new docx_1.TextRun('***')],
                        }),
                        new docx_1.Paragraph({
                            children: [new docx_1.TextRun('By midnight the tower bell stopped.')],
                        }),
                        new docx_1.Paragraph({
                            children: [new docx_1.PageBreak()],
                        }),
                        new docx_1.Paragraph({
                            children: [new docx_1.TextRun('A silent boat crossed the cove after the break.')],
                        }),
                        new docx_1.Paragraph({
                            heading: docx_1.HeadingLevel.HEADING_2,
                            children: [new docx_1.TextRun('Chapter 2: Salt Air')],
                        }),
                        new docx_1.Paragraph({
                            children: [new docx_1.TextRun('Rowan waited by the stone pier.')],
                        }),
                    ],
                },
            ],
        });
        const sourceBuf = Buffer.from(await docx_1.Packer.toBuffer(doc));
        fs_1.default.writeFileSync(sourceDocxPath, sourceBuf);
        const sourceHashBefore = crypto_1.default
            .createHash('sha256')
            .update(fs_1.default.readFileSync(sourceDocxPath))
            .digest('hex');
        const preview = await (0, index_1.parseManuscriptFileToPreview)({
            filePath: sourceDocxPath,
            jobId: 'job-docx',
        });
        // Source file must never be modified
        const sourceHashAfter = crypto_1.default
            .createHash('sha256')
            .update(fs_1.default.readFileSync(sourceDocxPath))
            .digest('hex');
        (0, vitest_1.expect)(sourceHashAfter).toBe(sourceHashBefore);
        (0, vitest_1.expect)(preview.suggestedTitle).toBe('The Ashwood Chronicle');
        (0, vitest_1.expect)(preview.chapters).toHaveLength(3);
        (0, vitest_1.expect)(preview.chapters[0].title).toBe('Chapter 1: Brass & Bone');
        (0, vitest_1.expect)(preview.chapters[0].scenes).toHaveLength(2);
        (0, vitest_1.expect)(preview.chapters[0].scenes[0].contentHtml).toContain('<strong>obsidian seal</strong>');
        (0, vitest_1.expect)(preview.chapters[0].scenes[0].contentHtml).toContain('<em>never again</em>');
        (0, vitest_1.expect)(preview.chapters[1].breakReason).toBe('page-break');
        (0, vitest_1.expect)(preview.chapters[2].title).toBe('Chapter 2: Salt Air');
        // Commit into SQLite repository
        const repo = new db_1.SqliteBookRepository(tmpDir);
        const committed = await repo.commitImportedBook({
            title: preview.suggestedTitle,
            author: 'Mira Vance',
            genre: 'Mystery',
            chapters: preview.chapters.map((ch) => ({
                title: ch.title,
                chapterNumber: ch.chapterNumber,
                scenes: ch.scenes.map((sc) => ({
                    title: sc.title,
                    contentHtml: sc.contentHtml,
                })),
            })),
        });
        (0, vitest_1.expect)(committed.totalChapters).toBe(3);
        // Export back to Markdown & verify round-trip chapter structure
        const mdExport = repo.exportBook(committed.id, 'markdown');
        (0, vitest_1.expect)(mdExport.ok).toBe(true);
        (0, vitest_1.expect)(mdExport.content).toContain('# The Ashwood Chronicle');
        (0, vitest_1.expect)(mdExport.content).toContain('## Chapter 1: Brass & Bone');
        (0, vitest_1.expect)(mdExport.content).toContain('* * *');
        (0, vitest_1.expect)(mdExport.content).toContain('**obsidian seal**');
        (0, vitest_1.expect)(mdExport.content).toContain('*never again*');
        (0, vitest_1.expect)(mdExport.content).toContain('## Chapter 2: Salt Air');
        const mdReimport = await (0, index_1.parseManuscriptTextToPreview)({
            kind: 'md',
            text: mdExport.content,
            sourceName: mdExport.filename,
        });
        (0, vitest_1.expect)(mdReimport.suggestedTitle).toBe('The Ashwood Chronicle');
        (0, vitest_1.expect)(mdReimport.chapters).toHaveLength(3);
        (0, vitest_1.expect)(mdReimport.chapters[0].scenes).toHaveLength(2);
        // Export back to DOCX & re-import to verify full .docx round-trip
        const docxExport = await repo.exportBookDocx(committed.id);
        (0, vitest_1.expect)(docxExport.ok).toBe(true);
        (0, vitest_1.expect)(docxExport.filename).toBe('the-ashwood-chronicle.docx');
        (0, vitest_1.expect)(docxExport.contentBase64).toBeTruthy();
        const roundTripDocxPath = path_1.default.join(tmpDir, docxExport.filename);
        fs_1.default.writeFileSync(roundTripDocxPath, Buffer.from(docxExport.contentBase64, 'base64'));
        const docxReimport = await (0, index_1.parseManuscriptFileToPreview)({
            filePath: roundTripDocxPath,
        });
        (0, vitest_1.expect)(docxReimport.suggestedTitle).toBe('The Ashwood Chronicle');
        (0, vitest_1.expect)(docxReimport.chapters.length).toBeGreaterThanOrEqual(3);
        (0, vitest_1.expect)(docxReimport.chapters[0].scenes[0].contentHtml).toContain('<strong>obsidian seal</strong>');
        (0, vitest_1.expect)(docxReimport.chapters[0].scenes[0].contentHtml).toContain('<em>never again</em>');
    });
    (0, vitest_1.it)('imports a 105k-word manuscript in chunks with progress events without blocking the event loop', async () => {
        const tmpDir = createTempDir('mythos-h1-100k-');
        dirsToClean.push(tmpDir);
        const fiftyWordSentence = 'Beneath the lantern glow Mara inspected the ancient ledger while harbor bells echoed softly across cold stone arches and Rowan carefully counted forty silver coins beside the cracked map on cedar planks without speaking a single hurried word into the misty autumn night along the northern sea wall.';
        const parts = ['# Epic Volume'];
        // 25 chapters * 84 paragraphs * 50 words = 105,000 words
        for (let c = 1; c <= 25; c++) {
            parts.push(`\n## Chapter ${c}: Sector ${c}\n`);
            for (let p = 0; p < 84; p++) {
                parts.push(p === 42
                    ? `${fiftyWordSentence} unique_keyword_ch_${c}`
                    : fiftyWordSentence);
            }
        }
        const bigText = parts.join('\n\n');
        const parseEvents = [];
        let timerTicksDuringParse = 0;
        const interval = setInterval(() => {
            timerTicksDuringParse += 1;
        }, 5);
        let preview;
        try {
            preview = await (0, index_1.parseManuscriptTextToPreview)({
                kind: 'md',
                text: bigText,
                sourceName: 'epic-100k.md',
                jobId: 'job-100k',
                onProgress: (ev) => parseEvents.push(ev),
            });
        }
        finally {
            clearInterval(interval);
        }
        (0, vitest_1.expect)(preview.chapters).toHaveLength(25);
        (0, vitest_1.expect)(preview.totalWords).toBeGreaterThan(100_000);
        (0, vitest_1.expect)(parseEvents.some((e) => e.stage === 'parsing')).toBe(true);
        (0, vitest_1.expect)(parseEvents.some((e) => e.stage === 'splitting')).toBe(true);
        (0, vitest_1.expect)(parseEvents[parseEvents.length - 1]?.stage).toBe('done');
        (0, vitest_1.expect)(timerTicksDuringParse).toBeGreaterThan(0);
        const repo = new db_1.SqliteBookRepository(tmpDir);
        const saveEvents = [];
        const saved = await repo.commitImportedBook({
            title: preview.suggestedTitle,
            author: 'Test Novelist',
            chapters: preview.chapters.map((ch) => ({
                title: ch.title,
                chapterNumber: ch.chapterNumber,
                scenes: ch.scenes.map((sc) => ({
                    title: sc.title,
                    contentHtml: sc.contentHtml,
                })),
            })),
        }, 'job-save-100k', (ev) => saveEvents.push(ev));
        (0, vitest_1.expect)(saved.totalChapters).toBe(25);
        (0, vitest_1.expect)(saveEvents.some((e) => e.stage === 'saving')).toBe(true);
        (0, vitest_1.expect)(saveEvents[saveEvents.length - 1]?.percent).toBe(100);
        // FTS5 indexing is immediately searchable after commit
        const hits = repo.searchParagraphsFts(saved.id, 'unique_keyword_ch_19');
        (0, vitest_1.expect)(hits).toHaveLength(1);
        (0, vitest_1.expect)(hits[0].chapterNumber).toBe(19);
    });
});
