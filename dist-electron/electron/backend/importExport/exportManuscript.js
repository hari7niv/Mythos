"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.groupBookScenesByChapter = groupBookScenesByChapter;
exports.serializeBookToDocxBuffer = serializeBookToDocxBuffer;
const docx_1 = require("docx");
function decodeEntities(text) {
    return text
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'");
}
function htmlToDocxRuns(htmlSegment, inherited = {}) {
    const runs = [];
    const tokenRe = /<(\/?)(strong|b|em|i|u|s|br)\b[^>]*>|([^<]+)|<[^>]+>/gi;
    const stack = [{ ...inherited }];
    const currentStyle = () => {
        const merged = {};
        for (const f of stack) {
            if (f.bold)
                merged.bold = true;
            if (f.italics)
                merged.italics = true;
            if (f.underline)
                merged.underline = true;
            if (f.strike)
                merged.strike = true;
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
                runs.push(new docx_1.TextRun({
                    text: decoded,
                    bold: s.bold,
                    italics: s.italics,
                    underline: s.underline ? {} : undefined,
                    strike: s.strike,
                }));
            }
            continue;
        }
        if (!tag)
            continue;
        if (tag === 'br') {
            runs.push(new docx_1.TextRun({ break: 1 }));
            continue;
        }
        if (!isClose) {
            const next = {};
            if (tag === 'strong' || tag === 'b')
                next.bold = true;
            else if (tag === 'em' || tag === 'i')
                next.italics = true;
            else if (tag === 'u')
                next.underline = true;
            else if (tag === 's')
                next.strike = true;
            stack.push(next);
        }
        else if (stack.length > 1) {
            stack.pop();
        }
    }
    return runs;
}
function sceneHtmlToDocxParagraphs(html) {
    const blockRe = /<(h1|h2|h3|p|blockquote|ul|ol)\b[^>]*>([\s\S]*?)<\/\1>|<hr\b[^>]*\/?>/gi;
    const paragraphs = [];
    const matches = Array.from(html.matchAll(blockRe));
    if (matches.length === 0) {
        const plain = decodeEntities(html.replace(/<[^>]+>/g, '')).trim();
        if (plain) {
            paragraphs.push(new docx_1.Paragraph({ children: [new docx_1.TextRun(plain)] }));
        }
        return paragraphs;
    }
    for (const m of matches) {
        if (!m[1]) {
            paragraphs.push(new docx_1.Paragraph({
                alignment: docx_1.AlignmentType.CENTER,
                spacing: { before: 180, after: 180 },
                children: [new docx_1.TextRun('* * *')],
            }));
            continue;
        }
        const tag = m[1].toLowerCase();
        const inner = m[2] || '';
        if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
            const runs = htmlToDocxRuns(inner);
            if (runs.length > 0) {
                paragraphs.push(new docx_1.Paragraph({
                    heading: tag === 'h1'
                        ? docx_1.HeadingLevel.HEADING_2
                        : docx_1.HeadingLevel.HEADING_3,
                    spacing: { before: 200, after: 120 },
                    children: runs,
                }));
            }
        }
        else if (tag === 'blockquote') {
            const innerClean = inner.replace(/<\/?p[^>]*>/gi, ' ').trim();
            const runs = htmlToDocxRuns(innerClean, { italics: true });
            if (runs.length > 0) {
                paragraphs.push(new docx_1.Paragraph({
                    indent: { left: 720 },
                    spacing: { before: 120, after: 120 },
                    children: runs,
                }));
            }
        }
        else if (tag === 'ul' || tag === 'ol') {
            for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
                const runs = htmlToDocxRuns(li[1] || '');
                if (runs.length > 0) {
                    paragraphs.push(new docx_1.Paragraph({
                        bullet: { level: 0 },
                        children: runs,
                    }));
                }
            }
        }
        else {
            const runs = htmlToDocxRuns(inner);
            if (runs.length > 0) {
                paragraphs.push(new docx_1.Paragraph({
                    spacing: { after: 160 },
                    children: runs,
                }));
            }
        }
    }
    return paragraphs;
}
function groupBookScenesByChapter(book) {
    const groups = [];
    const usedSceneIds = new Set();
    const walkBinder = (nodes, partTitle) => {
        for (const node of nodes) {
            if (node.type === 'chapter') {
                const chapterScenes = [];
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
            }
            else if (node.type === 'scene' && node.sceneId && book.scenes[node.sceneId]) {
                const sc = book.scenes[node.sceneId];
                usedSceneIds.add(sc.id);
                groups.push({
                    chapterNumber: sc.chapterNumber,
                    title: partTitle && sc.chapterNumber <= 0 ? `${partTitle}: ${sc.title}` : sc.title,
                    scenes: [sc],
                });
            }
            else if (node.children) {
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
async function serializeBookToDocxBuffer(book) {
    const children = [
        new docx_1.Paragraph({
            heading: docx_1.HeadingLevel.TITLE,
            spacing: { after: 120 },
            children: [new docx_1.TextRun(book.bookTitle || 'Untitled Book')],
        }),
    ];
    if (book.authorName) {
        children.push(new docx_1.Paragraph({
            spacing: { after: 320 },
            children: [new docx_1.TextRun({ text: `by ${book.authorName}`, italics: true })],
        }));
    }
    const chapterGroups = groupBookScenesByChapter(book);
    chapterGroups.forEach((group, groupIdx) => {
        const headingText = group.chapterNumber > 0 &&
            !/^chapter\s+/i.test(group.title) &&
            group.chapterNumber <= book.totalChapters
            ? `Chapter ${group.chapterNumber}: ${group.title}`
            : group.title;
        children.push(new docx_1.Paragraph({
            heading: docx_1.HeadingLevel.HEADING_1,
            pageBreakBefore: groupIdx > 0,
            spacing: { before: 280, after: 180 },
            children: [new docx_1.TextRun(headingText)],
        }));
        group.scenes.forEach((scene, sIdx) => {
            if (sIdx > 0) {
                children.push(new docx_1.Paragraph({
                    alignment: docx_1.AlignmentType.CENTER,
                    spacing: { before: 180, after: 180 },
                    children: [new docx_1.TextRun('* * *')],
                }));
            }
            if (scene.dateline) {
                children.push(new docx_1.Paragraph({
                    spacing: { after: 120 },
                    children: [new docx_1.TextRun({ text: scene.dateline, italics: true })],
                }));
            }
            if (scene.epigraph) {
                children.push(new docx_1.Paragraph({
                    indent: { left: 720 },
                    spacing: { after: 140 },
                    children: [new docx_1.TextRun({ text: scene.epigraph, italics: true })],
                }));
            }
            children.push(...sceneHtmlToDocxParagraphs(scene.contentHtml || '<p></p>'));
        });
    });
    const doc = new docx_1.Document({
        creator: book.authorName || 'Mythos',
        title: book.bookTitle || 'Manuscript',
        sections: [{ children }],
    });
    return Buffer.from(await docx_1.Packer.toBuffer(doc));
}
