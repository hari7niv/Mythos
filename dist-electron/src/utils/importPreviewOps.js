"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.countPlainWords = countPlainWords;
exports.stripHtmlToText = stripHtmlToText;
exports.extractHtmlBlocks = extractHtmlBlocks;
exports.renumberChapters = renumberChapters;
exports.renameChapterDraft = renameChapterDraft;
exports.mergeChapterWithPrevious = mergeChapterWithPrevious;
exports.splitChapterAtScene = splitChapterAtScene;
exports.splitChapterAtParagraph = splitChapterAtParagraph;
exports.promoteSceneBreaksToChapters = promoteSceneBreaksToChapters;
function countPlainWords(text) {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (!cleaned)
        return 0;
    return cleaned.split(' ').length;
}
function stripHtmlToText(html) {
    return html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|h1|h2|h3|blockquote|li|div)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{2,}/g, '\n')
        .trim();
}
function extractHtmlBlocks(contentHtml) {
    const matches = contentHtml.match(/<(?:p|h1|h2|h3|blockquote|ul|ol|hr)\b[^>]*>[\s\S]*?<\/(?:p|h1|h2|h3|blockquote|ul|ol)>|<hr\b[^>]*\/?>/gi);
    if (matches && matches.length > 0) {
        return matches.filter((b) => stripHtmlToText(b).length > 0 || /<hr/i.test(b));
    }
    const trimmed = contentHtml.trim();
    return trimmed ? [trimmed] : [];
}
function buildExcerpt(scenes) {
    for (const s of scenes) {
        const plain = stripHtmlToText(s.contentHtml).replace(/\n+/g, ' ').trim();
        if (plain) {
            return plain.length > 180 ? `${plain.slice(0, 177)}…` : plain;
        }
    }
    return '';
}
function renumberChapters(chapters) {
    return chapters.map((ch, idx) => {
        const scenes = ch.scenes.map((sc, sIdx) => {
            const blocks = extractHtmlBlocks(sc.contentHtml);
            const wordCount = countPlainWords(stripHtmlToText(sc.contentHtml));
            return {
                ...sc,
                title: sc.title.trim() || `Scene ${sIdx + 1}`,
                wordCount,
                paragraphCount: blocks.length || 1,
            };
        });
        const wordCount = scenes.reduce((sum, s) => sum + s.wordCount, 0);
        return {
            ...ch,
            chapterNumber: idx + 1,
            title: ch.title.trim() || `Chapter ${idx + 1}`,
            scenes,
            wordCount,
            previewExcerpt: buildExcerpt(scenes),
        };
    });
}
function renameChapterDraft(chapters, chapterId, title) {
    return chapters.map((ch) => ch.id === chapterId ? { ...ch, title } : ch);
}
function mergeChapterWithPrevious(chapters, chapterId) {
    const idx = chapters.findIndex((c) => c.id === chapterId);
    if (idx <= 0)
        return chapters;
    const prev = chapters[idx - 1];
    const curr = chapters[idx];
    const mergedScenes = [...prev.scenes, ...curr.scenes];
    const merged = {
        ...prev,
        scenes: mergedScenes,
    };
    const next = [...chapters.slice(0, idx - 1), merged, ...chapters.slice(idx + 1)];
    return renumberChapters(next);
}
function splitChapterAtScene(chapters, chapterId, sceneIndex) {
    const idx = chapters.findIndex((c) => c.id === chapterId);
    if (idx < 0)
        return chapters;
    const target = chapters[idx];
    if (sceneIndex <= 0 || sceneIndex >= target.scenes.length)
        return chapters;
    const headScenes = target.scenes.slice(0, sceneIndex);
    const tailScenes = target.scenes.slice(sceneIndex);
    const firstChapter = {
        ...target,
        scenes: headScenes,
    };
    const newChapter = {
        id: `${target.id}-split-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        title: tailScenes[0]?.title || `Chapter ${idx + 2}`,
        chapterNumber: idx + 2,
        breakReason: 'manual',
        scenes: tailScenes,
        wordCount: 0,
        previewExcerpt: '',
    };
    const next = [
        ...chapters.slice(0, idx),
        firstChapter,
        newChapter,
        ...chapters.slice(idx + 1),
    ];
    return renumberChapters(next);
}
function splitChapterAtParagraph(chapters, chapterId, sceneId, paragraphOffset) {
    const chIdx = chapters.findIndex((c) => c.id === chapterId);
    if (chIdx < 0)
        return chapters;
    const target = chapters[chIdx];
    const scIdx = target.scenes.findIndex((s) => s.id === sceneId);
    if (scIdx < 0)
        return chapters;
    const scene = target.scenes[scIdx];
    const blocks = extractHtmlBlocks(scene.contentHtml);
    if (paragraphOffset <= 0 || paragraphOffset >= blocks.length)
        return chapters;
    const beforeBlocks = blocks.slice(0, paragraphOffset);
    const afterBlocks = blocks.slice(paragraphOffset);
    const beforeScene = {
        ...scene,
        contentHtml: beforeBlocks.join('') || '<p></p>',
        wordCount: 0,
        paragraphCount: beforeBlocks.length,
    };
    const afterScene = {
        id: `${scene.id}-p-${Date.now().toString(36)}`,
        title: 'Scene 1',
        contentHtml: afterBlocks.join('') || '<p></p>',
        wordCount: 0,
        paragraphCount: afterBlocks.length,
    };
    const leftScenes = [...target.scenes.slice(0, scIdx), beforeScene];
    const rightScenes = [afterScene, ...target.scenes.slice(scIdx + 1)];
    const firstChapter = {
        ...target,
        scenes: leftScenes,
    };
    const secondChapter = {
        id: `${target.id}-psplit-${Date.now().toString(36)}`,
        title: `Chapter ${chIdx + 2}`,
        chapterNumber: chIdx + 2,
        breakReason: 'manual',
        scenes: rightScenes,
        wordCount: 0,
        previewExcerpt: '',
    };
    const next = [
        ...chapters.slice(0, chIdx),
        firstChapter,
        secondChapter,
        ...chapters.slice(chIdx + 1),
    ];
    return renumberChapters(next);
}
function promoteSceneBreaksToChapters(chapters) {
    const expanded = [];
    for (const ch of chapters) {
        if (ch.scenes.length <= 1) {
            expanded.push(ch);
            continue;
        }
        ch.scenes.forEach((sc, sIdx) => {
            expanded.push({
                id: sIdx === 0 ? ch.id : `${ch.id}-sc-${sIdx + 1}`,
                title: sIdx === 0
                    ? ch.title
                    : sc.title && !/^scene \d+$/i.test(sc.title)
                        ? sc.title
                        : `Chapter ${expanded.length + 1}`,
                chapterNumber: expanded.length + 1,
                breakReason: sIdx === 0 ? ch.breakReason : 'scene-break',
                scenes: [sc],
                wordCount: sc.wordCount,
                previewExcerpt: '',
            });
        });
    }
    return renumberChapters(expanded);
}
