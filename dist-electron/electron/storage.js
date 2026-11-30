"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.JsonFileBookStorage = void 0;
exports.serializeBookToMarkdown = serializeBookToMarkdown;
exports.buildEmptyBookRecord = buildEmptyBookRecord;
exports.buildSampleBookRecord = buildSampleBookRecord;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const sampleManuscript_1 = require("../src/data/sampleManuscript");
const DEFAULT_GLOBAL_SETTINGS = {
    theme: 'paper',
    typography: {
        fontFamily: 'newsreader',
        fontSize: 18,
        lineHeight: 1.7,
        paragraphSpacing: 1.15,
        textAlign: 'left',
        firstLineIndent: false,
        editorWidth: 'medium',
    },
};
const COVER_VARIANTS = ['slate', 'stone', 'sage', 'ink', 'umber'];
function collectExpandedIds(nodes) {
    const ids = [];
    for (const node of nodes) {
        if (node.isExpanded)
            ids.push(node.id);
        if (node.children)
            ids.push(...collectExpandedIds(node.children));
    }
    return ids;
}
function computeBookMeta(book) {
    const scenes = Object.values(book.scenes || {});
    const wordCount = scenes.reduce((sum, s) => sum + (s.wordCount || 0), 0);
    return {
        id: book.id,
        title: book.bookTitle,
        author: book.authorName,
        genre: book.genre,
        coverVariant: book.coverVariant || 'slate',
        wordCount,
        chapterCount: book.totalChapters,
        updatedAt: book.updatedAt,
        createdAt: book.createdAt,
    };
}
function htmlToPlainMarkdown(html) {
    return html
        .replace(/<h1[^>]*>(.*?)<\/h1>/gi, '# $1\n\n')
        .replace(/<h2[^>]*>(.*?)<\/h2>/gi, '## $1\n\n')
        .replace(/<h3[^>]*>(.*?)<\/h3>/gi, '### $1\n\n')
        .replace(/<blockquote[^>]*>(.*?)<\/blockquote>/gis, (_, inner) => {
        const clean = inner.replace(/<\/?p[^>]*>/gi, '').trim();
        return `> ${clean}\n\n`;
    })
        .replace(/<hr\s*\/?>/gi, '\n* * *\n\n')
        .replace(/<strong[^>]*>(.*?)<\/strong>/gi, '**$1**')
        .replace(/<b[^>]*>(.*?)<\/b>/gi, '**$1**')
        .replace(/<em[^>]*>(.*?)<\/em>/gi, '*$1*')
        .replace(/<i[^>]*>(.*?)<\/i>/gi, '*$1*')
        .replace(/<u[^>]*>(.*?)<\/u>/gi, '$1')
        .replace(/<s[^>]*>(.*?)<\/s>/gi, '~~$1~~')
        .replace(/<p[^>]*>(.*?)<\/p>/gis, '$1\n\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
function serializeBookToMarkdown(book) {
    const lines = [
        `# ${book.bookTitle}`,
        book.authorName ? `*by ${book.authorName}*` : '',
        '',
    ];
    const orderedScenes = Object.values(book.scenes).sort((a, b) => a.sequenceIndex - b.sequenceIndex);
    for (const scene of orderedScenes) {
        if (scene.chapterNumber > 0 && scene.chapterNumber <= book.totalChapters) {
            lines.push(`## Chapter ${scene.chapterNumber}: ${scene.title}`);
        }
        else {
            lines.push(`## ${scene.title}`);
        }
        if (scene.dateline)
            lines.push(`*${scene.dateline}*`);
        if (scene.epigraph)
            lines.push(`> ${scene.epigraph}`);
        lines.push('');
        lines.push(htmlToPlainMarkdown(scene.contentHtml));
        lines.push('');
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
function buildEmptyBookRecord(input) {
    const now = new Date().toISOString();
    const id = `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const partId = `part-${Date.now()}-1`;
    const chapterId = `ch-${Date.now()}-1`;
    const sceneId = `scene-${Date.now()}-1`;
    const variant = input.coverVariant ||
        COVER_VARIANTS[Math.floor(Math.random() * COVER_VARIANTS.length)];
    const starterScene = {
        id: sceneId,
        parentId: chapterId,
        type: 'scene',
        title: 'Scene 1',
        chapterNumber: 1,
        sequenceIndex: 0,
        povCharacterId: '',
        dateline: '',
        beatSummary: 'Opening scene.',
        locationId: '',
        castIds: [],
        contentHtml: '<p></p>',
        wordCount: 0,
        spellingIssues: [],
    };
    return {
        id,
        bookTitle: input.title.trim() || 'Untitled Book',
        authorName: input.author.trim() || 'Unknown Author',
        genre: input.genre?.trim() || undefined,
        coverVariant: variant,
        createdAt: now,
        updatedAt: now,
        totalChapters: 1,
        activeSceneId: sceneId,
        expandedNodeIds: [partId, chapterId],
        binder: [
            {
                id: partId,
                title: 'Part I',
                type: 'part',
                isExpanded: true,
                children: [
                    {
                        id: chapterId,
                        title: 'Chapter 1',
                        type: 'chapter',
                        chapterNumber: 1,
                        isExpanded: true,
                        children: [
                            {
                                id: `b-${sceneId}`,
                                title: 'Scene 1',
                                type: 'scene',
                                sceneId,
                            },
                        ],
                    },
                ],
            },
        ],
        scenes: { [sceneId]: starterScene },
        entities: {},
        relationships: [],
        conflicts: [],
        causalLinks: [],
        worldEvents: [],
        loreHistory: [],
    };
}
function buildSampleBookRecord() {
    const now = new Date().toISOString();
    return {
        ...JSON.parse(JSON.stringify(sampleManuscript_1.SAMPLE_PROJECT)),
        id: 'book-glass-meridian',
        genre: 'Mystery · Fantasy',
        coverVariant: 'slate',
        createdAt: now,
        updatedAt: now,
        activeSceneId: 'scene-12',
        expandedNodeIds: collectExpandedIds(sampleManuscript_1.SAMPLE_PROJECT.binder),
    };
}
class JsonFileBookStorage {
    booksDir;
    backupsDir;
    metaPath;
    settingsPath;
    constructor(userDataPath) {
        this.booksDir = path_1.default.join(userDataPath, 'books');
        this.backupsDir = path_1.default.join(this.booksDir, 'backups');
        this.metaPath = path_1.default.join(this.booksDir, 'library-meta.json');
        this.settingsPath = path_1.default.join(userDataPath, 'mythos-settings.json');
    }
    async ensureDirs() {
        await fs_1.default.promises.mkdir(this.booksDir, { recursive: true });
        await fs_1.default.promises.mkdir(this.backupsDir, { recursive: true });
    }
    async atomicWriteJson(targetPath, data) {
        await fs_1.default.promises.mkdir(path_1.default.dirname(targetPath), { recursive: true });
        const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
        const payload = JSON.stringify(data, null, 2);
        await fs_1.default.promises.writeFile(tmpPath, payload, 'utf-8');
        await fs_1.default.promises.rename(tmpPath, targetPath);
    }
    bookFilePath(bookId) {
        const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
        return path_1.default.join(this.booksDir, `${safeId}.json`);
    }
    async readMeta() {
        await this.ensureDirs();
        try {
            const raw = await fs_1.default.promises.readFile(this.metaPath, 'utf-8');
            return JSON.parse(raw);
        }
        catch {
            return { initialized: false, lastOpenedBookId: null };
        }
    }
    async writeMeta(meta) {
        await this.atomicWriteJson(this.metaPath, meta);
    }
    async initializeIfFirstRun() {
        const meta = await this.readMeta();
        if (meta.initialized)
            return;
        const sample = buildSampleBookRecord();
        await this.atomicWriteJson(this.bookFilePath(sample.id), sample);
        await this.writeMeta({
            initialized: true,
            lastOpenedBookId: sample.id,
        });
    }
    async writeBackup(book) {
        const safeId = book.id.replace(/[^a-zA-Z0-9_-]/g, '_');
        const dir = path_1.default.join(this.backupsDir, safeId);
        await fs_1.default.promises.mkdir(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path_1.default.join(dir, `${stamp}.json`);
        await this.atomicWriteJson(backupFile, book);
        const files = (await fs_1.default.promises.readdir(dir))
            .filter((f) => f.endsWith('.json'))
            .sort();
        if (files.length > 5) {
            const toRemove = files.slice(0, files.length - 5);
            await Promise.all(toRemove.map((f) => fs_1.default.promises.unlink(path_1.default.join(dir, f)).catch(() => { })));
        }
    }
    async listBooks() {
        await this.initializeIfFirstRun();
        const meta = await this.readMeta();
        const entries = await fs_1.default.promises.readdir(this.booksDir, { withFileTypes: true });
        const books = [];
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith('.json'))
                continue;
            if (entry.name === 'library-meta.json')
                continue;
            try {
                const raw = await fs_1.default.promises.readFile(path_1.default.join(this.booksDir, entry.name), 'utf-8');
                const parsed = JSON.parse(raw);
                if (parsed && parsed.id) {
                    books.push(computeBookMeta(parsed));
                }
            }
            catch {
                // Ignore corrupted partial file
            }
        }
        books.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return {
            books,
            lastOpenedBookId: meta.lastOpenedBookId,
        };
    }
    async createBook(input) {
        await this.ensureDirs();
        const record = buildEmptyBookRecord(input);
        await this.atomicWriteJson(this.bookFilePath(record.id), record);
        const meta = await this.readMeta();
        await this.writeMeta({
            initialized: true,
            lastOpenedBookId: record.id || meta.lastOpenedBookId,
        });
        return record;
    }
    async loadBook(bookId) {
        await this.ensureDirs();
        try {
            const raw = await fs_1.default.promises.readFile(this.bookFilePath(bookId), 'utf-8');
            const book = JSON.parse(raw);
            const meta = await this.readMeta();
            await this.writeMeta({ ...meta, initialized: true, lastOpenedBookId: book.id });
            return book;
        }
        catch {
            return null;
        }
    }
    async saveBook(book) {
        await this.ensureDirs();
        const savedAt = new Date().toISOString();
        const nextBook = {
            ...book,
            updatedAt: savedAt,
        };
        await this.atomicWriteJson(this.bookFilePath(nextBook.id), nextBook);
        await this.writeBackup(nextBook);
        return { ok: true, savedAt };
    }
    async deleteBook(bookId) {
        await this.ensureDirs();
        try {
            await fs_1.default.promises.unlink(this.bookFilePath(bookId));
        }
        catch {
            // Already deleted
        }
        const meta = await this.readMeta();
        if (meta.lastOpenedBookId === bookId) {
            await this.writeMeta({ ...meta, lastOpenedBookId: null });
        }
        return { ok: true };
    }
    async duplicateBook(bookId) {
        const original = await this.loadBook(bookId);
        if (!original)
            return null;
        const now = new Date().toISOString();
        const copy = {
            ...JSON.parse(JSON.stringify(original)),
            id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            bookTitle: `${original.bookTitle} (Copy)`,
            createdAt: now,
            updatedAt: now,
        };
        await this.atomicWriteJson(this.bookFilePath(copy.id), copy);
        return copy;
    }
    async exportBook(bookId, format) {
        const book = await this.loadBook(bookId);
        if (!book) {
            return { ok: false, filename: '', content: '' };
        }
        const slug = book.bookTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'book';
        if (format === 'markdown') {
            return {
                ok: true,
                filename: `${slug}.md`,
                content: serializeBookToMarkdown(book),
            };
        }
        return {
            ok: true,
            filename: `${slug}.json`,
            content: JSON.stringify(book, null, 2),
        };
    }
    async seedSampleBook() {
        await this.ensureDirs();
        const sample = buildSampleBookRecord();
        await this.atomicWriteJson(this.bookFilePath(sample.id), sample);
        await this.writeMeta({ initialized: true, lastOpenedBookId: sample.id });
        return sample;
    }
    async getSettings() {
        try {
            const raw = await fs_1.default.promises.readFile(this.settingsPath, 'utf-8');
            const parsed = JSON.parse(raw);
            return {
                theme: parsed.theme || DEFAULT_GLOBAL_SETTINGS.theme,
                typography: {
                    ...DEFAULT_GLOBAL_SETTINGS.typography,
                    ...(parsed.typography || {}),
                },
            };
        }
        catch {
            return DEFAULT_GLOBAL_SETTINGS;
        }
    }
    async saveSettings(settings) {
        await this.atomicWriteJson(this.settingsPath, settings);
        return { ok: true };
    }
}
exports.JsonFileBookStorage = JsonFileBookStorage;
