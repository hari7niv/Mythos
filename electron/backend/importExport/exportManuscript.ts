import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from 'docx';
import type { BinderNode, BookRecord, SceneItem } from '../../../src/types/studio';

interface InlineStyleFlags {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  strike?: boolean;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function htmlToDocxRuns(
  htmlSegment: string,
  inherited: InlineStyleFlags = {}
): TextRun[] {
  const runs: TextRun[] = [];
  const tokenRe = /<(\/?)(strong|b|em|i|u|s|br)\b[^>]*>|([^<]+)|<[^>]+>/gi;
  const stack: InlineStyleFlags[] = [{ ...inherited }];

  const currentStyle = (): InlineStyleFlags => {
    const merged: InlineStyleFlags = {};
    for (const f of stack) {
      if (f.bold) merged.bold = true;
      if (f.italics) merged.italics = true;
      if (f.underline) merged.underline = true;
      if (f.strike) merged.strike = true;
    }
    return merged;
  };

  for (const match of htmlSegment.matchAll(tokenRe)) {
    const isClose = match[1] === '/';
    const tag = match[2]?.toLowerCase();
    const textChunk = match[3];

    if (textChunk !== undefined) {
      const decoded = decodeEntities(textChunk);
      if (decoded.length > 0) {
        const s = currentStyle();
        runs.push(
          new TextRun({
            text: decoded,
            bold: s.bold,
            italics: s.italics,
            underline: s.underline ? {} : undefined,
            strike: s.strike,
          })
        );
      }
      continue;
    }

    if (!tag) continue;
    if (tag === 'br') {
      runs.push(new TextRun({ break: 1 }));
      continue;
    }

    if (!isClose) {
      const next: InlineStyleFlags = {};
      if (tag === 'strong' || tag === 'b') next.bold = true;
      else if (tag === 'em' || tag === 'i') next.italics = true;
      else if (tag === 'u') next.underline = true;
      else if (tag === 's') next.strike = true;
      stack.push(next);
    } else if (stack.length > 1) {
      stack.pop();
    }
  }

  return runs;
}

function sceneHtmlToDocxParagraphs(html: string): Paragraph[] {
  const blockRe =
    /<(h1|h2|h3|p|blockquote|ul|ol)\b[^>]*>([\s\S]*?)<\/\1>|<hr\b[^>]*\/?>/gi;
  const paragraphs: Paragraph[] = [];
  const matches = Array.from(html.matchAll(blockRe));

  if (matches.length === 0) {
    const plain = decodeEntities(html.replace(/<[^>]+>/g, '')).trim();
    if (plain) {
      paragraphs.push(new Paragraph({ children: [new TextRun(plain)] }));
    }
    return paragraphs;
  }

  for (const m of matches) {
    if (!m[1]) {
      paragraphs.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 180, after: 180 },
          children: [new TextRun('* * *')],
        })
      );
      continue;
    }

    const tag = m[1].toLowerCase();
    const inner = m[2] || '';

    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const runs = htmlToDocxRuns(inner);
      if (runs.length > 0) {
        paragraphs.push(
          new Paragraph({
            heading:
              tag === 'h1'
                ? HeadingLevel.HEADING_2
                : HeadingLevel.HEADING_3,
            spacing: { before: 200, after: 120 },
            children: runs,
          })
        );
      }
    } else if (tag === 'blockquote') {
      const innerClean = inner.replace(/<\/?p[^>]*>/gi, ' ').trim();
      const runs = htmlToDocxRuns(innerClean, { italics: true });
      if (runs.length > 0) {
        paragraphs.push(
          new Paragraph({
            indent: { left: 720 },
            spacing: { before: 120, after: 120 },
            children: runs,
          })
        );
      }
    } else if (tag === 'ul' || tag === 'ol') {
      for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const runs = htmlToDocxRuns(li[1] || '');
        if (runs.length > 0) {
          paragraphs.push(
            new Paragraph({
              bullet: { level: 0 },
              children: runs,
            })
          );
        }
      }
    } else {
      const runs = htmlToDocxRuns(inner);
      if (runs.length > 0) {
        paragraphs.push(
          new Paragraph({
            spacing: { after: 160 },
            children: runs,
          })
        );
      }
    }
  }

  return paragraphs;
}

