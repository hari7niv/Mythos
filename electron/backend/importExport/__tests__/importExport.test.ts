import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Document, HeadingLevel, Packer, PageBreak, Paragraph, TextRun } from 'docx';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImportProgressEvent } from '../../../../src/types/studio';
import {
  mergeChapterWithPrevious,
  promoteSceneBreaksToChapters,
  renameChapterDraft,
  splitChapterAtParagraph,
  splitChapterAtScene,
} from '../../../../src/utils/importPreviewOps';
import { SqliteBookRepository } from '../../db';
import {
  parseManuscriptFileToPreview,
  parseManuscriptTextToPreview,
} from '../index';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Phase H1: Manuscript Import, Preview Splitting & Round-Trip Export', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects chapter boundaries from Markdown headings, Chapter N, page breaks, and *** scene breaks while preserving formatting', async () => {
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

    const preview = await parseManuscriptTextToPreview({
      kind: 'md',
      text: md,
      sourceName: 'glass-tide.md',
    });

    expect(preview.suggestedTitle).toBe('The Glass Tide');
    expect(preview.chapters).toHaveLength(3);

    expect(preview.chapters[0].title).toBe('Chapter 1: Arrival at Dusk');
    expect(preview.chapters[0].breakReason).toBe('h2');
    expect(preview.chapters[0].scenes).toHaveLength(2);
    expect(preview.chapters[0].scenes[0].contentHtml).toContain('<strong>brass lantern</strong>');
    expect(preview.chapters[0].scenes[0].contentHtml).toContain('<em>steady</em>');
    expect(preview.chapters[0].scenes[1].contentHtml).toContain('<h3>Later at the Pier</h3>');
    expect(preview.chapters[0].scenes[1].contentHtml).toContain('<blockquote>');

    expect(preview.chapters[1].title).toBe('Chapter II: The Vault');
    expect(preview.chapters[1].breakReason).toBe('heading-keyword');
    expect(preview.chapters[1].scenes[0].contentHtml).toContain('<em>Rowan</em>');

    expect(preview.chapters[2].breakReason).toBe('page-break');
    expect(preview.chapters[2].scenes[0].contentHtml).toContain('water stirred');
  });

  it('supports preview rename, merge, scene-split, promote ***, and paragraph-split operations', async () => {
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

    const preview = await parseManuscriptTextToPreview({
      kind: 'txt',
      text: plain,
      sourceName: 'draft.txt',
    });

    expect(preview.chapters).toHaveLength(2);
    expect(preview.chapters[0].scenes).toHaveLength(2);

    // Rename
    const renamed = renameChapterDraft(preview.chapters, preview.chapters[1].id, 'Aftermath');
    expect(renamed[1].title).toBe('Aftermath');

    // Merge Chapter 2 into Chapter 1
    const merged = mergeChapterWithPrevious(renamed, renamed[1].id);
    expect(merged).toHaveLength(1);
    expect(merged[0].scenes).toHaveLength(3);

    // Split back at scene index 2
    const splitAtScene = splitChapterAtScene(merged, merged[0].id, 2);
    expect(splitAtScene).toHaveLength(2);
    expect(splitAtScene[1].chapterNumber).toBe(2);

    // Split Chapter 1 first scene at paragraph 1
    const splitAtPara = splitChapterAtParagraph(
      splitAtScene,
      splitAtScene[0].id,
      splitAtScene[0].scenes[0].id,
      1
    );
    expect(splitAtPara).toHaveLength(3);
    expect(splitAtPara[0].scenes[0].paragraphCount).toBe(1);

    // Promote remaining *** breaks to chapters
    const promoted = promoteSceneBreaksToChapters(preview.chapters);
    expect(promoted).toHaveLength(3);
  });

  it('imports .docx via mammoth preserving italics/bold/headings/page breaks without altering source file, and round-trips through .docx and .md export', async () => {
    const tmpDir = createTempDir('mythos-h1-roundtrip-');
    dirsToClean.push(tmpDir);

    const sourceDocxPath = path.join(tmpDir, 'source-novel.docx');
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              heading: HeadingLevel.TITLE,
              children: [new TextRun('The Ashwood Chronicle')],
            }),
            new Paragraph({
              heading: HeadingLevel.HEADING_1,
              children: [new TextRun('Chapter 1: Brass & Bone')],
            }),
            new Paragraph({
              children: [
                new TextRun('Elena held the '),
                new TextRun({ text: 'obsidian seal', bold: true }),
                new TextRun(' and whispered '),
                new TextRun({ text: 'never again', italics: true }),
                new TextRun('.'),
              ],
            }),
            new Paragraph({
              children: [new TextRun('***')],
            }),
            new Paragraph({
              children: [new TextRun('By midnight the tower bell stopped.')],
            }),
            new Paragraph({
              children: [new PageBreak()],
            }),
            new Paragraph({
              children: [new TextRun('A silent boat crossed the cove after the break.')],
            }),
            new Paragraph({
              heading: HeadingLevel.HEADING_2,
              children: [new TextRun('Chapter 2: Salt Air')],
            }),
            new Paragraph({
              children: [new TextRun('Rowan waited by the stone pier.')],
            }),
          ],
        },
      ],
    });

    const sourceBuf = Buffer.from(await Packer.toBuffer(doc));
    fs.writeFileSync(sourceDocxPath, sourceBuf);
    const sourceHashBefore = crypto
      .createHash('sha256')
      .update(fs.readFileSync(sourceDocxPath))
      .digest('hex');

    const preview = await parseManuscriptFileToPreview({
      filePath: sourceDocxPath,
      jobId: 'job-docx',
    });

    // Source file must never be modified
    const sourceHashAfter = crypto
      .createHash('sha256')
      .update(fs.readFileSync(sourceDocxPath))
      .digest('hex');
    expect(sourceHashAfter).toBe(sourceHashBefore);

    expect(preview.suggestedTitle).toBe('The Ashwood Chronicle');
    expect(preview.chapters).toHaveLength(3);
    expect(preview.chapters[0].title).toBe('Chapter 1: Brass & Bone');
    expect(preview.chapters[0].scenes).toHaveLength(2);
    expect(preview.chapters[0].scenes[0].contentHtml).toContain(
      '<strong>obsidian seal</strong>'
    );
    expect(preview.chapters[0].scenes[0].contentHtml).toContain(
      '<em>never again</em>'
    );
    expect(preview.chapters[1].breakReason).toBe('page-break');
    expect(preview.chapters[2].title).toBe('Chapter 2: Salt Air');

    // Commit into SQLite repository
    const repo = new SqliteBookRepository(tmpDir);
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

    expect(committed.totalChapters).toBe(3);

    // Export back to Markdown & verify round-trip chapter structure
    const mdExport = repo.exportBook(committed.id, 'markdown');
    expect(mdExport.ok).toBe(true);
    expect(mdExport.content).toContain('# The Ashwood Chronicle');
    expect(mdExport.content).toContain('## Chapter 1: Brass & Bone');
    expect(mdExport.content).toContain('* * *');
    expect(mdExport.content).toContain('**obsidian seal**');
    expect(mdExport.content).toContain('*never again*');
    expect(mdExport.content).toContain('## Chapter 2: Salt Air');

    const mdReimport = await parseManuscriptTextToPreview({
      kind: 'md',
      text: mdExport.content,
      sourceName: mdExport.filename,
    });
    expect(mdReimport.suggestedTitle).toBe('The Ashwood Chronicle');
    expect(mdReimport.chapters).toHaveLength(3);
    expect(mdReimport.chapters[0].scenes).toHaveLength(2);

    // Export back to DOCX & re-import to verify full .docx round-trip
    const docxExport = await repo.exportBookDocx(committed.id);
    expect(docxExport.ok).toBe(true);
    expect(docxExport.filename).toBe('the-ashwood-chronicle.docx');
    expect(docxExport.contentBase64).toBeTruthy();

    const roundTripDocxPath = path.join(tmpDir, docxExport.filename);
    fs.writeFileSync(
      roundTripDocxPath,
      Buffer.from(docxExport.contentBase64!, 'base64')
    );

    const docxReimport = await parseManuscriptFileToPreview({
      filePath: roundTripDocxPath,
    });
    expect(docxReimport.suggestedTitle).toBe('The Ashwood Chronicle');
    expect(docxReimport.chapters.length).toBeGreaterThanOrEqual(3);
    expect(docxReimport.chapters[0].scenes[0].contentHtml).toContain(
      '<strong>obsidian seal</strong>'
    );
    expect(docxReimport.chapters[0].scenes[0].contentHtml).toContain(
      '<em>never again</em>'
    );
  });

  it('imports a 105k-word manuscript in chunks with progress events without blocking the event loop', async () => {
    const tmpDir = createTempDir('mythos-h1-100k-');
    dirsToClean.push(tmpDir);

    const fiftyWordSentence =
      'Beneath the lantern glow Mara inspected the ancient ledger while harbor bells echoed softly across cold stone arches and Rowan carefully counted forty silver coins beside the cracked map on cedar planks without speaking a single hurried word into the misty autumn night along the northern sea wall.';
    const parts: string[] = ['# Epic Volume'];
    // 25 chapters * 84 paragraphs * 50 words = 105,000 words
    for (let c = 1; c <= 25; c++) {
      parts.push(`\n## Chapter ${c}: Sector ${c}\n`);
      for (let p = 0; p < 84; p++) {
        parts.push(
          p === 42
            ? `${fiftyWordSentence} unique_keyword_ch_${c}`
            : fiftyWordSentence
        );
      }
    }
    const bigText = parts.join('\n\n');

    const parseEvents: ImportProgressEvent[] = [];
    let timerTicksDuringParse = 0;
    const interval = setInterval(() => {
      timerTicksDuringParse += 1;
    }, 5);

    let preview;
    try {
      preview = await parseManuscriptTextToPreview({
        kind: 'md',
        text: bigText,
        sourceName: 'epic-100k.md',
        jobId: 'job-100k',
        onProgress: (ev) => parseEvents.push(ev),
      });
    } finally {
      clearInterval(interval);
    }

    expect(preview.chapters).toHaveLength(25);
    expect(preview.totalWords).toBeGreaterThan(100_000);
    expect(parseEvents.some((e) => e.stage === 'parsing')).toBe(true);
    expect(parseEvents.some((e) => e.stage === 'splitting')).toBe(true);
    expect(parseEvents[parseEvents.length - 1]?.stage).toBe('done');
    expect(timerTicksDuringParse).toBeGreaterThan(0);

    const repo = new SqliteBookRepository(tmpDir);
    const saveEvents: ImportProgressEvent[] = [];
    const saved = await repo.commitImportedBook(
      {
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
      },
      'job-save-100k',
      (ev) => saveEvents.push(ev)
    );

    expect(saved.totalChapters).toBe(25);
    expect(saveEvents.some((e) => e.stage === 'saving')).toBe(true);
    expect(saveEvents[saveEvents.length - 1]?.percent).toBe(100);

    // FTS5 indexing is immediately searchable after commit
    const hits = repo.searchParagraphsFts(saved.id, 'unique_keyword_ch_19');
    expect(hits).toHaveLength(1);
    expect(hits[0].chapterNumber).toBe(19);
  });
});
