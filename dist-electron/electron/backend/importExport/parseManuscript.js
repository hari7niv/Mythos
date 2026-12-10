"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isChapterHeadingText = isChapterHeadingText;
exports.isSceneBreakText = isSceneBreakText;
exports.parseDocxBufferToPreview = parseDocxBufferToPreview;
exports.parseManuscriptTextToPreview = parseManuscriptTextToPreview;
exports.parseManuscriptFileToPreview = parseManuscriptFileToPreview;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const mammoth_1 = __importDefault(require("mammoth"));
const importPreviewOps_1 = require("../../../src/utils/importPreviewOps");
const CHUNK_SIZE = 250;
const PAGE_BREAK_MARKER = '___MYTHOS_PAGE_BREAK___';
function yieldEventLoop() {
    return new Promise((resolve) => setImmediate(resolve));
}
function escapeHtml(text) {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
function decodeHtmlEntities(text) {
    return text
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'");
}
function sanitizeInlineHtml(raw) {
    const withoutScripts = raw
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    // Keep safe inline tags (strong, b, em, i, u, s, br); normalize b->strong, i->em, strip unknown tags
    return withoutScripts
        .replace(/<\/?a(?:\s[^>]*)?>/gi, '')
        .replace(/<(\/?)b\b[^>]*>/gi, '<$1strong>')
        .replace(/<(\/?)i\b[^>]*>/gi, '<$1em>')
        .replace(/<(?!\/?(?:strong|em|u|s|br)\b)[^>]+>/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}
function markdownInlineToHtml(rawText) {
    let s = escapeHtml(rawText);
    // Protect escaped asterisks/underscores temporarily
    s = s.replace(/\\\*/g, '&#42;').replace(/\\_/g, '&#95;');
    // Bold + italic ***...***
    s = s.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/___(.+?)___/g, '<strong><em>$1</em></strong>');
    // Bold **...** / __...__
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__(.+?)__/g, '<strong>$1</strong>');
    // Italic *...* / _..._
    s = s.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
    s = s.replace(/(^|[\s(>])_([^_\n]+?)_(?=$|[\s).,!?;:'"<])/g, '$1<em>$2</em>');
    // Strikethrough ~~...~~
    s = s.replace(/~~(.+?)~~/g, '<s>$1</s>');
    return s;
}
const CHAPTER_HEADING_RE = /^(?:chapter\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:\s*[:.\-–—]\s*.*)?|prologue(?:\s*[:.\-–—]\s*.*)?|epilogue(?:\s*[:.\-–—]\s*.*)?|interlude(?:\s+\d+|\s*[:.\-–—]\s*.*)?|part\s+(?:\d+|[ivxlcdm]+)(?:\s*[:.\-–—]\s*.*)?)$/i;
const SCENE_BREAK_RE = /^(?:\*\s*\*\s*\*+|---\s*|___\s*|###\s*|~~~\s*|•\s*•\s*•|#\s+#\s+#)$/;
const PAGE_BREAK_LINE_RE = /^(?:<!--\s*pagebreak\s*-->|\\pagebreak|\f)$/i;
function isChapterHeadingText(text) {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length > 120)
        return false;
    return CHAPTER_HEADING_RE.test(cleaned);
}
function isSceneBreakText(text) {
    const cleaned = text.trim();
    if (!cleaned)
        return false;
    return SCENE_BREAK_RE.test(cleaned);
}
function cleanChapterHeadingTitle(rawHeading, fallbackNumber) {
    const trimmed = rawHeading.replace(/\s+/g, ' ').trim();
    return trimmed || `Chapter ${fallbackNumber}`;
}
async function parseDocxHtmlToBlocks(html, emit, jobId = '') {
    const tagRegex = /<(h1|h2|h3|h4|p|blockquote|ul|ol)\b([^>]*)>([\s\S]*?)<\/\1>|<hr\b[^>]*\/?>/gi;
    const matches = Array.from(html.matchAll(tagRegex));
    const totalBlocks = matches.length;
    const blocks = [];
    for (let i = 0; i < totalBlocks; i++) {
        const m = matches[i];
        if (!m[1]) {
            blocks.push({ kind: 'scene-break', text: '***', html: '' });
        }
        else {
            const tag = m[1].toLowerCase();
            const attrs = (m[2] || '').toLowerCase();
            const inner = m[3] || '';
            if (attrs.includes('data-mythos-page-break') || inner.includes(PAGE_BREAK_MARKER)) {
                const strippedText = decodeHtmlEntities(inner.replace(PAGE_BREAK_MARKER, '').replace(/<[^>]+>/g, '')).trim();
                blocks.push({ kind: 'page-break', text: '', html: '' });
                if (strippedText) {
                    const cleanInner = sanitizeInlineHtml(inner.replace(PAGE_BREAK_MARKER, ''));
                    if (cleanInner) {
                        blocks.push({
                            kind: tag === 'h1' ? 'h1' : tag === 'h2' ? 'h2' : tag === 'h3' ? 'h3' : 'p',
                            text: strippedText,
                            html: `<${tag === 'h4' ? 'h3' : tag}>${cleanInner}</${tag === 'h4' ? 'h3' : tag}>`,
                        });
                    }
                }
                continue;
            }
            const plainText = decodeHtmlEntities(inner
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<[^>]+>/g, '')).trim();
            if (!plainText)
                continue;
            if (tag === 'p' && isSceneBreakText(plainText)) {
                blocks.push({ kind: 'scene-break', text: plainText, html: '' });
                continue;
            }
            if (tag === 'h1') {
                blocks.push({
                    kind: 'h1',
                    text: plainText,
                    html: `<h1>${sanitizeInlineHtml(inner)}</h1>`,
                });
            }
            else if (tag === 'h2') {
                blocks.push({
                    kind: 'h2',
                    text: plainText,
                    html: `<h2>${sanitizeInlineHtml(inner)}</h2>`,
                });
            }
            else if (tag === 'h3' || tag === 'h4') {
                blocks.push({
                    kind: 'h3',
                    text: plainText,
                    html: `<h3>${sanitizeInlineHtml(inner)}</h3>`,
                });
            }
            else if (tag === 'blockquote') {
                const cleanBq = sanitizeInlineHtml(inner);
                blocks.push({
                    kind: 'blockquote',
                    text: plainText,
                    html: `<blockquote><p>${cleanBq}</p></blockquote>`,
                });
            }
            else if (tag === 'ul' || tag === 'ol') {
                const items = Array.from(inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi))
                    .map((li) => sanitizeInlineHtml(li[1] || ''))
                    .filter(Boolean);
                if (items.length > 0) {
                    blocks.push({
                        kind: 'list',
                        text: plainText,
                        html: `<${tag}>${items.map((item) => `<li>${item}</li>`).join('')}</${tag}>`,
                    });
                }
            }
            else {
                const cleanInline = sanitizeInlineHtml(inner);
                if (cleanInline) {
                    blocks.push({
                        kind: 'p',
                        text: plainText,
                        html: `<p>${cleanInline}</p>`,
                    });
                }
            }
        }
        if ((i + 1) % CHUNK_SIZE === 0) {
            if (emit) {
                emit({
                    jobId,
                    stage: 'parsing',
                    percent: Math.min(60, 20 + Math.round(((i + 1) / Math.max(1, totalBlocks)) * 40)),
                    message: `Parsing paragraphs (${(i + 1).toLocaleString()} / ${totalBlocks.toLocaleString()})…`,
                    processedBlocks: i + 1,
                    totalBlocks,
                });
            }
            await yieldEventLoop();
        }
    }
    return blocks;
}
async function parseMarkdownOrPlainTextToBlocks(rawText, kind, emit, jobId = '') {
    // Normalize form-feed page breaks into standalone lines so they are cleanly split
    const normalized = rawText
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/\f/g, '\n\f\n');
    const lines = normalized.split('\n');
    const totalLines = lines.length;
    const blocks = [];
    let paraLines = [];
    const flushPara = () => {
        if (paraLines.length === 0)
            return;
        const joined = paraLines.map((l) => l.trim()).join(' ').trim();
        paraLines = [];
        if (!joined)
            return;
        if (isSceneBreakText(joined)) {
            blocks.push({ kind: 'scene-break', text: joined, html: '' });
            return;
        }
        const innerHtml = kind === 'md' || kind === 'paste'
            ? markdownInlineToHtml(joined)
            : escapeHtml(joined);
        const wrappedHtml = `<p>${innerHtml}</p>`;
        blocks.push({
            kind: 'p',
            text: kind === 'md' || kind === 'paste' ? (0, importPreviewOps_1.stripHtmlToText)(wrappedHtml) : joined,
            html: wrappedHtml,
        });
    };
    for (let i = 0; i < totalLines; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            // If page break is form feed line (trimmed was empty when \f stripped? Wait: '\f'.trim() is '' in JS!)
            if (line.includes('\f')) {
                flushPara();
                blocks.push({ kind: 'page-break', text: '', html: '' });
            }
            else {
                flushPara();
            }
        }
        else if (PAGE_BREAK_LINE_RE.test(trimmed)) {
            flushPara();
            blocks.push({ kind: 'page-break', text: '', html: '' });
        }
        else if (kind === 'md' &&
            paraLines.length === 1 &&
            /^={3,}$/.test(trimmed)) {
            const headingText = paraLines[0].trim();
            paraLines = [];
            blocks.push({
                kind: 'h1',
                text: headingText,
                html: `<h1>${markdownInlineToHtml(headingText)}</h1>`,
            });
        }
        else if (kind === 'md' &&
            paraLines.length === 1 &&
            /^-{3,}$/.test(trimmed)) {
            const headingText = paraLines[0].trim();
            paraLines = [];
            blocks.push({
                kind: 'h2',
                text: headingText,
                html: `<h2>${markdownInlineToHtml(headingText)}</h2>`,
            });
        }
        else if (isSceneBreakText(trimmed)) {
            flushPara();
            blocks.push({ kind: 'scene-break', text: trimmed, html: '' });
        }
        else if (kind === 'md' && /^#{1,3}\s+/.test(trimmed)) {
            flushPara();
            const match = trimmed.match(/^(#{1,3})\s+(.+)$/);
            if (match) {
                const level = match[1].length;
                const headingText = match[2].trim();
                const headingKind = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
                blocks.push({
                    kind: headingKind,
                    text: headingText,
                    html: `<${headingKind}>${markdownInlineToHtml(headingText)}</${headingKind}>`,
                });
            }
        }
        else if (kind !== 'txt' && /^>\s?/.test(trimmed)) {
            flushPara();
            const quoteText = trimmed.replace(/^>\s?/, '').trim();
            if (quoteText) {
                blocks.push({
                    kind: 'blockquote',
                    text: quoteText,
                    html: `<blockquote><p>${markdownInlineToHtml(quoteText)}</p></blockquote>`,
                });
            }
        }
        else if (paraLines.length === 0 &&
            isChapterHeadingText(trimmed) &&
            (i + 1 >= totalLines || !lines[i + 1].trim() || isChapterHeadingText(lines[i + 1].trim()) === false)) {
            flushPara();
            blocks.push({
                kind: 'p',
                text: trimmed,
                html: `<p>${kind === 'txt' ? escapeHtml(trimmed) : markdownInlineToHtml(trimmed)}</p>`,
            });
            // Immediately keep standalone chapter line cleanly as its own block
            flushPara();
        }
        else {
            paraLines.push(line);
        }
        if ((i + 1) % CHUNK_SIZE === 0) {
            if (emit) {
                emit({
                    jobId,
                    stage: 'parsing',
                    percent: Math.min(60, 15 + Math.round(((i + 1) / Math.max(1, totalLines)) * 45)),
                    message: `Reading lines (${(i + 1).toLocaleString()} / ${totalLines.toLocaleString()})…`,
                    processedBlocks: i + 1,
                    totalBlocks: totalLines,
                });
            }
            await yieldEventLoop();
        }
    }
    flushPara();
    return blocks;
}
async function splitBlocksIntoChapters(params) {
    const { blocks, fallbackTitle, sourceKind, sourceName, warnings, emit, jobId } = params;
    let suggestedTitle = fallbackTitle;
    let startIdx = 0;
    // If the first block is an H1 that looks like a book title (followed soon by another heading / Chapter N / author line),
    // extract it as the suggested book title rather than creating a 1-line Chapter 1.
    const firstBlock = blocks[0];
    if (firstBlock && (firstBlock.kind === 'h1' || firstBlock.kind === 'h2')) {
        const hasLaterChapter = blocks
            .slice(1, 10)
            .some((b) => b.kind === 'h1' ||
            b.kind === 'h2' ||
            (b.kind === 'p' && isChapterHeadingText(b.text)));
        if (hasLaterChapter && !isChapterHeadingText(firstBlock.text)) {
            suggestedTitle = firstBlock.text.trim() || fallbackTitle;
            startIdx = 1;
            // Also skip an immediate italic "by Author" line right after title if empty body precedes next heading
            if (blocks[1] &&
                blocks[1].kind === 'p' &&
                /^by\s+/i.test(blocks[1].text.trim()) &&
                blocks[2] &&
                (blocks[2].kind === 'h1' ||
                    blocks[2].kind === 'h2' ||
                    isChapterHeadingText(blocks[2].text))) {
                startIdx = 2;
            }
        }
    }
    const chapters = [];
    const getCurrentChapter = () => chapters[chapters.length - 1];
    const getCurrentScene = () => {
        const ch = getCurrentChapter();
        return ch ? ch.scenes[ch.scenes.length - 1] : undefined;
    };
    const ensureChapter = (title, reason, sourceHeading) => {
        const chIdx = chapters.length + 1;
        const ch = {
            id: `imp-ch-${chIdx}-${Math.random().toString(36).slice(2, 6)}`,
            title: cleanChapterHeadingTitle(title, chIdx),
            sourceHeading,
            breakReason: reason,
            scenes: [],
        };
        chapters.push(ch);
        const sc = {
            id: `${ch.id}-sc-1`,
            title: 'Scene 1',
            parts: [],
            paragraphCount: 0,
        };
        ch.scenes.push(sc);
    };
    const hasCurrentChapterContent = () => {
        const cur = getCurrentChapter();
        return Boolean(cur && cur.scenes.some((s) => s.parts.length > 0));
    };
    const sliceLen = blocks.length;
    for (let i = startIdx; i < sliceLen; i++) {
        const b = blocks[i];
        if (b.kind === 'page-break') {
            if (hasCurrentChapterContent()) {
                ensureChapter(`Chapter ${chapters.length + 1}`, 'page-break');
            }
        }
        else if (b.kind === 'scene-break') {
            const ch = getCurrentChapter();
            const sc = getCurrentScene();
            if (!ch) {
                ensureChapter('Chapter 1', 'single-chapter');
            }
            else if (sc && sc.parts.length > 0) {
                const nextSceneNum = ch.scenes.length + 1;
                ch.scenes.push({
                    id: `${ch.id}-sc-${nextSceneNum}`,
                    title: `Scene ${nextSceneNum}`,
                    parts: [],
                    paragraphCount: 0,
                });
            }
        }
        else if (b.kind === 'h1' ||
            b.kind === 'h2' ||
            (b.kind === 'p' && isChapterHeadingText(b.text))) {
            const reason = b.kind === 'h1'
                ? 'h1'
                : b.kind === 'h2'
                    ? 'h2'
                    : 'heading-keyword';
            // If current chapter was created purely from a preceding page-break and has zero prose yet,
            // attach this heading title to it instead of producing an empty chapter!
            const ch = getCurrentChapter();
            if (ch &&
                ch.breakReason === 'page-break' &&
                !hasCurrentChapterContent()) {
                ch.title = cleanChapterHeadingTitle(b.text, chapters.length);
                ch.sourceHeading = b.text;
                ch.breakReason = reason;
            }
            else {
                ensureChapter(b.text, reason, b.text);
            }
        }
        else {
            if (!getCurrentChapter() || !getCurrentScene()) {
                ensureChapter('Chapter 1', 'single-chapter');
            }
            const sc = getCurrentScene();
            sc.parts.push(b.html);
            sc.paragraphCount += 1;
        }
        if ((i + 1) % CHUNK_SIZE === 0) {
            if (emit) {
                emit({
                    jobId,
                    stage: 'splitting',
                    percent: Math.min(95, 60 + Math.round(((i + 1) / Math.max(1, sliceLen)) * 35)),
                    message: `Detecting chapters (${(i + 1).toLocaleString()} / ${sliceLen.toLocaleString()} blocks)…`,
                    processedBlocks: i + 1,
                    totalBlocks: sliceLen,
                });
            }
            await yieldEventLoop();
        }
    }
    // Drop trailing empty scenes/chapters unless book is completely empty
    const materialized = [];
    for (const ch of chapters) {
        const nonEmptyScenes = ch.scenes
            .filter((s) => s.parts.length > 0)
            .map((s, idx) => {
            const contentHtml = s.parts.join('');
            return {
                id: s.id,
                title: s.title || `Scene ${idx + 1}`,
                contentHtml,
                wordCount: (0, importPreviewOps_1.countPlainWords)((0, importPreviewOps_1.stripHtmlToText)(contentHtml)),
                paragraphCount: s.paragraphCount,
            };
        });
        if (nonEmptyScenes.length === 0)
            continue;
        materialized.push({
            id: ch.id,
            title: ch.title,
            chapterNumber: materialized.length + 1,
            sourceHeading: ch.sourceHeading,
            breakReason: ch.breakReason,
            scenes: nonEmptyScenes,
            wordCount: 0,
            previewExcerpt: '',
        });
    }
    if (materialized.length === 0) {
        materialized.push({
            id: 'imp-ch-1',
            title: 'Chapter 1',
            chapterNumber: 1,
            breakReason: 'single-chapter',
            scenes: [
                {
                    id: 'imp-ch-1-sc-1',
                    title: 'Scene 1',
                    contentHtml: '<p></p>',
                    wordCount: 0,
                    paragraphCount: 1,
                },
            ],
            wordCount: 0,
            previewExcerpt: '',
        });
    }
    const finalChapters = (0, importPreviewOps_1.renumberChapters)(materialized);
    const totalWords = finalChapters.reduce((sum, ch) => sum + ch.wordCount, 0);
    if (emit) {
        emit({
            jobId,
            stage: 'done',
            percent: 100,
            message: `Prepared ${finalChapters.length} chapters (${totalWords.toLocaleString()} words).`,
            processedBlocks: blocks.length,
            totalBlocks: blocks.length,
        });
    }
    return {
        sourceKind,
        sourceName,
        suggestedTitle,
        chapters: finalChapters,
        totalWords,
        warnings,
    };
}
function addPageBreakMarksTransform(element) {
    if (!element || typeof element !== 'object')
        return element;
    if (element.type === 'paragraph') {
        let hasPageBreak = Boolean(element.isPageBreakBefore);
        const nextChildren = [];
        for (const child of element.children || []) {
            if (child && child.type === 'break' && child.breakType === 'page') {
                hasPageBreak = true;
            }
            else if (child && child.type === 'run') {
                const innerChildren = (child.children || []).filter((gc) => {
                    if (gc && gc.type === 'break' && gc.breakType === 'page') {
                        hasPageBreak = true;
                        return false;
                    }
                    return true;
                });
                if (innerChildren.length > 0) {
                    nextChildren.push({ ...child, children: innerChildren });
                }
            }
            else {
                nextChildren.push(child);
            }
        }
        if (hasPageBreak) {
            nextChildren.unshift({
                type: 'run',
                children: [{ type: 'text', value: PAGE_BREAK_MARKER }],
            });
        }
        return { ...element, children: nextChildren };
    }
    if (Array.isArray(element.children)) {
        return {
            ...element,
            children: element.children.map(addPageBreakMarksTransform),
        };
    }
    return element;
}
async function parseDocxBufferToPreview(params) {
    const jobId = params.jobId || '';
    params.onProgress?.({
        jobId,
        stage: 'reading',
        percent: 10,
        message: 'Converting Word document…',
    });
    const result = await mammoth_1.default.convertToHtml({ buffer: params.buffer }, {
        transformDocument: addPageBreakMarksTransform,
        styleMap: [
            "p[style-name='Title'] => h1:fresh",
            "p[style-name='Heading 1'] => h1:fresh",
            "p[style-name='Heading 2'] => h2:fresh",
            "p[style-name='Heading 3'] => h3:fresh",
            "p[style-name='Chapter'] => h1:fresh",
            "p[style-name='Quote'] => blockquote:fresh",
        ],
    });
    const warnings = (result.messages || [])
        .filter((m) => m.type === 'warning')
        .slice(0, 5)
        .map((m) => m.message);
    const blocks = await parseDocxHtmlToBlocks(result.value || '', params.onProgress, jobId);
    const baseTitle = path_1.default.basename(params.sourceName, path_1.default.extname(params.sourceName)).trim() ||
        'Imported Manuscript';
    return splitBlocksIntoChapters({
        blocks,
        fallbackTitle: baseTitle,
        sourceKind: 'docx',
        sourceName: params.sourceName,
        warnings,
        emit: params.onProgress,
        jobId,
    });
}
async function parseManuscriptTextToPreview(params) {
    const jobId = params.jobId || '';
    params.onProgress?.({
        jobId,
        stage: 'reading',
        percent: 10,
        message: 'Preparing manuscript text…',
    });
    const blocks = await parseMarkdownOrPlainTextToBlocks(params.text || '', params.kind, params.onProgress, jobId);
    const sourceName = params.sourceName ||
        (params.kind === 'paste' ? 'Pasted manuscript' : `manuscript.${params.kind}`);
    const fallbackTitle = params.title?.trim() ||
        (params.kind === 'paste'
            ? 'Imported Manuscript'
            : path_1.default.basename(sourceName, path_1.default.extname(sourceName)).trim() ||
                'Imported Manuscript');
    return splitBlocksIntoChapters({
        blocks,
        fallbackTitle,
        sourceKind: params.kind,
        sourceName,
        warnings: [],
        emit: params.onProgress,
        jobId,
    });
}
async function parseManuscriptFileToPreview(params) {
    const ext = path_1.default.extname(params.filePath).toLowerCase();
    const baseName = path_1.default.basename(params.filePath);
    const jobId = params.jobId || '';
    params.onProgress?.({
        jobId,
        stage: 'reading',
        percent: 5,
        message: `Reading ${baseName}…`,
    });
    if (ext === '.docx') {
        const buffer = await fs_1.default.promises.readFile(params.filePath);
        return parseDocxBufferToPreview({
            buffer,
            sourceName: baseName,
            jobId,
            onProgress: params.onProgress,
        });
    }
    const text = await fs_1.default.promises.readFile(params.filePath, 'utf-8');
    const kind = ext === '.md' || ext === '.markdown' ? 'md' : 'txt';
    return parseManuscriptTextToPreview({
        kind,
        text,
        sourceName: baseName,
        jobId,
        onProgress: params.onProgress,
    });
}