export interface ChapterExportGroup {
  chapterNumber: number;
  title: string;
  scenes: SceneItem[];
}

export function groupBookScenesByChapter(book: BookRecord): ChapterExportGroup[] {
  const groups: ChapterExportGroup[] = [];
  const usedSceneIds = new Set<string>();

  const walkBinder = (nodes: BinderNode[], partTitle?: string) => {
    for (const node of nodes) {
      if (node.type === 'chapter') {
        const chapterScenes: SceneItem[] = [];
        for (const child of node.children || []) {
          if (child.sceneId && book.scenes[child.sceneId]) {
            chapterScenes.push(book.scenes[child.sceneId]);
            usedSceneIds.add(child.sceneId);
          }
        }
        if (chapterScenes.length > 0) {
          groups.push({
            chapterNumber: node.chapterNumber ?? chapterScenes[0].chapterNumber,
            title: node.title,
            scenes: chapterScenes,
          });
        }
      } else if (node.type === 'scene' && node.sceneId && book.scenes[node.sceneId]) {
        const sc = book.scenes[node.sceneId];
        usedSceneIds.add(sc.id);
        groups.push({
          chapterNumber: sc.chapterNumber,
          title: partTitle && sc.chapterNumber <= 0 ? `${partTitle}: ${sc.title}` : sc.title,
          scenes: [sc],
        });
      } else if (node.children) {
        walkBinder(node.children, node.title);
      }
    }
  };

  walkBinder(book.binder || []);

  // Append any stray scenes not in binder tree
  const leftover = Object.values(book.scenes || {})
    .filter((s) => !usedSceneIds.has(s.id))
    .sort((a, b) => a.sequenceIndex - b.sequenceIndex);
  for (const sc of leftover) {
    groups.push({
      chapterNumber: sc.chapterNumber,
      title: sc.title,
      scenes: [sc],
    });
  }

  return groups;
}

export async function serializeBookToDocxBuffer(book: BookRecord): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
      children: [new TextRun(book.bookTitle || 'Untitled Book')],
    }),
  ];

  if (book.authorName) {
    children.push(
      new Paragraph({
        spacing: { after: 320 },
        children: [new TextRun({ text: `by ${book.authorName}`, italics: true })],
      })
    );
  }

  const chapterGroups = groupBookScenesByChapter(book);
  chapterGroups.forEach((group, groupIdx) => {
    const headingText =
      group.chapterNumber > 0 &&
      !/^chapter\s+/i.test(group.title) &&
      group.chapterNumber <= book.totalChapters
        ? `Chapter ${group.chapterNumber}: ${group.title}`
        : group.title;

    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: groupIdx > 0,
        spacing: { before: 280, after: 180 },
        children: [new TextRun(headingText)],
      })
    );

    group.scenes.forEach((scene, sIdx) => {
      if (sIdx > 0) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 180, after: 180 },
            children: [new TextRun('* * *')],
          })
        );
      }
      if (scene.dateline) {
        children.push(
          new Paragraph({
            spacing: { after: 120 },
            children: [new TextRun({ text: scene.dateline, italics: true })],
          })
        );
      }
      if (scene.epigraph) {
        children.push(
          new Paragraph({
            indent: { left: 720 },
            spacing: { after: 140 },
            children: [new TextRun({ text: scene.epigraph, italics: true })],
          })
        );
      }
      children.push(...sceneHtmlToDocxParagraphs(scene.contentHtml || '<p></p>'));
    });
  });

  const doc = new Document({
    creator: book.authorName || 'Mythos',
    title: book.bookTitle || 'Manuscript',
    sections: [{ children }],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
