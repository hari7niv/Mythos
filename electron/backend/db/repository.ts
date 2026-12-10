import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { SAMPLE_PROJECT } from '../../../src/data/sampleManuscript';
import type {
  AttributeRegistryConfig,
  BinderNode,
  BookBackupInfo,
  BookIntegrityReport,
  BookMeta,
  BookPrecisionFeedback,
  BookRecord,
  BookScanEstimate,
  BulkEntityReviewInput,
  CanonConflict,
  CausalLink,
  CommitImportInput,
  ConflictResolutionAction,
  ConflictSeverity,
  CoverVariant,
  CreateBookInput,
  DerivedRelationshipGraph,
  EntityDossier,
  EntityRecord,
  EntityReviewBundle,
  EntityStateSnapshot,
  ExportBookResult,
  ExportFormat,
  GlobalSettings,
  ImportProgressEvent,
  LibraryIndex,
  LoreQAEntry,
  ProjectPayload,
  RelationshipEdge,
  SceneItem,
  SceneTimeMode,
  SeriesRecord,
  SeriesSharedCanon,
  StoryTimeAnchor,
  StoryTimeOrderItem,
  SuggestedEntity,
  ThemeMode,
  TimelineEventRecord,
  TimelineFilterState,
  TimelineOrderMode,
  TypographySettings,
  UpsertFactInput,
  WorldEventBeat,
} from '../../../src/types/studio';
import {
  AttributeRegistryStore,
  getEntityDossier,
  getStateAt as queryStateAtFromFacts,
  upsertFact as upsertFactInDb,
  type UpsertFactResult,
} from '../facts';
import {
  groupBookScenesByChapter,
  serializeBookToDocxBuffer,
} from '../importExport/exportManuscript';
import { openBookDatabase } from './connection';
import { checkBookIntegrityOnDisk, LATEST_SCHEMA_VERSION, runMigrations } from './schema';
import {
  bulkResolveSuggestedEntitiesInDb,
  confirmSuggestedEntityInDb,
  getEntityReviewBundleFromDb,
  getSuggestedEntitiesFromDb,
  ignoreSuggestedEntityInDb,
  mergeSuggestedEntityInDb,
} from './entities';
import { getIssuesFromDb, getPrecisionFeedbackFromDb, resolveIssueInDb } from './issues';
import { SeriesStore } from './series';
import { getSeriesSharedCanonData } from '../pipeline/seriesContinuity';
import {
  hashParagraphText,
  syncSceneParagraphs,
  type ParagraphRow,
} from './paragraphs';
import {
  computeDefaultStoryTime,
  getStoryTimeOrderFromDb,
  placeSceneInDb,
} from './storyTime';
import {
  createManualEventInDb,
  getDerivedRelationshipGraphInDb,
  queryTimelineEventsInDb,
  reorderEventsInDb,
  updateEventInDb,
} from './timelineGraph';

const COVER_VARIANTS: CoverVariant[] = ['slate', 'stone', 'sage', 'ink', 'umber'];

