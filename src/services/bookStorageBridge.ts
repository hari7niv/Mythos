import { SAMPLE_PROJECT } from '@/data/sampleManuscript';
import type {
  BinderNode,
  BookBackupInfo,
  BookIntegrityReport,
  BookMeta,
  BookRecord,
  CommitImportInput,
  CoverVariant,
  CreateBookInput,
  ExportBookResult,
  ExportFormat,
  GlobalSettings,
  ImportProgressEvent,
  LibraryIndex,
  ManuscriptImportPreview,
  SceneItem,
} from '@/types/studio';

const DEFAULT_SETTINGS: GlobalSettings = {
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

const COVER_VARIANTS: CoverVariant[] = ['slate', 'stone', 'sage', 'ink', 'umber'];

function collectExpandedIds(nodes: BinderNode[]): string[] {
  const ids: string[] = [];
  for (const n of nodes) {
    if (n.isExpanded) ids.push(n.id);
    if (n.children) ids.push(...collectExpandedIds(n.children));
  }
  return ids;
}

function buildSampleBook(): BookRecord {
  const now = new Date().toISOString();
  return {
    ...JSON.parse(JSON.stringify(SAMPLE_PROJECT)),
    id: 'book-glass-meridian',
    genre: 'Mystery · Fantasy',
    coverVariant: 'slate',
    createdAt: now,
    updatedAt: now,
    activeSceneId: 'scene-12',
    expandedNodeIds: collectExpandedIds(SAMPLE_PROJECT.binder),
  };
}

function toMeta(book: BookRecord): BookMeta {
  const wordCount = Object.values(book.scenes).reduce(
    (sum, s) => sum + (s.wordCount || 0),
    0
  );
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

function htmlToMarkdown(html: string): string {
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

// In-memory browser fallback so Vite dev works cleanly without Electron
class MemoryBookStorage {
  private books = new Map<string, BookRecord>();
  private lastOpenedBookId: string | null = null;
  private settings: GlobalSettings = DEFAULT_SETTINGS;
  private initialized = false;

  private ensureInit() {
    if (this.initialized) return;
    this.initialized = true;
    const sample = buildSampleBook();
    this.books.set(sample.id, sample);
    this.lastOpenedBookId = sample.id;
  }

  async listBooks(): Promise<LibraryIndex> {
    this.ensureInit();
    const books = Array.from(this.books.values())
      .map(toMeta)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      books,
      lastOpenedBookId: this.lastOpenedBookId,
    };
  }

  async createBook(input: CreateBookInput): Promise<BookRecord> {
    this.ensureInit();
    const now = new Date().toISOString();
    const id = `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const partId = `part-${Date.now()}-1`;
    const chapterId = `ch-${Date.now()}-1`;
    const sceneId = `scene-${Date.now()}-1`;
    const variant =
      input.coverVariant ||
      COVER_VARIANTS[Math.floor(Math.random() * COVER_VARIANTS.length)];

    const starterScene: SceneItem = {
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

    const record: BookRecord = {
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

    this.books.set(record.id, record);
    this.lastOpenedBookId = record.id;
    return record;
  }

  async loadBook(bookId: string): Promise<BookRecord | null> {
    this.ensureInit();
    const found = this.books.get(bookId) || null;
    if (found) {
      this.lastOpenedBookId = found.id;
      return JSON.parse(JSON.stringify(found)) as BookRecord;
    }
    return null;
  }

  async saveBook(book: BookRecord): Promise<{ ok: boolean; savedAt: string }> {
    this.ensureInit();
    const savedAt = new Date().toISOString();
    this.books.set(book.id, {
      ...JSON.parse(JSON.stringify(book)),
      updatedAt: savedAt,
    });
    return { ok: true, savedAt };
  }

  async deleteBook(bookId: string): Promise<{ ok: boolean }> {
    this.ensureInit();
    this.books.delete(bookId);
    if (this.lastOpenedBookId === bookId) {
      this.lastOpenedBookId = null;
    }
    return { ok: true };
  }

  async duplicateBook(bookId: string): Promise<BookRecord | null> {
    this.ensureInit();
    const original = this.books.get(bookId);
    if (!original) return null;
    const now = new Date().toISOString();
    const copy: BookRecord = {
      ...JSON.parse(JSON.stringify(original)),
      id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      bookTitle: `${original.bookTitle} (Copy)`,
      createdAt: now,
      updatedAt: now,
    };
    this.books.set(copy.id, copy);
    return JSON.parse(JSON.stringify(copy)) as BookRecord;
  }

  async exportBook(bookId: string, format: ExportFormat): Promise<ExportBookResult> {
    this.ensureInit();
    const book = this.books.get(bookId);
    if (!book) return { ok: false, filename: '', content: '' };

    const slug =
      book.bookTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'book';

    const content =
      format === 'markdown'
        ? [
            `# ${book.bookTitle}`,
            book.authorName ? `*by ${book.authorName}*` : '',
            '',
            ...Object.values(book.scenes)
              .sort((a, b) => a.sequenceIndex - b.sequenceIndex)
              .flatMap((scene) => [
                `## ${scene.chapterNumber > 0 ? `Chapter ${scene.chapterNumber}: ` : ''}${scene.title}`,
                scene.dateline ? `*${scene.dateline}*` : '',
                '',
                htmlToMarkdown(scene.contentHtml),
                '',
              ]),
          ]
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim() + '\n'
        : JSON.stringify(book, null, 2);

    const filename = `${slug}.${format === 'markdown' ? 'md' : 'json'}`;
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const blob = new Blob([content], {
        type: format === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }

    return { ok: true, filename, content };
  }

  async seedSampleBook(): Promise<BookRecord> {
    const sample = buildSampleBook();
    this.books.set(sample.id, sample);
    this.lastOpenedBookId = sample.id;
    return JSON.parse(JSON.stringify(sample)) as BookRecord;
  }

  async parseManuscriptText(input: {
    kind: 'md' | 'txt' | 'paste';
    title?: string;
    text: string;
  }): Promise<ManuscriptImportPreview> {
    const paragraphs = input.text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const contentHtml =
      paragraphs.map((p) => `<p>${p.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`).join('') ||
      '<p></p>';
    const wordCount = paragraphs.join(' ').split(/\s+/).filter(Boolean).length;
    return {
      sourceKind: input.kind,
      sourceName: input.title?.trim() || 'Pasted manuscript',
      suggestedTitle: input.title?.trim() || 'Imported Manuscript',
      chapters: [
        {
          id: `imp-ch-${Date.now()}`,
          title: 'Chapter 1',
          chapterNumber: 1,
          breakReason: 'single-chapter',
          scenes: [
            {
              id: `imp-sc-${Date.now()}`,
              title: 'Scene 1',
              contentHtml,
              wordCount,
              paragraphCount: paragraphs.length || 1,
            },
          ],
          wordCount,
          previewExcerpt: paragraphs[0]?.slice(0, 160) || '',
        },
      ],
      totalWords: wordCount,
      warnings: [],
    };
  }

  async commitImportedBook(input: CommitImportInput): Promise<BookRecord> {
    const created = await this.createBook({
      title: input.title,
      author: input.author,
      genre: input.genre,
      coverVariant: input.coverVariant,
    });
    const partId = created.binder[0]?.id || `part-${Date.now()}`;
    const scenes: Record<string, SceneItem> = {};
    let seq = 0;
    let firstSceneId = '';
    const chapterNodes: BinderNode[] = input.chapters.map((ch, cIdx) => {
      const chId = `ch-${Date.now()}-${cIdx + 1}`;
      const scNodes: BinderNode[] = ch.scenes.map((sc, sIdx) => {
        const scId = `scene-${Date.now()}-${cIdx + 1}-${sIdx + 1}`;
        if (!firstSceneId) firstSceneId = scId;
        const plain = sc.contentHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        scenes[scId] = {
          id: scId,
          parentId: chId,
          type: 'scene',
          title: sc.title || `Scene ${sIdx + 1}`,
          chapterNumber: cIdx + 1,
          sequenceIndex: seq++,
          povCharacterId: '',
          dateline: '',
          beatSummary: '',
          locationId: '',
          castIds: [],
          contentHtml: sc.contentHtml || '<p></p>',
          wordCount: plain ? plain.split(' ').length : 0,
          spellingIssues: [],
        };
        return { id: `b-${scId}`, title: scenes[scId].title, type: 'scene', sceneId: scId };
      });
      return {
        id: chId,
        title: ch.title || `Chapter ${cIdx + 1}`,
        type: 'chapter',
        chapterNumber: cIdx + 1,
        isExpanded: cIdx < 3,
        children: scNodes,
      };
    });
    const updated: BookRecord = {
      ...created,
      totalChapters: Math.max(1, input.chapters.length),
      activeSceneId: firstSceneId || created.activeSceneId,
      binder: [{ id: partId, title: 'Part I', type: 'part', isExpanded: true, children: chapterNodes }],
      scenes,
    };
    this.books.set(updated.id, updated);
    this.lastOpenedBookId = updated.id;
    return JSON.parse(JSON.stringify(updated)) as BookRecord;
  }

  async getSettings(): Promise<GlobalSettings> {
    return this.settings;
  }

  async saveSettings(settings: GlobalSettings): Promise<{ ok: boolean }> {
    this.settings = settings;
    return { ok: true };
  }
}

const memoryFallback = new MemoryBookStorage();

export const bookStorageBridge = {
  async listBooks(): Promise<LibraryIndex> {
    if (window.electronAPI?.library?.listBooks) {
      return window.electronAPI.library.listBooks();
    }
    return memoryFallback.listBooks();
  },

  async createBook(input: CreateBookInput): Promise<BookRecord> {
    if (window.electronAPI?.library?.createBook) {
      return window.electronAPI.library.createBook(input);
    }
    return memoryFallback.createBook(input);
  },

  async loadBook(bookId: string): Promise<BookRecord | null> {
    if (window.electronAPI?.library?.loadBook) {
      return window.electronAPI.library.loadBook(bookId);
    }
    return memoryFallback.loadBook(bookId);
  },

  async saveBook(book: BookRecord): Promise<{ ok: boolean; savedAt: string }> {
    if (window.electronAPI?.library?.saveBook) {
      return window.electronAPI.library.saveBook(book);
    }
    return memoryFallback.saveBook(book);
  },

  async deleteBook(bookId: string): Promise<{ ok: boolean }> {
    if (window.electronAPI?.library?.deleteBook) {
      return window.electronAPI.library.deleteBook(bookId);
    }
    return memoryFallback.deleteBook(bookId);
  },

  async duplicateBook(bookId: string): Promise<BookRecord | null> {
    if (window.electronAPI?.library?.duplicateBook) {
      return window.electronAPI.library.duplicateBook(bookId);
    }
    return memoryFallback.duplicateBook(bookId);
  },

  async exportBook(bookId: string, format: ExportFormat): Promise<ExportBookResult> {
    if (window.electronAPI?.library?.exportBook) {
      return window.electronAPI.library.exportBook(bookId, format);
    }
    return memoryFallback.exportBook(bookId, format);
  },

  async pickAndParseManuscript(opts?: {
    jobId?: string;
  }): Promise<{ canceled?: boolean; preview?: ManuscriptImportPreview; error?: string }> {
    if (window.electronAPI?.library?.pickAndParseManuscript) {
      return window.electronAPI.library.pickAndParseManuscript(opts);
    }
    return { error: 'File import requires the desktop Electron app. Use Paste manuscript text instead.' };
  },

  async parseManuscriptText(input: {
    kind: 'md' | 'txt' | 'paste';
    title?: string;
    text: string;
    jobId?: string;
  }): Promise<ManuscriptImportPreview> {
    if (window.electronAPI?.library?.parseManuscriptText) {
      return window.electronAPI.library.parseManuscriptText(input);
    }
    return memoryFallback.parseManuscriptText(input);
  },

  async commitImportedBook(
    input: CommitImportInput,
    jobId?: string
  ): Promise<BookRecord> {
    if (window.electronAPI?.library?.commitImportedBook) {
      return window.electronAPI.library.commitImportedBook(input, jobId);
    }
    return memoryFallback.commitImportedBook(input);
  },

  onImportProgress(cb: (ev: ImportProgressEvent) => void): () => void {
    if (window.electronAPI?.library?.onImportProgress) {
      return window.electronAPI.library.onImportProgress(cb);
    }
    return () => {};
  },

  async checkBookIntegrity(bookId: string): Promise<BookIntegrityReport> {
    if (window.electronAPI?.library?.checkBookIntegrity) {
      return window.electronAPI.library.checkBookIntegrity(bookId);
    }
    return {
      ok: true,
      bookId,
      quickCheckResult: 'ok',
      schemaVersion: 6,
      expectedVersion: 6,
      backups: [],
    };
  },

  async listBackups(bookId: string): Promise<BookBackupInfo[]> {
    if (window.electronAPI?.library?.listBackups) {
      return window.electronAPI.library.listBackups(bookId);
    }
    return [];
  },

  async createBackup(bookId: string): Promise<BookBackupInfo | null> {
    if (window.electronAPI?.library?.createBackup) {
      return window.electronAPI.library.createBackup(bookId);
    }
    return null;
  },

  async restoreBackup(
    bookId: string,
    filename: string
  ): Promise<BookRecord | null> {
    if (window.electronAPI?.library?.restoreBackup) {
      return window.electronAPI.library.restoreBackup(bookId, filename);
    }
    return null;
  },

  async pickAndImportBookPackage(): Promise<{
    canceled?: boolean;
    book?: BookRecord;
    error?: string;
  }> {
    if (window.electronAPI?.library?.pickAndImportBookPackage) {
      return window.electronAPI.library.pickAndImportBookPackage();
    }
    return { error: 'Importing .mythos packages requires the desktop Electron app.' };
  },

  async seedSampleBook(): Promise<BookRecord> {
    if (window.electronAPI?.library?.seedSampleBook) {
      return window.electronAPI.library.seedSampleBook();
    }
    return memoryFallback.seedSampleBook();
  },

  async getSettings(): Promise<GlobalSettings> {
    if (window.electronAPI?.library?.getSettings) {
      return window.electronAPI.library.getSettings();
    }
    return memoryFallback.getSettings();
  },

  async saveSettings(settings: GlobalSettings): Promise<{ ok: boolean }> {
    if (window.electronAPI?.library?.saveSettings) {
      return window.electronAPI.library.saveSettings(settings);
    }
    return memoryFallback.saveSettings(settings);
  },
};