const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = {
  theme: 'paper',
  contradictionThreshold: 0.8,
  spellGrammar: {
    dictionaryLocale: 'en-US',
    languageToolEnabled: false,
    allowFragmentsInFiction: true,
  },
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

export interface FactInput {
  id: string;
  entity_id: string;
  attribute: string;
  value: string;
  value_norm: string;
  certainty: 'stated' | 'implied' | 'claim' | 'belief';
  claimed_by?: string | null;
  paragraph_id?: string | null;
  source_hash: string;
  story_time: number;
  scope: 'permanent' | 'current' | 'past';
  evidence: string;
  status?: 'active' | 'superseded';
}

export interface FtsSearchHit {
  paragraphId: string;
  sceneId: string;
  idx: number;
  text: string;
  chapterNumber: number;
  sceneTitle: string;
}

interface LibraryMetaFile {
  initialized: boolean;
  lastOpenedBookId: string | null;
}

function collectExpandedIds(nodes: BinderNode[]): string[] {
  const ids: string[] = [];
  for (const node of nodes) {
    if (node.isExpanded) ids.push(node.id);
    if (node.children) ids.push(...collectExpandedIds(node.children));
  }
  return ids;
}

function applyExpandedIds(nodes: BinderNode[], expandedSet: Set<string>): BinderNode[] {
  return nodes.map((n) => ({
    ...n,
    isExpanded: n.type === 'scene' ? n.isExpanded : expandedSet.has(n.id),
    children: n.children ? applyExpandedIds(n.children, expandedSet) : undefined,
  }));
}

function htmlToPlainMarkdown(html: string): string {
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

export function serializeBookToMarkdown(book: BookRecord): string {
  const lines: string[] = [
    `# ${book.bookTitle}`,
    book.authorName ? `*by ${book.authorName}*` : '',
    '',
  ];

  const groups = groupBookScenesByChapter(book);
  for (const group of groups) {
    const headingText =
      group.chapterNumber > 0 &&
      !/^chapter\s+/i.test(group.title) &&
      group.chapterNumber <= book.totalChapters
        ? `Chapter ${group.chapterNumber}: ${group.title}`
        : group.title;
    lines.push(`## ${headingText}`);

    group.scenes.forEach((scene, sIdx) => {
      if (sIdx > 0) {
        lines.push('');
        lines.push('* * *');
        lines.push('');
      }
      if (scene.dateline) lines.push(`*${scene.dateline}*`);
      if (scene.epigraph) lines.push(`> ${scene.epigraph}`);
      lines.push('');
      lines.push(htmlToPlainMarkdown(scene.contentHtml));
      lines.push('');
    });
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function mapConflictStatusToDb(
  status: ConflictSeverity
): 'open' | 'resolved' | 'ignored' | 'accepted_as_canon' {
  switch (status) {
    case 'resolved':
      return 'accepted_as_canon';
    case 'disguise':
      return 'ignored';
    case 'contradiction':
    case 'unverified':
    default:
      return 'open';
  }
}

function mapDbStatusToConflict(
  status: string
): ConflictSeverity {
  switch (status) {
    case 'accepted_as_canon':
    case 'resolved':
      return 'resolved';
    case 'ignored':
      return 'disguise';
    default:
      return 'contradiction';
  }
}

export function buildEmptyBookRecord(input: CreateBookInput): BookRecord {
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
    storyTime: computeDefaultStoryTime(1, 0),
    timeMode: 'present',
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

export class SqliteBookRepository {
  private readonly userDataPath: string;
  private readonly booksDir: string;
  private readonly backupsDir: string;
  private readonly metaPath: string;
  private readonly settingsPath: string;
  private readonly registryStore: AttributeRegistryStore;
  private readonly seriesStore: SeriesStore;
  private readonly autoBackupIntervalMs: number;
  private readonly lastBackupAtByBook = new Map<string, number>();
  private readonly backupLocks = new Map<string, Promise<BookBackupInfo | null>>();
  private backupSeq = 0;

  constructor(
    userDataPath: string,
    options?: { autoBackupIntervalMs?: number }
  ) {
    this.userDataPath = userDataPath;
    this.booksDir = path.join(userDataPath, 'books');
    this.backupsDir = path.join(this.booksDir, 'backups');
    this.metaPath = path.join(userDataPath, 'mythos-library.json');
    this.settingsPath = path.join(userDataPath, 'mythos-settings.json');
    this.registryStore = new AttributeRegistryStore(userDataPath);
    this.seriesStore = new SeriesStore(userDataPath);
    this.autoBackupIntervalMs = options?.autoBackupIntervalMs ?? 5 * 60 * 1000;
  }

  bookFilePath(bookId: string): string {
    const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.booksDir, `${safeId}.mythos`);
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.booksDir, { recursive: true });
    fs.mkdirSync(this.backupsDir, { recursive: true });
  }

  private readMeta(): LibraryMetaFile {
    this.ensureDirs();
    try {
      const raw = fs.readFileSync(this.metaPath, 'utf-8');
      return JSON.parse(raw) as LibraryMetaFile;
    } catch {
      return { initialized: false, lastOpenedBookId: null };
    }
  }

  private writeMeta(meta: LibraryMetaFile): void {
    this.ensureDirs();
    const tmp = `${this.metaPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf-8');
    fs.renameSync(tmp, this.metaPath);
  }

  private withBookDb<T>(bookId: string, fn: (db: Database.Database) => T): T {
    const filePath = this.bookFilePath(bookId);
    const db = openBookDatabase(filePath);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  private writeBookRecordToDb(db: Database.Database, book: BookRecord): void {
    const tx = db.transaction(() => {
      const expandedJson = JSON.stringify(
        book.expandedNodeIds || collectExpandedIds(book.binder)
      );

      db.prepare(`
        INSERT INTO books_meta (
          id, title, author, genre, cover_variant, total_chapters, active_scene_id,
          expanded_node_ids_json, typography_override_json, theme_override,
          timeline_filters_json, causal_links_json, lore_history_json,
          created_at, updated_at
        ) VALUES (
          @id, @title, @author, @genre, @cover_variant, @total_chapters, @active_scene_id,
          @expanded_node_ids_json, @typography_override_json, @theme_override,
          @timeline_filters_json, @causal_links_json, @lore_history_json,
          @created_at, @updated_at
        )
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          author = excluded.author,
          genre = excluded.genre,
          cover_variant = excluded.cover_variant,
          total_chapters = excluded.total_chapters,
          active_scene_id = excluded.active_scene_id,
          expanded_node_ids_json = excluded.expanded_node_ids_json,
          typography_override_json = excluded.typography_override_json,
          theme_override = excluded.theme_override,
          timeline_filters_json = excluded.timeline_filters_json,
          causal_links_json = excluded.causal_links_json,
          lore_history_json = excluded.lore_history_json,
          updated_at = excluded.updated_at
      `).run({
        id: book.id,
        title: book.bookTitle,
        author: book.authorName,
        genre: book.genre ?? null,
        cover_variant: book.coverVariant || 'slate',
        total_chapters: book.totalChapters,
        active_scene_id: book.activeSceneId ?? null,
        expanded_node_ids_json: expandedJson,
        typography_override_json: book.typographyOverride
          ? JSON.stringify(book.typographyOverride)
          : null,
        theme_override: book.themeOverride ?? null,
        timeline_filters_json: book.timelineFilters
          ? JSON.stringify(book.timelineFilters)
          : null,
        causal_links_json: JSON.stringify(book.causalLinks || []),
        lore_history_json: JSON.stringify(book.loreHistory || []),
        created_at: book.createdAt,
        updated_at: book.updatedAt,
      });

      // Upsert parts, chapters, scenes from binder while preserving paragraphs/facts
      const activePartIds = new Set<string>();
      const activeChapterIds = new Set<string>();
      const activeSceneIds = new Set<string>();

      const upsertPart = db.prepare(`
        INSERT INTO parts (id, book_id, title, type, sort_order)
        VALUES (@id, @book_id, @title, @type, @sort_order)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          type = excluded.type,
          sort_order = excluded.sort_order
      `);

      const upsertChapter = db.prepare(`
        INSERT INTO chapters (id, part_id, title, chapter_number, sort_order)
        VALUES (@id, @part_id, @title, @chapter_number, @sort_order)
        ON CONFLICT(id) DO UPDATE SET
          part_id = excluded.part_id,
          title = excluded.title,
          chapter_number = excluded.chapter_number,
          sort_order = excluded.sort_order
      `);

      const upsertScene = db.prepare(`
        INSERT INTO scenes (
          id, chapter_id, parent_id, title, chapter_number, sequence_index,
          story_time, time_mode, pov_entity_id, location_entity_id, dateline,
          epigraph, beat_summary, cast_ids_json, content_html, word_count,
          spelling_issues_json
        ) VALUES (
          @id, @chapter_id, @parent_id, @title, @chapter_number, @sequence_index,
          @story_time, @time_mode, @pov_entity_id, @location_entity_id, @dateline,
          @epigraph, @beat_summary, @cast_ids_json, @content_html, @word_count,
          @spelling_issues_json
        )
        ON CONFLICT(id) DO UPDATE SET
          chapter_id = excluded.chapter_id,
          parent_id = excluded.parent_id,
          title = excluded.title,
          chapter_number = excluded.chapter_number,
          sequence_index = excluded.sequence_index,
          story_time = excluded.story_time,
          time_mode = excluded.time_mode,
          pov_entity_id = excluded.pov_entity_id,
          location_entity_id = excluded.location_entity_id,
          dateline = excluded.dateline,
          epigraph = excluded.epigraph,
          beat_summary = excluded.beat_summary,
          cast_ids_json = excluded.cast_ids_json,
          content_html = excluded.content_html,
          word_count = excluded.word_count,
          spelling_issues_json = excluded.spelling_issues_json
      `);

      const saveSceneNode = (
        scNode: BinderNode,
        chapterId: string | null,
        parentId: string
      ) => {
        if (!scNode.sceneId) return;
        const sc = book.scenes[scNode.sceneId];
        if (!sc) return;
        activeSceneIds.add(sc.id);
        upsertScene.run({
          id: sc.id,
          chapter_id: chapterId,
          parent_id: parentId,
          title: sc.title,
          chapter_number: sc.chapterNumber,
          sequence_index: sc.sequenceIndex,
          story_time:
            sc.storyTime ??
            computeDefaultStoryTime(sc.chapterNumber, sc.sequenceIndex),
          time_mode: sc.timeMode || 'present',
          pov_entity_id: sc.povCharacterId || null,
          location_entity_id: sc.locationId || null,
          dateline: sc.dateline || '',
          epigraph: sc.epigraph ?? null,
          beat_summary: sc.beatSummary || '',
          cast_ids_json: JSON.stringify(sc.castIds || []),
          content_html: sc.contentHtml || '<p></p>',
          word_count: sc.wordCount || 0,
          spelling_issues_json: JSON.stringify(sc.spellingIssues || []),
        });
        syncSceneParagraphs(db, sc.id, sc.contentHtml || '<p></p>');
      };

      book.binder.forEach((topNode, pIdx) => {
        // Wrap standalone top-level chapter if any
        if (topNode.type === 'chapter') {
          const syntheticPartId = `part-root-${topNode.id}`;
          activePartIds.add(syntheticPartId);
          upsertPart.run({
            id: syntheticPartId,
            book_id: book.id,
            title: 'Part I',
            type: 'part',
            sort_order: pIdx,
          });
          activeChapterIds.add(topNode.id);
          upsertChapter.run({
            id: topNode.id,
            part_id: syntheticPartId,
            title: topNode.title,
            chapter_number: topNode.chapterNumber ?? pIdx + 1,
            sort_order: 0,
          });
          (topNode.children || []).forEach((scNode) =>
            saveSceneNode(scNode, topNode.id, topNode.id)
          );
          return;
        }

        activePartIds.add(topNode.id);
        upsertPart.run({
          id: topNode.id,
          book_id: book.id,
          title: topNode.title,
          type: topNode.type,
          sort_order: pIdx,
        });

        (topNode.children || []).forEach((child, cIdx) => {
          if (child.type === 'chapter') {
            activeChapterIds.add(child.id);
            upsertChapter.run({
              id: child.id,
              part_id: topNode.id,
              title: child.title,
              chapter_number: child.chapterNumber ?? cIdx + 1,
              sort_order: cIdx,
            });
            (child.children || []).forEach((scNode) =>
              saveSceneNode(scNode, child.id, child.id)
            );
          } else if (child.type === 'scene') {
            saveSceneNode(child, null, topNode.id);
          }
        });
      });

      // Prune removed scenes, chapters, parts
      const existingScenes = db
        .prepare('SELECT id FROM scenes')
        .all() as Array<{ id: string }>;
      for (const row of existingScenes) {
        if (!activeSceneIds.has(row.id)) {
          db.prepare('DELETE FROM scenes WHERE id = ?').run(row.id);
        }
      }

      const existingChapters = db
        .prepare('SELECT id FROM chapters')
        .all() as Array<{ id: string }>;
      for (const row of existingChapters) {
        if (!activeChapterIds.has(row.id)) {
          db.prepare('DELETE FROM chapters WHERE id = ?').run(row.id);
        }
      }

      const existingParts = db
        .prepare('SELECT id FROM parts')
        .all() as Array<{ id: string }>;
      for (const row of existingParts) {
        if (!activePartIds.has(row.id)) {
          db.prepare('DELETE FROM parts WHERE id = ?').run(row.id);
        }
      }

      // Sync entities
      const activeEntityIds = new Set(Object.keys(book.entities || {}));
      const upsertEntity = db.prepare(`
        INSERT INTO entities (id, name, category, color, notes, role, initials, data_json)
        VALUES (@id, @name, @category, @color, @notes, @role, @initials, @data_json)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          category = excluded.category,
          color = excluded.color,
          role = excluded.role,
          initials = excluded.initials,
          data_json = excluded.data_json
      `);

      for (const ent of Object.values(book.entities || {})) {
        const extra = {
          statusByChapter: ent.statusByChapter,
          locationByChapter: ent.locationByChapter,
          baseAttributes: ent.baseAttributes,
          traitChanges: ent.traitChanges,
          inventoryByChapter: ent.inventoryByChapter,
          secretsKnownByChapter: ent.secretsKnownByChapter,
          secretsUnknownByChapter: ent.secretsUnknownByChapter,
          activeGoalByChapter: ent.activeGoalByChapter,
          appearances: ent.appearances,
        };
        upsertEntity.run({
          id: ent.id,
          name: ent.name,
          category: ent.category,
          color: ent.color || '#52525B',
          notes: '',
          role: ent.role || '',
          initials: ent.initials || '',
          data_json: JSON.stringify(extra),
        });
      }

      const existingEntities = db
        .prepare("SELECT id FROM entities WHERE status = 'confirmed'")
        .all() as Array<{ id: string }>;
      for (const row of existingEntities) {
        if (!activeEntityIds.has(row.id)) {
          db.prepare('DELETE FROM entities WHERE id = ?').run(row.id);
        }
      }

      // Sync manual relationships (preserve paragraph-extracted relationships)
      db.prepare('DELETE FROM relationships WHERE paragraph_id IS NULL').run();
      const insertRel = db.prepare(`
        INSERT INTO relationships (
          id, a_id, b_id, type, directed, from_story_time, to_story_time,
          paragraph_id, evidence, label, broken_at_chapter, revealed_at_chapter, is_secret
        ) VALUES (
          @id, @a_id, @b_id, @type, @directed, @from_story_time, @to_story_time,
          @paragraph_id, @evidence, @label, @broken_at_chapter, @revealed_at_chapter, @is_secret
        )
      `);
      for (const rel of book.relationships || []) {
        if (!activeEntityIds.has(rel.source) || !activeEntityIds.has(rel.target)) {
          continue;
        }
        insertRel.run({
          id: rel.id,
          a_id: rel.source,
          b_id: rel.target,
          type: rel.category,
          directed: 1,
          from_story_time: rel.activeFromChapter,
          to_story_time: rel.brokenAtChapter ?? null,
          paragraph_id: null,
          evidence: '',
          label: rel.label,
          broken_at_chapter: rel.brokenAtChapter ?? null,
          revealed_at_chapter: rel.revealedAtChapter ?? null,
          is_secret: rel.isSecret ? 1 : 0,
        });
      }

      // Sync manual events (preserve paragraph-extracted & user-edited paragraph events cleanly)
      db.prepare(`DELETE FROM events WHERE paragraph_id IS NULL AND origin = 'user'`).run();
      const insertEv = db.prepare(`
        INSERT INTO events (
          id, scene_id, paragraph_id, title, summary, story_time, location_id,
          chapter_number, track, color, order_index, origin
        ) VALUES (
          @id, @scene_id, @paragraph_id, @title, @summary, @story_time, @location_id,
          @chapter_number, @track, @color, @order_index, 'user'
        )
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          summary = excluded.summary,
          chapter_number = excluded.chapter_number,
          track = excluded.track,
          order_index = excluded.order_index
      `);
      (book.worldEvents || []).forEach((ev, idx) => {
        insertEv.run({
          id: ev.id,
          scene_id: ev.sceneId && activeSceneIds.has(ev.sceneId) ? ev.sceneId : null,
          paragraph_id: null,
          title: ev.title,
          summary: ev.summary,
          story_time:
            ev.sceneId && book.scenes[ev.sceneId]
              ? book.scenes[ev.sceneId].storyTime ??
                computeDefaultStoryTime(
                  book.scenes[ev.sceneId].chapterNumber,
                  book.scenes[ev.sceneId].sequenceIndex
                )
              : computeDefaultStoryTime(ev.chapterNumber, idx),
          location_id: null,
          chapter_number: ev.chapterNumber,
          track: ev.track,
          color: ev.color || '#2F5D62',
          order_index: ev.orderIndex ?? idx,
        });
      });

      // Sync issues (never downgrade backend-managed decisions or wipe rich metadata)
      const upsertIssue = db.prepare(`
        INSERT INTO issues (
          id, kind, fact_a_id, fact_b_id, status, confidence, explanation, created_at, extra_json,
          issue_signature, verdict, is_maybe, suggested_fix, scene_id
        ) VALUES (
          @id, @kind, @fact_a_id, @fact_b_id, @status, @confidence, @explanation, @created_at, @extra_json,
          @issue_signature, @verdict, @is_maybe, @suggested_fix, @scene_id
        )
        ON CONFLICT(id) DO UPDATE SET
          status = CASE
            WHEN issues.status IN ('ignored', 'accepted_as_canon') THEN issues.status
            ELSE excluded.status
          END,
          explanation = COALESCE(NULLIF(excluded.explanation, ''), issues.explanation),
          extra_json = excluded.extra_json
      `);
      for (const conf of book.conflicts || []) {
        upsertIssue.run({
          id: conf.id,
          kind: 'contradiction',
          fact_a_id: null,
          fact_b_id: null,
          status: mapConflictStatusToDb(conf.status),
          confidence: conf.confidence ?? 0.95,
          explanation:
            conf.note ||
            `${conf.entityName}'s ${conf.attribute} was ${conf.establishedValue} (Ch. ${conf.establishedFromChapter}–${conf.establishedUntilChapter}), written as "${conf.conflictingText}".`,
          created_at: book.updatedAt,
          extra_json: JSON.stringify(conf),
          issue_signature: conf.issueSignature ?? null,
          verdict: conf.verdict ?? 'true_contradiction',
          is_maybe: conf.isMaybe ? 1 : 0,
          suggested_fix: conf.suggestedFix ?? null,
          scene_id: conf.sceneId || null,
        });
      }
    });

    tx();
  }

  private readBookRecordFromDb(db: Database.Database): BookRecord | null {
    const meta = db.prepare('SELECT * FROM books_meta LIMIT 1').get() as
      | Record<string, any>
      | undefined;
    if (!meta) return null;

    const expandedIds = JSON.parse(meta.expanded_node_ids_json || '[]') as string[];
    const expandedSet = new Set(expandedIds);

    const parts = db
      .prepare('SELECT * FROM parts WHERE book_id = ? ORDER BY sort_order ASC')
      .all(meta.id) as Array<Record<string, any>>;

    const chapters = db
      .prepare('SELECT * FROM chapters ORDER BY sort_order ASC')
      .all() as Array<Record<string, any>>;

    const sceneRows = db
      .prepare('SELECT * FROM scenes ORDER BY sequence_index ASC')
      .all() as Array<Record<string, any>>;

    const scenes: Record<string, SceneItem> = {};
    for (const s of sceneRows) {
      scenes[s.id] = {
        id: s.id,
        parentId: s.parent_id,
        type: 'scene',
        title: s.title,
        chapterNumber: s.chapter_number,
        sequenceIndex: s.sequence_index,
        storyTime: s.story_time,
        timeMode: (s.time_mode || 'present') as SceneTimeMode,
        povCharacterId: s.pov_entity_id || '',
        dateline: s.dateline || '',
        epigraph: s.epigraph ?? undefined,
        beatSummary: s.beat_summary || '',
        locationId: s.location_entity_id || '',
        castIds: JSON.parse(s.cast_ids_json || '[]'),
        contentHtml: s.content_html || '<p></p>',
        wordCount: s.word_count || 0,
        spellingIssues: JSON.parse(s.spelling_issues_json || '[]'),
      };
    }

    const chaptersByPart = new Map<string, Array<Record<string, any>>>();
    for (const ch of chapters) {
      const list = chaptersByPart.get(ch.part_id) || [];
      list.push(ch);
      chaptersByPart.set(ch.part_id, list);
    }

    const scenesByParent = new Map<string, SceneItem[]>();
    for (const sc of Object.values(scenes).sort(
      (a, b) => a.sequenceIndex - b.sequenceIndex
    )) {
      const list = scenesByParent.get(sc.parentId) || [];
      list.push(sc);
      scenesByParent.set(sc.parentId, list);
    }

    const binder: BinderNode[] = parts.map((p) => {
      const partScenes = (scenesByParent.get(p.id) || []).map<BinderNode>((sc) => ({
        id: `b-${sc.id}`,
        title: sc.title,
        type: 'scene',
        sceneId: sc.id,
      }));
      const partChapters = (chaptersByPart.get(p.id) || []).map<BinderNode>((ch) => ({
        id: ch.id,
        title: ch.title,
        type: 'chapter',
        chapterNumber: ch.chapter_number,
        isExpanded: expandedSet.has(ch.id),
        children: (scenesByParent.get(ch.id) || []).map<BinderNode>((sc) => ({
          id: `b-${sc.id}`,
          title: sc.title,
          type: 'scene',
          sceneId: sc.id,
        })),
      }));

      return {
        id: p.id,
        title: p.title,
        type: p.type,
        isExpanded: expandedSet.has(p.id),
        children: [...partScenes, ...partChapters],
      };
    });

    const entityRows = db
      .prepare("SELECT * FROM entities WHERE status = 'confirmed'")
      .all() as Array<Record<string, any>>;
    const entities: Record<string, EntityRecord> = {};
    for (const row of entityRows) {
      const extra = JSON.parse(row.data_json || '{}');
      entities[row.id] = {
        id: row.id,
        name: row.name,
        category: row.category,
        role: row.role || '',
        color: row.color || '#52525B',
        initials: row.initials || '',
        statusByChapter: extra.statusByChapter || {},
        locationByChapter: extra.locationByChapter || {},
        baseAttributes: extra.baseAttributes || {},
        traitChanges: extra.traitChanges || [],
        inventoryByChapter: extra.inventoryByChapter || {},
        secretsKnownByChapter: extra.secretsKnownByChapter || {},
        secretsUnknownByChapter: extra.secretsUnknownByChapter || {},
        activeGoalByChapter: extra.activeGoalByChapter || {},
        appearances: extra.appearances || [],
      };
    }

    const relRows = db.prepare('SELECT * FROM relationships').all() as Array<Record<string, any>>;
    const relationships: RelationshipEdge[] = relRows.map((r) => ({
      id: r.id,
      source: r.a_id,
      target: r.b_id,
      category: r.type,
      label: r.label || r.type,
      activeFromChapter: Math.round(r.from_story_time || 1),
      brokenAtChapter: r.broken_at_chapter ?? undefined,
      revealedAtChapter: r.revealed_at_chapter ?? undefined,
      isSecret: Boolean(r.is_secret),
    }));

    const eventRows = db
      .prepare('SELECT * FROM events ORDER BY order_index ASC, story_time ASC')
      .all() as Array<Record<string, any>>;
    const worldEvents: WorldEventBeat[] = eventRows.map((ev) => ({
      id: ev.id,
      chapterNumber: ev.chapter_number,
      title: ev.title,
      track: ev.track,
      summary: ev.summary,
      color: ev.color || '#2F5D62',
      sceneId: ev.scene_id ?? undefined,
      orderIndex: ev.order_index,
    }));

    const conflicts: CanonConflict[] = getIssuesFromDb(db);

    return applyExpandedIds(binder, expandedSet)
      ? {
          id: meta.id,
          bookTitle: meta.title,
          authorName: meta.author,
          genre: meta.genre ?? undefined,
          coverVariant: (meta.cover_variant || 'slate') as CoverVariant,
          createdAt: meta.created_at,
          updatedAt: meta.updated_at,
          totalChapters: meta.total_chapters || 1,
          activeSceneId: meta.active_scene_id ?? undefined,
          expandedNodeIds: expandedIds,
          typographyOverride: meta.typography_override_json
            ? (JSON.parse(meta.typography_override_json) as TypographySettings)
            : null,
          themeOverride: (meta.theme_override || null) as ThemeMode | null,
          timelineFilters: meta.timeline_filters_json
            ? (JSON.parse(meta.timeline_filters_json) as TimelineFilterState)
            : undefined,
          binder,
          scenes,
          entities,
          relationships,
          conflicts,
          causalLinks: JSON.parse(meta.causal_links_json || '[]') as CausalLink[],
          worldEvents,
          loreHistory: JSON.parse(meta.lore_history_json || '[]') as LoreQAEntry[],
        }
      : null;
  }

  private async writeBackup(
    db: Database.Database,
    bookId: string
  ): Promise<BookBackupInfo> {
    const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(this.backupsDir, safeId);
    fs.mkdirSync(dir, { recursive: true });
    this.backupSeq += 1;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = String(this.backupSeq).padStart(3, '0');
    const filename = `${stamp}-${suffix}.mythos`;
    const backupFile = path.join(dir, filename);
    await db.backup(backupFile);

    const stat = fs.statSync(backupFile);
    this.lastBackupAtByBook.set(bookId, Date.now());

    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.mythos'))
      .sort();
    if (files.length > 5) {
      for (const old of files.slice(0, files.length - 5)) {
        try {
          fs.unlinkSync(path.join(dir, old));
        } catch {
          // Ignore cleanup errors
        }
      }
    }

    return {
      id: filename,
      filename,
      createdAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
      integrityOk: true,
    };
  }

  checkBookIntegrity(bookId: string): BookIntegrityReport {
    const filePath = this.bookFilePath(bookId);
    const raw = checkBookIntegrityOnDisk(filePath);
    return {
      ok: raw.ok,
      bookId,
      quickCheckResult: raw.quickCheckResult,
      schemaVersion: raw.schemaVersion,
      expectedVersion: raw.expectedVersion,
      error: raw.error,
      backups: this.listBackups(bookId),
    };
  }

  listBackups(bookId: string): BookBackupInfo[] {
    const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(this.backupsDir, safeId);
    if (!fs.existsSync(dir)) return [];

    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.mythos'))
      .sort()
      .reverse();

    return files.map((filename) => {
      const fullPath = path.join(dir, filename);
      const stat = fs.statSync(fullPath);
      const check = checkBookIntegrityOnDisk(fullPath);
      return {
        id: filename,
        filename,
        createdAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
        integrityOk: check.ok,
      };
    });
  }

  async createBackup(bookId: string): Promise<BookBackupInfo | null> {
    const existingLock = this.backupLocks.get(bookId);
    if (existingLock) return existingLock;

    const run = (async (): Promise<BookBackupInfo | null> => {
      const filePath = this.bookFilePath(bookId);
      if (!fs.existsSync(filePath)) return null;
      const integrity = checkBookIntegrityOnDisk(filePath);
      if (!integrity.ok) return null;

      const db = openBookDatabase(filePath);
      try {
        return await this.writeBackup(db, bookId);
      } finally {
        db.close();
      }
    })().finally(() => {
      this.backupLocks.delete(bookId);
    });

    this.backupLocks.set(bookId, run);
    return run;
  }

  async flushPendingBackups(): Promise<void> {
    const pending = Array.from(this.backupLocks.values());
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
  }

  async restoreBackup(
    bookId: string,
    filename: string
  ): Promise<BookRecord | null> {
    const safeId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeFilename = path.basename(filename);
    if (!safeFilename.endsWith('.mythos') || safeFilename !== filename) {
      throw new Error('Invalid backup filename.');
    }
    const backupPath = path.join(this.backupsDir, safeId, safeFilename);
    if (!fs.existsSync(backupPath)) {
      throw new Error('Selected backup file was not found.');
    }

    const check = checkBookIntegrityOnDisk(backupPath);
    if (!check.ok) {
      throw new Error(
        check.error || 'Selected backup failed SQLite integrity verification.'
      );
    }

    await this.flushPendingBackups();

    const targetPath = this.bookFilePath(bookId);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    for (const suffix of ['-wal', '-shm']) {
      try {
        fs.unlinkSync(`${targetPath}${suffix}`);
      } catch {
        // Ignore if absent
      }
    }

    const tmpPath = `${targetPath}.restore-${process.pid}-${Date.now()}`;
    fs.copyFileSync(backupPath, tmpPath);
    fs.renameSync(tmpPath, targetPath);

    const record = this.openBook(bookId);
    if (record) {
      this.lastBackupAtByBook.set(bookId, Date.now());
    }
    return record;
  }

  /**
   * One-time importer that converts the sample manuscript ProjectPayload into a
   * full .mythos SQLite book (parts, chapters, scenes, paragraphs, entities, facts, events, issues).
   */
  importProjectAsBook(
    payload: ProjectPayload,
    options?: {
      id?: string;
      genre?: string;
      coverVariant?: CoverVariant;
      activeSceneId?: string;
    }
  ): BookRecord {
    const now = new Date().toISOString();
    const bookId = options?.id || `book-${Date.now()}`;
    const record: BookRecord = {
      ...JSON.parse(JSON.stringify(payload)),
      id: bookId,
      genre: options?.genre ?? 'Mystery · Fantasy',
      coverVariant: options?.coverVariant ?? 'slate',
      createdAt: now,
      updatedAt: now,
      activeSceneId: options?.activeSceneId ?? 'scene-12',
      expandedNodeIds: collectExpandedIds(payload.binder),
    };

    this.withBookDb(bookId, (db) => {
      this.writeBookRecordToDb(db, record);

      // Seed initial verified & conflicting facts from the imported manuscript paragraphs
      const tx = db.transaction(() => {
        const insertAlias = db.prepare(
          'INSERT OR IGNORE INTO aliases (entity_id, alias) VALUES (?, ?)'
        );
        for (const ent of Object.values(record.entities)) {
          if (ent.category === 'character') {
            insertAlias.run(ent.id, ent.name.split(' ')[0]);
          }
        }

        // Seed canonical facts from Chapter 1 & Chapter 12 with exact substring evidence
        const sc1P1 = db
          .prepare('SELECT id, text, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 1')
          .get('scene-1') as { id: string; text: string; text_hash: string } | undefined;

        const sc1P2 = db
          .prepare('SELECT id, text, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 2')
          .get('scene-1') as { id: string; text: string; text_hash: string } | undefined;

        const sc12P2 = db
          .prepare('SELECT id, text, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 2')
          .get('scene-12') as { id: string; text: string; text_hash: string } | undefined;

        const insertFact = db.prepare(`
          INSERT OR IGNORE INTO facts (
            id, entity_id, attribute, value, value_norm, certainty, claimed_by,
            paragraph_id, source_hash, story_time, scope, evidence, status
          ) VALUES (
            @id, @entity_id, @attribute, @value, @value_norm, @certainty, @claimed_by,
            @paragraph_id, @source_hash, @story_time, @scope, @evidence, @status
          )
        `);

        let factAId: string | null = null;
        let factBId: string | null = null;

        if (sc1P1 && sc1P1.text.includes('blue eyes')) {
          const sc1Row = db
            .prepare('SELECT story_time FROM scenes WHERE id = ?')
            .get('scene-1') as { story_time: number } | undefined;
          factAId = 'fact-elena-eyes-ch1';
          insertFact.run({
            id: factAId,
            entity_id: 'elena',
            attribute: 'Eye Color',
            value: 'Blue',
            value_norm: 'blue',
            certainty: 'stated',
            claimed_by: null,
            paragraph_id: sc1P1.id,
            source_hash: sc1P1.text_hash,
            story_time: sc1Row?.story_time ?? computeDefaultStoryTime(1, 2),
            scope: 'permanent',
            evidence: 'blue eyes',
            status: 'active',
          });
        }

        if (sc1P2 && sc1P2.text.includes('silver key')) {
          const sc1Row = db
            .prepare('SELECT story_time FROM scenes WHERE id = ?')
            .get('scene-1') as { story_time: number } | undefined;
          insertFact.run({
            id: 'fact-marcus-key-ch1',
            entity_id: 'marcus',
            attribute: 'holding/inventory',
            value: 'Silver key',
            value_norm: 'silver key',
            certainty: 'stated',
            claimed_by: null,
            paragraph_id: sc1P2.id,
            source_hash: sc1P2.text_hash,
            story_time: sc1Row?.story_time ?? computeDefaultStoryTime(1, 2),
            scope: 'current',
            evidence: 'silver key',
            status: 'active',
          });
        }

        if (sc12P2 && sc12P2.text.includes('red eyes')) {
          const sc12Row = db
            .prepare('SELECT story_time FROM scenes WHERE id = ?')
            .get('scene-12') as { story_time: number } | undefined;
          factBId = 'fact-elena-eyes-ch12';
          insertFact.run({
            id: factBId,
            entity_id: 'elena',
            attribute: 'Eye Color',
            value: 'Red',
            value_norm: 'red',
            certainty: 'stated',
            claimed_by: null,
            paragraph_id: sc12P2.id,
            source_hash: sc12P2.text_hash,
            story_time: sc12Row?.story_time ?? computeDefaultStoryTime(12, 7),
            scope: 'current',
            evidence: 'red eyes',
            status: 'active',
          });
        }

        if (factAId && factBId) {
          db.prepare(
            'UPDATE issues SET fact_a_id = ?, fact_b_id = ? WHERE id = ?'
          ).run(factAId, factBId, 'conf-elena-eyes-12');
        }

        // Seed event_participants for imported world events
        const insertParticipant = db.prepare(
          'INSERT OR IGNORE INTO event_participants (event_id, entity_id, role) VALUES (?, ?, ?)'
        );
        for (const ev of record.worldEvents) {
          if (ev.chapterNumber === 2 && record.entities['vane']) {
            insertParticipant.run(ev.id, 'vane', 'instigator');
          }
          if (ev.chapterNumber === 15 && record.entities['king']) {
            insertParticipant.run(ev.id, 'king', 'victim');
          }
        }
      });

      tx();
    });

    return record;
  }

  importSampleBookIfNeeded(): void {
    const meta = this.readMeta();
    if (meta.initialized) return;

    const samplePath = this.bookFilePath('book-glass-meridian');
    if (!fs.existsSync(samplePath)) {
      this.importProjectAsBook(SAMPLE_PROJECT, {
        id: 'book-glass-meridian',
        genre: 'Mystery · Fantasy',
        coverVariant: 'slate',
        activeSceneId: 'scene-12',
      });
    }

    this.writeMeta({
      initialized: true,
      lastOpenedBookId: 'book-glass-meridian',
    });
  }

  seedSampleBook(): BookRecord {
    const record = this.importProjectAsBook(SAMPLE_PROJECT, {
      id: 'book-glass-meridian',
      genre: 'Mystery · Fantasy',
      coverVariant: 'slate',
      activeSceneId: 'scene-12',
    });
    this.writeMeta({
      initialized: true,
      lastOpenedBookId: record.id,
    });
    return record;
  }

  listBooks(): LibraryIndex {
    this.importSampleBookIfNeeded();
    const meta = this.readMeta();
    const entries = fs.readdirSync(this.booksDir, { withFileTypes: true });
    const books: BookMeta[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.mythos')) continue;
      const fullPath = path.join(this.booksDir, entry.name);
      try {
        const db = openBookDatabase(fullPath);
        try {
          const bookMeta = db
            .prepare('SELECT * FROM books_meta LIMIT 1')
            .get() as Record<string, any> | undefined;
          if (!bookMeta) continue;
          const stats = db
            .prepare(
              'SELECT COALESCE(SUM(word_count), 0) AS words FROM scenes'
            )
            .get() as { words: number };
          const chCount = db
            .prepare('SELECT COUNT(*) AS cnt FROM chapters')
            .get() as { cnt: number };
          const seriesMatch = this.seriesStore.getSeriesForBook(bookMeta.id);

          books.push({
            id: bookMeta.id,
            title: bookMeta.title,
            author: bookMeta.author,
            genre: bookMeta.genre ?? undefined,
            coverVariant: (bookMeta.cover_variant || 'slate') as CoverVariant,
            wordCount: stats.words || 0,
            chapterCount: chCount.cnt || bookMeta.total_chapters || 1,
            updatedAt: bookMeta.updated_at,
            createdAt: bookMeta.created_at,
            seriesId: seriesMatch?.series.id ?? bookMeta.series_id ?? null,
            seriesOrder: seriesMatch?.order ?? bookMeta.series_order ?? null,
            seriesName: seriesMatch?.series.name ?? null,
          });
        } finally {
          db.close();
        }
      } catch {
        // Ignore unreadable .mythos file
      }
    }

    books.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      books,
      lastOpenedBookId: meta.lastOpenedBookId,
      series: this.seriesStore.listSeries(),
    };
  }

  createBook(input: CreateBookInput): BookRecord {
    this.ensureDirs();
    const record = buildEmptyBookRecord(input);
    this.withBookDb(record.id, (db) => {
      this.writeBookRecordToDb(db, record);
    });
    this.writeMeta({
      initialized: true,
      lastOpenedBookId: record.id,
    });
    return record;
  }

  openBook(bookId: string): BookRecord | null {
    const filePath = this.bookFilePath(bookId);
    if (!fs.existsSync(filePath)) return null;

    const integrity = checkBookIntegrityOnDisk(filePath);
    if (!integrity.ok) {
      const report: BookIntegrityReport = {
        ok: false,
        bookId,
        quickCheckResult: integrity.quickCheckResult,
        schemaVersion: integrity.schemaVersion,
        expectedVersion: integrity.expectedVersion,
        error: integrity.error,
        backups: this.listBackups(bookId),
      };
      throw new Error(`CORRUPT_BOOK:${JSON.stringify(report)}`);
    }

    const record = this.withBookDb(bookId, (db) => this.readBookRecordFromDb(db));
    if (!record) return null;

    const meta = this.readMeta();
    this.writeMeta({
      ...meta,
      initialized: true,
      lastOpenedBookId: record.id,
    });
    return record;
  }

  async openBookWithBackup(bookId: string): Promise<BookRecord | null> {
    const record = this.openBook(bookId);
    if (record) {
      await this.createBackup(bookId).catch(() => null);
    }
    return record;
  }

  async saveBook(book: BookRecord): Promise<{ ok: boolean; savedAt: string }> {
    this.ensureDirs();
    const savedAt = new Date().toISOString();
    const nextBook: BookRecord = {
      ...book,
      updatedAt: savedAt,
    };

    const filePath = this.bookFilePath(nextBook.id);
    const db = openBookDatabase(filePath);
    try {
      this.writeBookRecordToDb(db, nextBook);
      await this.writeBackup(db, nextBook.id);
    } finally {
      db.close();
    }

    return { ok: true, savedAt };
  }

  saveScene(
    scene: SceneItem,
    bookId?: string | null
  ): { ok: boolean; savedAt: string; paragraphs?: ParagraphRow[] } {
    const meta = this.readMeta();
    const targetBookId = bookId || meta.lastOpenedBookId;
    if (!targetBookId) {
      return { ok: false, savedAt: new Date().toISOString() };
    }

    const filePath = this.bookFilePath(targetBookId);
    if (!fs.existsSync(filePath)) {
      return { ok: false, savedAt: new Date().toISOString() };
    }

    const savedAt = new Date().toISOString();
    const paragraphs = this.withBookDb(targetBookId, (db) => {
      const tx = db.transaction(() => {
        const res = db.prepare(`
          UPDATE scenes SET
            title = @title,
            chapter_number = @chapter_number,
            sequence_index = @sequence_index,
            pov_entity_id = @pov_entity_id,
            location_entity_id = @location_entity_id,
            dateline = @dateline,
            epigraph = @epigraph,
            beat_summary = @beat_summary,
            cast_ids_json = @cast_ids_json,
            content_html = @content_html,
            word_count = @word_count,
            spelling_issues_json = @spelling_issues_json
          WHERE id = @id
        `).run({
          id: scene.id,
          title: scene.title,
          chapter_number: scene.chapterNumber,
          sequence_index: scene.sequenceIndex,
          pov_entity_id: scene.povCharacterId || null,
          location_entity_id: scene.locationId || null,
          dateline: scene.dateline || '',
          epigraph: scene.epigraph ?? null,
          beat_summary: scene.beatSummary || '',
          cast_ids_json: JSON.stringify(scene.castIds || []),
          content_html: scene.contentHtml,
          word_count: scene.wordCount,
          spelling_issues_json: JSON.stringify(scene.spellingIssues || []),
        });

        if (res.changes === 0) {
          return null;
        }

        db.prepare('UPDATE books_meta SET updated_at = ? WHERE id = ?').run(
          savedAt,
          targetBookId
        );

        return syncSceneParagraphs(db, scene.id, scene.contentHtml);
      });

      return tx();
    });

    if (!paragraphs) {
      return { ok: false, savedAt };
    }

    if (
      this.autoBackupIntervalMs > 0 &&
      Date.now() - (this.lastBackupAtByBook.get(targetBookId) ?? 0) >=
        this.autoBackupIntervalMs
    ) {
      void this.createBackup(targetBookId).catch(() => null);
    }

    return { ok: true, savedAt, paragraphs };
  }

  loadProject(bookId?: string | null): ProjectPayload {
    this.importSampleBookIfNeeded();
    const meta = this.readMeta();
    const targetId = bookId || meta.lastOpenedBookId;
    if (targetId) {
      const loaded = this.openBook(targetId);
      if (loaded) return loaded;
    }

    const list = this.listBooks();
    if (list.books.length > 0) {
      const first = this.openBook(list.books[0].id);
      if (first) return first;
    }

    return this.seedSampleBook();
  }

  deleteBook(bookId: string): { ok: boolean } {
    this.ensureDirs();
    const base = this.bookFilePath(bookId);
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${base}${suffix}`);
      } catch {
        // Ignore if absent
      }
    }

    const meta = this.readMeta();
    if (meta.lastOpenedBookId === bookId) {
      this.writeMeta({ ...meta, lastOpenedBookId: null });
    }
    return { ok: true };
  }

  duplicateBook(bookId: string): BookRecord | null {
    const original = this.openBook(bookId);
    if (!original) return null;

    const now = new Date().toISOString();
    const copyId = `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const copy: BookRecord = {
      ...JSON.parse(JSON.stringify(original)),
      id: copyId,
      bookTitle: `${original.bookTitle} (Copy)`,
      createdAt: now,
      updatedAt: now,
    };

    this.withBookDb(copyId, (db) => {
      this.writeBookRecordToDb(db, copy);
    });
    return copy;
  }

  exportBook(bookId: string, format: ExportFormat): ExportBookResult {
    const book = this.openBook(bookId);
    if (!book) {
      return { ok: false, filename: '', content: '' };
    }

    const slug =
      book.bookTitle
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

  async exportBookDocx(bookId: string): Promise<ExportBookResult> {
    const book = this.openBook(bookId);
    if (!book) {
      return { ok: false, filename: '', content: '' };
    }

    const slug =
      book.bookTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'book';

    const buffer = await serializeBookToDocxBuffer(book);
    return {
      ok: true,
      filename: `${slug}.docx`,
      content: '',
      contentBase64: buffer.toString('base64'),
    };
  }

  async exportBookMythos(bookId: string): Promise<ExportBookResult> {
    const book = this.openBook(bookId);
    if (!book) {
      return { ok: false, filename: '', content: '' };
    }

    const slug =
      book.bookTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'book';

    const tmpSnap = path.join(
      this.booksDir,
      `.export-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.mythos`
    );
    const db = openBookDatabase(this.bookFilePath(bookId));
    try {
      await db.backup(tmpSnap);
      const buf = await fs.promises.readFile(tmpSnap);
      return {
        ok: true,
        filename: `${slug}.mythos`,
        content: '',
        contentBase64: buf.toString('base64'),
      };
    } finally {
      db.close();
      try {
        fs.unlinkSync(tmpSnap);
      } catch {
        // Ignore cleanup
      }
    }
  }

  async importBookPackage(filePath: string): Promise<BookRecord> {
    this.ensureDirs();
    if (!fs.existsSync(filePath)) {
      throw new Error('Selected package file was not found.');
    }

    const newBookId = `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const fd = fs.openSync(filePath, 'r');
    const headerBuf = Buffer.alloc(16);
    try {
      fs.readSync(fd, headerBuf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }

    const isSqlite = headerBuf.toString('utf8', 0, 15) === 'SQLite format 3';
    if (isSqlite) {
      const check = checkBookIntegrityOnDisk(filePath);
      if (!check.ok) {
        throw new Error(
          check.error || 'Imported .mythos file failed integrity verification.'
        );
      }

      const destPath = this.bookFilePath(newBookId);
      const tmpDest = `${destPath}.import-${process.pid}-${Date.now()}`;
      fs.copyFileSync(filePath, tmpDest);
      fs.renameSync(tmpDest, destPath);

      const db = openBookDatabase(destPath);
      try {
        runMigrations(db);
        const now = new Date().toISOString();
        const existingMeta = db
          .prepare('SELECT id FROM books_meta LIMIT 1')
          .get() as { id: string } | undefined;
        if (!existingMeta) {
          throw new Error('Imported .mythos database contains no book metadata.');
        }
        db.pragma('foreign_keys = OFF');
        const tx = db.transaction(() => {
          db.prepare('UPDATE parts SET book_id = ?').run(newBookId);
          db.prepare('UPDATE books_meta SET id = ?, updated_at = ?').run(
            newBookId,
            now
          );
        });
        try {
          tx();
        } finally {
          db.pragma('foreign_keys = ON');
        }
      } finally {
        db.close();
      }

      const loaded = await this.openBookWithBackup(newBookId);
      if (!loaded) {
        throw new Error('Failed to load imported .mythos book.');
      }
      return loaded;
    }

    // JSON BookRecord export
    const rawJson = await fs.promises.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(rawJson) as Partial<BookRecord>;
    if (!parsed || !parsed.bookTitle || !parsed.scenes || !Array.isArray(parsed.binder)) {
      throw new Error('Invalid JSON book export file.');
    }

    const now = new Date().toISOString();
    const importedRecord: BookRecord = {
      ...(parsed as BookRecord),
      id: newBookId,
      createdAt: parsed.createdAt || now,
      updatedAt: now,
    };

    this.withBookDb(newBookId, (db) => {
      this.writeBookRecordToDb(db, importedRecord);
    });
    const opened = await this.openBookWithBackup(newBookId);
    return opened || importedRecord;
  }

  wipeDerivedAnalysisData(bookId: string): { totalParagraphs: number } {
    return this.withBookDb(bookId, (db) => {
      let totalParagraphs = 0;
      const tx = db.transaction(() => {
        db.prepare('DELETE FROM jobs').run();
        db.prepare('DELETE FROM issues').run();
        db.prepare('DELETE FROM relationships').run();
        db.prepare('DELETE FROM event_participants').run();
        db.prepare("DELETE FROM events WHERE origin != 'user'").run();
        db.prepare('DELETE FROM state_changes').run();
        db.prepare('DELETE FROM facts').run();
        db.prepare('DELETE FROM scene_summaries').run();
        db.prepare('DELETE FROM chapter_summaries').run();
        db.prepare('DELETE FROM embeddings').run();
        db.prepare('DELETE FROM paragraph_writing_issues').run();
        db.prepare("DELETE FROM entities WHERE status = 'suggested'").run();
        db.prepare(
          'DELETE FROM aliases WHERE entity_id NOT IN (SELECT id FROM entities)'
        ).run();
        db.prepare(
          "UPDATE books_meta SET synopsis = '', synopsis_hash = '', synopsis_updated_at = NULL"
        ).run();
        db.prepare(
          "UPDATE paragraphs SET analyzed_hash = NULL, status = 'pending'"
        ).run();

        const row = db
          .prepare('SELECT COUNT(*) AS cnt FROM paragraphs')
          .get() as { cnt: number };
        totalParagraphs = row?.cnt ?? 0;
      });
      tx();
      return { totalParagraphs };
    });
  }

  async commitImportedBook(
    input: CommitImportInput,
    jobId = '',
    onProgress?: (ev: ImportProgressEvent) => void
  ): Promise<BookRecord> {
    const now = new Date().toISOString();
    const bookId = `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const partId = `part-${Date.now()}-1`;
    const variant =
      input.coverVariant ||
      COVER_VARIANTS[Math.floor(Math.random() * COVER_VARIANTS.length)];

    const scenes: Record<string, SceneItem> = {};
    const chapterNodes: BinderNode[] = [];
    const expandedNodeIds: string[] = [partId];
    let seqIdx = 0;
    let firstSceneId = '';

    const normalizedChapters =
      input.chapters.length > 0
        ? input.chapters
        : [
            {
              title: 'Chapter 1',
              chapterNumber: 1,
              scenes: [{ title: 'Scene 1', contentHtml: '<p></p>' }],
            },
          ];

    normalizedChapters.forEach((ch, chIdx) => {
      const chId = `ch-${Date.now()}-${chIdx + 1}`;
      const chapterNumber = chIdx + 1;
      expandedNodeIds.push(chId);

      const chScenes =
        ch.scenes.length > 0
          ? ch.scenes
          : [{ title: 'Scene 1', contentHtml: '<p></p>' }];

      const sceneNodes: BinderNode[] = [];
      chScenes.forEach((sc, scIdx) => {
        const sceneId = `scene-${Date.now()}-${chIdx + 1}-${scIdx + 1}`;
        if (!firstSceneId) firstSceneId = sceneId;
        const plain = sc.contentHtml
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const wordCount = plain ? plain.split(' ').length : 0;

        scenes[sceneId] = {
          id: sceneId,
          parentId: chId,
          type: 'scene',
          title: sc.title.trim() || `Scene ${scIdx + 1}`,
          chapterNumber,
          sequenceIndex: seqIdx++,
          storyTime: computeDefaultStoryTime(chapterNumber, seqIdx - 1),
          timeMode: 'present',
          povCharacterId: '',
          dateline: '',
          beatSummary: '',
          locationId: '',
          castIds: [],
          contentHtml: sc.contentHtml || '<p></p>',
          wordCount,
          spellingIssues: [],
        };

        sceneNodes.push({
          id: `b-${sceneId}`,
          title: scenes[sceneId].title,
          type: 'scene',
          sceneId,
        });
      });

      chapterNodes.push({
        id: chId,
        title: ch.title.trim() || `Chapter ${chapterNumber}`,
        type: 'chapter',
        chapterNumber,
        isExpanded: chIdx < 3,
        children: sceneNodes,
      });
    });

    const record: BookRecord = {
      id: bookId,
      bookTitle: input.title.trim() || 'Imported Manuscript',
      authorName: input.author.trim() || 'Author',
      genre: input.genre?.trim() || undefined,
      coverVariant: variant,
      createdAt: now,
      updatedAt: now,
      totalChapters: normalizedChapters.length,
      activeSceneId: firstSceneId,
      expandedNodeIds,
      binder: [
        {
          id: partId,
          title: 'Part I',
          type: 'part',
          isExpanded: true,
          children: chapterNodes,
        },
      ],
      scenes,
      entities: {},
      relationships: [],
      conflicts: [],
      causalLinks: [],
      worldEvents: [],
      loreHistory: [],
    };

    const sceneList = Object.values(scenes).sort(
      (a, b) => a.sequenceIndex - b.sequenceIndex
    );
    const totalScenes = sceneList.length;

    onProgress?.({
      jobId,
      stage: 'saving',
      percent: 10,
      message: `Writing ${normalizedChapters.length} chapters to local database…`,
      processedBlocks: 0,
      totalBlocks: totalScenes,
    });

    const db = openBookDatabase(this.bookFilePath(bookId));
    try {
      const setupTx = db.transaction(() => {
        db.prepare(`
          INSERT INTO books_meta (
            id, title, author, genre, cover_variant, total_chapters, active_scene_id,
            expanded_node_ids_json, typography_override_json, theme_override,
            timeline_filters_json, causal_links_json, lore_history_json,
            created_at, updated_at
          ) VALUES (
            @id, @title, @author, @genre, @cover_variant, @total_chapters, @active_scene_id,
            @expanded_node_ids_json, @typography_override_json, @theme_override,
            @timeline_filters_json, @causal_links_json, @lore_history_json,
            @created_at, @updated_at
          )
        `).run({
          id: record.id,
          title: record.bookTitle,
          author: record.authorName,
          genre: record.genre ?? null,
          cover_variant: record.coverVariant,
          total_chapters: record.totalChapters,
          active_scene_id: record.activeSceneId ?? null,
          expanded_node_ids_json: JSON.stringify(expandedNodeIds),
          typography_override_json: null,
          theme_override: null,
          timeline_filters_json: null,
          causal_links_json: '[]',
          lore_history_json: '[]',
          created_at: record.createdAt,
          updated_at: record.updatedAt,
        });

        db.prepare(`
          INSERT INTO parts (id, book_id, title, type, sort_order)
          VALUES (?, ?, ?, ?, ?)
        `).run(partId, bookId, 'Part I', 'part', 0);

        const insertChapter = db.prepare(`
          INSERT INTO chapters (id, part_id, title, chapter_number, sort_order)
          VALUES (?, ?, ?, ?, ?)
        `);
        chapterNodes.forEach((cn, idx) => {
          insertChapter.run(cn.id, partId, cn.title, cn.chapterNumber ?? idx + 1, idx);
        });
      });
      setupTx();

      const insertScene = db.prepare(`
        INSERT INTO scenes (
          id, chapter_id, parent_id, title, chapter_number, sequence_index,
          story_time, time_mode, pov_entity_id, location_entity_id, dateline,
          epigraph, beat_summary, cast_ids_json, content_html, word_count,
          spelling_issues_json
        ) VALUES (
          @id, @chapter_id, @parent_id, @title, @chapter_number, @sequence_index,
          @story_time, @time_mode, @pov_entity_id, @location_entity_id, @dateline,
          @epigraph, @beat_summary, @cast_ids_json, @content_html, @word_count,
          @spelling_issues_json
        )
      `);

      const BATCH_SIZE = 10;
      for (let i = 0; i < totalScenes; i += BATCH_SIZE) {
        const batch = sceneList.slice(i, i + BATCH_SIZE);
        const batchTx = db.transaction(() => {
          for (const sc of batch) {
            insertScene.run({
              id: sc.id,
              chapter_id: sc.parentId,
              parent_id: sc.parentId,
              title: sc.title,
              chapter_number: sc.chapterNumber,
              sequence_index: sc.sequenceIndex,
              story_time:
                sc.storyTime ??
                computeDefaultStoryTime(sc.chapterNumber, sc.sequenceIndex),
              time_mode: 'present',
              pov_entity_id: null,
              location_entity_id: null,
              dateline: '',
              epigraph: null,
              beat_summary: '',
              cast_ids_json: '[]',
              content_html: sc.contentHtml,
              word_count: sc.wordCount,
              spelling_issues_json: '[]',
            });
            syncSceneParagraphs(db, sc.id, sc.contentHtml);
          }
        });
        batchTx();

        const doneCount = Math.min(totalScenes, i + batch.length);
        onProgress?.({
          jobId,
          stage: 'saving',
          percent: Math.min(98, 15 + Math.round((doneCount / Math.max(1, totalScenes)) * 83)),
          message: `Indexed ${doneCount} / ${totalScenes} scenes…`,
          processedBlocks: doneCount,
          totalBlocks: totalScenes,
        });
        if (doneCount < totalScenes) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    } finally {
      db.close();
    }

    const meta = this.readMeta();
    this.writeMeta({
      ...meta,
      initialized: true,
      lastOpenedBookId: record.id,
    });

    onProgress?.({
      jobId,
      stage: 'done',
      percent: 100,
      message: 'Manuscript imported cleanly.',
      processedBlocks: totalScenes,
      totalBlocks: totalScenes,
    });

    return record;
  }

  searchParagraphsFts(
    bookId: string,
    query: string,
    limit = 20
  ): FtsSearchHit[] {
    const clean = query.trim();
    if (!clean) return [];

    return this.withBookDb(bookId, (db) => {
      return db
        .prepare(`
          SELECT
            p.id AS paragraphId,
            p.scene_id AS sceneId,
            p.idx AS idx,
            p.text AS text,
            s.chapter_number AS chapterNumber,
            s.title AS sceneTitle
          FROM paragraphs_fts f
          JOIN paragraphs p ON p.rowid = f.rowid
          JOIN scenes s ON s.id = p.scene_id
          WHERE paragraphs_fts MATCH ?
          ORDER BY bm25(paragraphs_fts)
          LIMIT ?
        `)
        .all(clean, limit) as FtsSearchHit[];
    });
  }

  getParagraphsForScene(bookId: string, sceneId: string): ParagraphRow[] {
    return this.withBookDb(bookId, (db) => {
      return db
        .prepare(
          'SELECT id, scene_id, idx, text, text_hash, analyzed_hash, status FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC'
        )
        .all(sceneId) as ParagraphRow[];
    });
  }

  insertFacts(bookId: string, facts: FactInput[]): void {
    this.withBookDb(bookId, (db) => {
      const stmt = db.prepare(`
        INSERT INTO facts (
          id, entity_id, attribute, value, value_norm, certainty, claimed_by,
          paragraph_id, source_hash, story_time, scope, evidence, status
        ) VALUES (
          @id, @entity_id, @attribute, @value, @value_norm, @certainty, @claimed_by,
          @paragraph_id, @source_hash, @story_time, @scope, @evidence, @status
        )
        ON CONFLICT(id) DO UPDATE SET
          value = excluded.value,
          value_norm = excluded.value_norm,
          status = excluded.status
      `);
      const tx = db.transaction(() => {
        for (const f of facts) {
          stmt.run({
            ...f,
            claimed_by: f.claimed_by ?? null,
            paragraph_id: f.paragraph_id ?? null,
            status: f.status ?? 'active',
          });
        }
      });
      tx();
    });
  }

  placeScene(
    bookId: string,
    sceneId: string,
    mode: SceneTimeMode,
    anchor?: StoryTimeAnchor
  ): StoryTimeOrderItem[] {
    return this.withBookDb(bookId, (db) =>
      placeSceneInDb(db, sceneId, mode, anchor)
    );
  }

  getStoryTimeOrder(bookId: string): StoryTimeOrderItem[] {
    return this.withBookDb(bookId, (db) => getStoryTimeOrderFromDb(db));
  }

  getStateAt(
    bookId: string,
    entityId: string,
    storyTime: number
  ): EntityStateSnapshot {
    const registry = this.registryStore.readConfig();
    return this.withBookDb(bookId, (db) =>
      queryStateAtFromFacts(db, entityId, storyTime, registry)
    );
  }

  getEntityDossier(
    bookId: string,
    entityId: string,
    upToStoryTime: number
  ): EntityDossier | null {
    const registry = this.registryStore.readConfig();
    return this.withBookDb(bookId, (db) =>
      getEntityDossier(db, entityId, upToStoryTime, registry)
    );
  }

  upsertFact(bookId: string, input: UpsertFactInput): UpsertFactResult {
    const registry = this.registryStore.readConfig();
    return this.withBookDb(bookId, (db) => upsertFactInDb(db, input, registry));
  }

  getAttributeRegistry(): AttributeRegistryConfig {
    return this.registryStore.readConfig();
  }

  saveAttributeRegistry(config: AttributeRegistryConfig): AttributeRegistryConfig {
    return this.registryStore.writeConfig(config);
  }

  resetAttributeRegistry(): AttributeRegistryConfig {
    return this.registryStore.resetConfig();
  }

  getSuggestedEntities(bookId: string): SuggestedEntity[] {
    return this.withBookDb(bookId, (db) => getSuggestedEntitiesFromDb(db));
  }

  getEntityReviewBundle(bookId: string): EntityReviewBundle {
    return this.withBookDb(bookId, (db) => getEntityReviewBundleFromDb(db));
  }

  bulkResolveSuggestedEntities(
    bookId: string,
    input: BulkEntityReviewInput
  ): EntityReviewBundle {
    return this.withBookDb(bookId, (db) =>
      bulkResolveSuggestedEntitiesInDb(db, input)
    );
  }

  getBookScanEstimate(
    bookId: string,
    measuredTokensPerSec?: number | null
  ): BookScanEstimate {
    return this.withBookDb(bookId, (db) => {
      const chRows = db
        .prepare(
          `SELECT id AS chapterId, chapter_number AS chapterNumber, title
           FROM chapters
           ORDER BY sort_order ASC, chapter_number ASC`
        )
        .all() as Array<{
        chapterId: string;
        chapterNumber: number;
        title: string;
      }>;

      const paraRows = db
        .prepare(
          `SELECT
             s.chapter_id AS chapterId,
             p.text AS text,
             p.text_hash AS textHash,
             p.analyzed_hash AS analyzedHash
           FROM paragraphs p
           JOIN scenes s ON s.id = p.scene_id`
        )
        .all() as Array<{
        chapterId: string;
        text: string;
        textHash: string;
        analyzedHash: string | null;
      }>;

      const byChapter = new Map<
        string,
        { paragraphCount: number; wordCount: number; pendingParagraphs: number }
      >();
      for (const ch of chRows) {
        byChapter.set(ch.chapterId, {
          paragraphCount: 0,
          wordCount: 0,
          pendingParagraphs: 0,
        });
      }

      for (const p of paraRows) {
        const bucket = byChapter.get(p.chapterId);
        if (!bucket) continue;
        bucket.paragraphCount += 1;
        const words = p.text ? p.text.trim().split(/\s+/).filter(Boolean).length : 0;
        bucket.wordCount += words;
        if (!p.analyzedHash || p.analyzedHash !== p.textHash) {
          bucket.pendingParagraphs += 1;
        }
      }

      const chapters = chRows.map((ch) => {
        const stats = byChapter.get(ch.chapterId)!;
        return {
          chapterNumber: Number(ch.chapterNumber),
          title: ch.title,
          paragraphCount: stats.paragraphCount,
          wordCount: stats.wordCount,
          pendingParagraphs: stats.pendingParagraphs,
        };
      });

      const totalParagraphs = chapters.reduce(
        (acc, c) => acc + c.paragraphCount,
        0
      );
      const pendingParagraphs = chapters.reduce(
        (acc, c) => acc + c.pendingParagraphs,
        0
      );
      const totalWords = chapters.reduce((acc, c) => acc + c.wordCount, 0);

      const tps =
        typeof measuredTokensPerSec === 'number' &&
        Number.isFinite(measuredTokensPerSec) &&
        measuredTokensPerSec > 0
          ? measuredTokensPerSec
          : null;
      const effectiveTps = tps ?? 20;
      const avgWordsPerPara = totalParagraphs > 0 ? totalWords / totalParagraphs : 80;
      const avgPromptTokens = Math.max(80, Math.round(avgWordsPerPara * 1.35)) + 320;
      const quickTokensPerPara = 140 + avgPromptTokens * 0.15;
      const fullTokensPerPara = 290 + avgPromptTokens * 0.18 + 80;

      return {
        bookId,
        totalParagraphs,
        pendingParagraphs,
        totalWords,
        measuredTokensPerSec: tps,
        quickEstimatedSeconds:
          totalParagraphs === 0
            ? 0
            : Math.max(1, Math.round((totalParagraphs * quickTokensPerPara) / effectiveTps)),
        fullEstimatedSeconds:
          totalParagraphs === 0
            ? 0
            : Math.max(1, Math.round((totalParagraphs * fullTokensPerPara) / effectiveTps)),
        chapters: chapters.map(({ chapterNumber, title, paragraphCount, wordCount }) => ({
          chapterNumber,
          title,
          paragraphCount,
          wordCount,
        })),
      };
    });
  }

  confirmSuggestedEntity(bookId: string, entityId: string): SuggestedEntity[] {
    return this.withBookDb(bookId, (db) =>
      confirmSuggestedEntityInDb(db, entityId)
    );
  }

  mergeSuggestedEntity(
    bookId: string,
    suggestedId: string,
    targetEntityId: string
  ): SuggestedEntity[] {
    return this.withBookDb(bookId, (db) =>
      mergeSuggestedEntityInDb(db, suggestedId, targetEntityId)
    );
  }

  ignoreSuggestedEntity(bookId: string, entityId: string): SuggestedEntity[] {
    return this.withBookDb(bookId, (db) =>
      ignoreSuggestedEntityInDb(db, entityId)
    );
  }

  getIssues(bookId: string): CanonConflict[] {
    return this.withBookDb(bookId, (db) => getIssuesFromDb(db));
  }

  queryTimelineEvents(
    bookId: string,
    filter: Partial<TimelineFilterState> = {}
  ): TimelineEventRecord[] {
    return this.withBookDb(bookId, (db) => queryTimelineEventsInDb(db, filter));
  }

  addManualEvent(
    bookId: string,
    input: {
      chapterNumber: number;
      title: string;
      summary: string;
      track?: string;
      sceneId?: string | null;
      paragraphId?: string | null;
      locationId?: string | null;
      participantIds?: string[];
    }
  ): TimelineEventRecord {
    return this.withBookDb(bookId, (db) => createManualEventInDb(db, input));
  }

  updateTimelineEvent(
    bookId: string,
    eventId: string,
    patch: {
      chapterNumber?: number;
      title?: string;
      summary?: string;
      track?: string;
      sceneId?: string | null;
      locationId?: string | null;
      storyTime?: number;
      participantIds?: string[];
    }
  ): TimelineEventRecord | null {
    return this.withBookDb(bookId, (db) => updateEventInDb(db, eventId, patch));
  }

  reorderTimelineEvents(
    bookId: string,
    draggedId: string,
    targetId: string,
    orderMode: TimelineOrderMode = 'story'
  ): TimelineEventRecord[] {
    return this.withBookDb(bookId, (db) =>
      reorderEventsInDb(db, draggedId, targetId, orderMode)
    );
  }

  getDerivedRelationshipGraph(
    bookId: string,
    upToStoryTime: number
  ): DerivedRelationshipGraph {
    const registry = this.registryStore.readConfig();
    return this.withBookDb(bookId, (db) =>
      getDerivedRelationshipGraphInDb(db, upToStoryTime, registry)
    );
  }

  resolveConflict(
    bookId: string,
    conflictId: string,
    resolution: ConflictResolutionAction
  ): CanonConflict[] {
    const registry = this.registryStore.readConfig();
    return this.withBookDb(bookId, (db) =>
      resolveIssueInDb(db, { conflictId, resolution, registry })
    );
  }

  getPrecisionFeedback(bookId: string): BookPrecisionFeedback {
    const defaultThreshold = this.getSettings().contradictionThreshold ?? 0.8;
    return this.withBookDb(bookId, (db) =>
      getPrecisionFeedbackFromDb(db, defaultThreshold)
    );
  }

  getEffectiveContradictionThreshold(bookId: string): number {
    const defaultThreshold = this.getSettings().contradictionThreshold ?? 0.8;
    const feedback = this.getPrecisionFeedback(bookId);
    const total =
      feedback.acceptedCount + feedback.ignoredCount + feedback.intentionalCount;
    return total >= 3 ? feedback.tunedThreshold : defaultThreshold;
  }

  listSeries(): SeriesRecord[] {
    return this.seriesStore.listSeries();
  }

  getSeriesForBook(bookId: string): { series: SeriesRecord; order: number } | null {
    return this.seriesStore.getSeriesForBook(bookId);
  }

  createSeries(input: {
    name: string;
    description?: string;
    bookIds?: string[];
  }): SeriesRecord {
    const series = this.seriesStore.createSeries(input);
    this.syncSeriesMetadataToBooks(series);
    return series;
  }

  updateSeries(
    seriesId: string,
    patch: { name?: string; description?: string; bookIds?: string[] }
  ): SeriesRecord | null {
    const updated = this.seriesStore.updateSeries(seriesId, patch);
    if (updated) {
      this.syncSeriesMetadataToBooks(updated);
    }
    return updated;
  }

  deleteSeries(seriesId: string): boolean {
    const existing = this.seriesStore.getSeriesById(seriesId);
    const ok = this.seriesStore.deleteSeries(seriesId);
    if (ok && existing) {
      for (const bid of existing.bookIds) {
        if (fs.existsSync(this.bookFilePath(bid))) {
          this.withBookDb(bid, (db) => {
            db.prepare(
              'UPDATE books_meta SET series_id = NULL, series_order = 1 WHERE id = ?'
            ).run(bid);
          });
        }
      }
    }
    return ok;
  }

  assignBookToSeries(
    bookId: string,
    seriesId: string | null,
    order?: number
  ): LibraryIndex {
    const prevSeries = this.seriesStore.getSeriesForBook(bookId);
    const updated = this.seriesStore.assignBookToSeries(bookId, seriesId, order);
    if (prevSeries && (!updated || updated.id !== prevSeries.series.id)) {
      if (fs.existsSync(this.bookFilePath(bookId))) {
        this.withBookDb(bookId, (db) => {
          db.prepare(
            'UPDATE books_meta SET series_id = NULL, series_order = 1 WHERE id = ?'
          ).run(bookId);
        });
      }
    }
    if (updated) {
      this.syncSeriesMetadataToBooks(updated);
    }
    return this.listBooks();
  }

  getSeriesSharedCanon(seriesId: string): SeriesSharedCanon | null {
    const series = this.seriesStore.getSeriesById(seriesId);
    if (!series) return null;
    const registry = this.registryStore.readConfig();
    return getSeriesSharedCanonData(
      series,
      (bid) => this.bookFilePath(bid),
      registry
    );
  }

  private syncSeriesMetadataToBooks(series: SeriesRecord): void {
    series.bookIds.forEach((bid, idx) => {
      if (!fs.existsSync(this.bookFilePath(bid))) return;
      this.withBookDb(bid, (db) => {
        db.prepare(
          'UPDATE books_meta SET series_id = ?, series_order = ? WHERE id = ?'
        ).run(series.id, idx + 1, bid);
      });
    });
  }

  updateCanonStateInBook(params: {
    bookId: string;
    entityId: string;
    attribute: string;
    newValue: string;
    fromChapter: number;
    sceneId: string;
    paragraphIndex: number;
  }): CanonConflict[] {
    const registry = this.registryStore.readConfig();
    return this.withBookDb(params.bookId, (db) => {
      const sceneRow = db
        .prepare('SELECT story_time FROM scenes WHERE id = ?')
        .get(params.sceneId) as { story_time: number } | undefined;
      const paraRow = db
        .prepare('SELECT id, text_hash FROM paragraphs WHERE scene_id = ? AND idx = ?')
        .get(params.sceneId, params.paragraphIndex) as
        | { id: string; text_hash: string }
        | undefined;
      upsertFactInDb(
        db,
        {
          entityId: params.entityId,
          attribute: params.attribute,
          value: params.newValue,
          certainty: 'stated',
          claimedBy: null,
          paragraphId: paraRow?.id ?? null,
          sourceHash: paraRow?.text_hash ?? '',
          storyTime: sceneRow?.story_time ?? params.fromChapter * 1000,
          scope: 'current',
          evidence: params.newValue,
          explicitSupersede: true,
        },
        registry
      );
      return getIssuesFromDb(db);
    });
  }

  getSettings(): GlobalSettings {
    this.ensureDirs();
    try {
      const raw = fs.readFileSync(this.settingsPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<GlobalSettings>;
      return {
        theme: parsed.theme || DEFAULT_GLOBAL_SETTINGS.theme,
        contradictionThreshold:
          typeof parsed.contradictionThreshold === 'number'
            ? parsed.contradictionThreshold
            : DEFAULT_GLOBAL_SETTINGS.contradictionThreshold,
        spellGrammar: {
          dictionaryLocale:
            parsed.spellGrammar?.dictionaryLocale === 'en-GB' ? 'en-GB' : 'en-US',
          languageToolEnabled: Boolean(parsed.spellGrammar?.languageToolEnabled),
          allowFragmentsInFiction:
            parsed.spellGrammar?.allowFragmentsInFiction !== undefined
              ? Boolean(parsed.spellGrammar.allowFragmentsInFiction)
              : true,
          languageToolJarPath: parsed.spellGrammar?.languageToolJarPath,
        },
        typography: {
          ...DEFAULT_GLOBAL_SETTINGS.typography,
          ...(parsed.typography || {}),
        },
        analysisMode:
          parsed.analysisMode === 'on-chapter-save' ? 'on-chapter-save' : 'live',
      };
    } catch {
      return DEFAULT_GLOBAL_SETTINGS;
    }
  }

  saveSettings(settings: GlobalSettings): { ok: boolean } {
    this.ensureDirs();
    const tmp = `${this.settingsPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf-8');
    fs.renameSync(tmp, this.settingsPath);
    return { ok: true };
  }
}

export { hashParagraphText };
