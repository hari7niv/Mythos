import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { ChapterEndState } from '../../../src/types/studio';
import { DEFAULT_ATTRIBUTE_REGISTRY, getStateAt } from '../facts';
import type { LLMProvider } from '../providers/types';
import { isEvidenceGrounded } from './extractParagraph';

export const SceneSummaryOutputSchema = z.object({
  summary: z.string().min(1),
  evidence_quotes: z.array(z.string()).default([]),
});

export const ChapterEndStateSchema = z.object({
  who_is_alive: z
    .array(
      z.object({
        entity: z.string().min(1),
        status: z.string().min(1),
      })
    )
    .default([]),
  locations: z
    .array(
      z.object({
        entity: z.string().min(1),
        location: z.string().min(1),
      })
    )
    .default([]),
  secrets_known: z
    .array(
      z.object({
        holder: z.string().min(1),
        secret: z.string().min(1),
      })
    )
    .default([]),
  open_threads: z.array(z.string().min(1)).default([]),
});

export const ChapterSummaryOutputSchema = z.object({
  summary: z.string().min(1),
  end_state: ChapterEndStateSchema,
  evidence_quotes: z.array(z.string()).default([]),
});

export const BookSynopsisOutputSchema = z.object({
  synopsis: z.string().min(1),
});

export interface ChapterSummaryRunResult {
  chapterId: string;
  chapterNumber: number;
  updated: boolean;
  scenesUpdated: number;
  synopsisUpdated: boolean;
  summary: string;
  endState: ChapterEndState;
}

function sha(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

export function computeSceneSourceHash(
  db: Database.Database,
  sceneId: string
): { hash: string; combinedText: string; paragraphs: Array<{ idx: number; text: string }> } {
  const rows = db
    .prepare(
      `SELECT id, idx, text, text_hash FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC`
    )
    .all(sceneId) as Array<{
    id: string;
    idx: number;
    text: string;
    text_hash: string;
  }>;

  if (rows.length === 0) {
    const sc = db
      .prepare('SELECT content_html FROM scenes WHERE id = ?')
      .get(sceneId) as { content_html: string } | undefined;
    const plain = (sc?.content_html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return {
      hash: sha(plain),
      combinedText: plain,
      paragraphs: plain ? [{ idx: 1, text: plain }] : [],
    };
  }

  const sig = rows.map((r) => `${r.id}:${r.text_hash}`).join('|');
  const combinedText = rows.map((r) => `[¶${r.idx}] ${r.text}`).join('\n');
  return {
    hash: sha(sig),
    combinedText,
    paragraphs: rows.map((r) => ({ idx: r.idx, text: r.text })),
  };
}

export function computeChapterSourceHash(
  db: Database.Database,
  chapterId: string
): string {
  const scenes = db
    .prepare(
      `SELECT id, story_time FROM scenes WHERE chapter_id = ? OR parent_id = ? ORDER BY sequence_index ASC`
    )
    .all(chapterId, chapterId) as Array<{ id: string; story_time: number }>;

  const parts: string[] = [];
  for (const sc of scenes) {
    const scHash = computeSceneSourceHash(db, sc.id).hash;
    parts.push(`${sc.id}:${sc.story_time}:${scHash}`);
  }
  return sha(parts.join('||'));
}

export async function generateChapterAndBookSummaries(params: {
  db: Database.Database;
  provider: LLMProvider;
  model?: string;
  chapterId: string;
  force?: boolean;
  signal?: AbortSignal;
}): Promise<ChapterSummaryRunResult | null> {
  const { db, provider, model, chapterId } = params;

  const chRow = db
    .prepare('SELECT id, title, chapter_number FROM chapters WHERE id = ?')
    .get(chapterId) as
    | { id: string; title: string; chapter_number: number }
    | undefined;
  if (!chRow) return null;

  const sceneRows = db
    .prepare(
      `SELECT id, title, story_time, chapter_number, sequence_index
       FROM scenes
       WHERE chapter_id = ? OR parent_id = ?
       ORDER BY sequence_index ASC`
    )
    .all(chapterId, chapterId) as Array<{
    id: string;
    title: string;
    story_time: number;
    chapter_number: number;
    sequence_index: number;
  }>;

  if (sceneRows.length === 0) return null;

  const currentChapterHash = computeChapterSourceHash(db, chapterId);
  const existingChapter = db
    .prepare(
      'SELECT summary, end_state_json, source_hash FROM chapter_summaries WHERE chapter_id = ?'
    )
    .get(chapterId) as
    | { summary: string; end_state_json: string; source_hash: string }
    | undefined;

  if (
    !params.force &&
    existingChapter &&
    existingChapter.source_hash === currentChapterHash &&
    existingChapter.summary
  ) {
    let parsedState: ChapterEndState = {
      who_is_alive: [],
      locations: [],
      secrets_known: [],
      open_threads: [],
    };
    try {
      parsedState = ChapterEndStateSchema.parse(
        JSON.parse(existingChapter.end_state_json || '{}')
      );
    } catch {
      // Fallback empty
    }
    return {
      chapterId,
      chapterNumber: chRow.chapter_number,
      updated: false,
      scenesUpdated: 0,
      synopsisUpdated: false,
      summary: existingChapter.summary,
      endState: parsedState,
    };
  }

  // Layer 2: Update any stale scene_summaries inside this chapter
  let scenesUpdated = 0;
  const sceneSummaryList: Array<{ sceneId: string; title: string; summary: string }> = [];
  const allChapterTextParts: string[] = [];

  for (const sc of sceneRows) {
    const { hash, combinedText } = computeSceneSourceHash(db, sc.id);
    if (combinedText) allChapterTextParts.push(combinedText);

    const existingSceneSum = db
      .prepare('SELECT summary, source_hash FROM scene_summaries WHERE scene_id = ?')
      .get(sc.id) as { summary: string; source_hash: string } | undefined;

    if (
      !params.force &&
      existingSceneSum &&
      existingSceneSum.source_hash === hash &&
      existingSceneSum.summary
    ) {
      sceneSummaryList.push({
        sceneId: sc.id,
        title: sc.title,
        summary: existingSceneSum.summary,
      });
      continue;
    }

    if (!combinedText) continue;

    const sceneOut = await provider.generateJSON(
      SceneSummaryOutputSchema,
      [
        {
          role: 'system',
          content:
            'Summarize the fiction scene factually in 1-3 concise sentences based ONLY on the provided text. Return JSON { summary, evidence_quotes } where each quote is copied verbatim.',
        },
        {
          role: 'user',
          content: `SCENE: Ch. ${sc.chapter_number} "${sc.title}"\n\n${combinedText.slice(0, 6000)}`,
        },
      ],
      { model, temperature: 0.1, signal: params.signal }
    );

    if (sceneOut) {
      // Grounding check on quotes (keep verified quotes)
      sceneOut.evidence_quotes = sceneOut.evidence_quotes.filter((q) =>
        isEvidenceGrounded(combinedText, q)
      );
      db.prepare(
        `INSERT INTO scene_summaries (scene_id, summary, source_hash, updated_at)
         VALUES (@scene_id, @summary, @source_hash, @updated_at)
         ON CONFLICT(scene_id) DO UPDATE SET
           summary = excluded.summary,
           source_hash = excluded.source_hash,
           updated_at = excluded.updated_at`
      ).run({
        scene_id: sc.id,
        summary: sceneOut.summary.trim(),
        source_hash: hash,
        updated_at: new Date().toISOString(),
      });
      scenesUpdated += 1;
      sceneSummaryList.push({
        sceneId: sc.id,
        title: sc.title,
        summary: sceneOut.summary.trim(),
      });
    } else if (existingSceneSum?.summary) {
      sceneSummaryList.push({
        sceneId: sc.id,
        title: sc.title,
        summary: existingSceneSum.summary,
      });
    }
  }

  // Deterministic character state snapshot as of max story_time of this chapter
  const maxStoryTime = sceneRows.reduce(
    (m, s) => Math.max(m, s.story_time),
    chRow.chapter_number * 1000
  );
  const confirmedChars = db
    .prepare(
      `SELECT id, name FROM entities WHERE category = 'character' AND status = 'confirmed'`
    )
    .all() as Array<{ id: string; name: string }>;

  const factSnapshotLines: string[] = [];
  const detAlive: Array<{ entity: string; status: string }> = [];
  const detLocs: Array<{ entity: string; location: string }> = [];

  for (const ch of confirmedChars) {
    const snap = getStateAt(db, ch.id, maxStoryTime, DEFAULT_ATTRIBUTE_REGISTRY);
    const st = snap.attributes['status']?.value;
    const loc = snap.attributes['location']?.value;
    if (st) detAlive.push({ entity: ch.name, status: st });
    if (loc) detLocs.push({ entity: ch.name, location: loc });
    if (snap.facts.length > 0) {
      factSnapshotLines.push(
        `- ${ch.name}: ${snap.facts.map((f) => `${f.attribute}=${f.value}`).join('; ')}`
      );
    }
  }

  const chapterCombinedText = allChapterTextParts.join('\n');
  const chOut = await provider.generateJSON(
    ChapterSummaryOutputSchema,
    [
      {
        role: 'system',
        content: [
          'Summarize this chapter and extract its canonical end_state_json.',
          'Output strictly JSON: { summary, end_state: { who_is_alive: [{entity, status}], locations: [{entity, location}], secrets_known: [{holder, secret}], open_threads: [string] }, evidence_quotes: [string] }.',
          'Ground everything in the provided scene summaries, extracted facts, and chapter text.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `CHAPTER ${chRow.chapter_number}: ${chRow.title}`,
          sceneSummaryList.length > 0
            ? `SCENE SUMMARIES:\n${sceneSummaryList
                .map((s) => `- ${s.title}: ${s.summary}`)
                .join('\n')}`
            : '',
          factSnapshotLines.length > 0
            ? `KNOWN CANON FACTS AT END OF CHAPTER:\n${factSnapshotLines.join('\n')}`
            : '',
          chapterCombinedText
            ? `CHAPTER EXCERPTS:\n${chapterCombinedText.slice(0, 5000)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
    { model, temperature: 0.1, signal: params.signal }
  );

  if (!chOut) return null;

  // Grounding check on quotes
  if (chapterCombinedText) {
    chOut.evidence_quotes = chOut.evidence_quotes.filter((q) =>
      isEvidenceGrounded(chapterCombinedText, q)
    );
  }

  // Ensure deterministic SQLite status/location facts are preserved in end_state
  const mergedEndState: ChapterEndState = {
    who_is_alive:
      chOut.end_state.who_is_alive.length > 0
        ? chOut.end_state.who_is_alive
        : detAlive,
    locations:
      chOut.end_state.locations.length > 0
        ? chOut.end_state.locations
        : detLocs,
    secrets_known: chOut.end_state.secrets_known,
    open_threads: chOut.end_state.open_threads,
  };

  db.prepare(
    `INSERT INTO chapter_summaries (
      chapter_id, summary, end_state_json, updated_at, source_hash, chapter_number, max_story_time
    ) VALUES (
      @chapter_id, @summary, @end_state_json, @updated_at, @source_hash, @chapter_number, @max_story_time
    )
    ON CONFLICT(chapter_id) DO UPDATE SET
      summary = excluded.summary,
      end_state_json = excluded.end_state_json,
      updated_at = excluded.updated_at,
      source_hash = excluded.source_hash,
      chapter_number = excluded.chapter_number,
      max_story_time = excluded.max_story_time`
  ).run({
    chapter_id: chapterId,
    summary: chOut.summary.trim(),
    end_state_json: JSON.stringify(mergedEndState),
    updated_at: new Date().toISOString(),
    source_hash: currentChapterHash,
    chapter_number: chRow.chapter_number,
    max_story_time: maxStoryTime,
  });

  // Layer 4: Update book-level synopsis from chapter summaries when changed
  const synopsisUpdated = await updateBookSynopsisIfChanged({
    db,
    provider,
    model,
    force: params.force,
    signal: params.signal,
  });

  return {
    chapterId,
    chapterNumber: chRow.chapter_number,
    updated: true,
    scenesUpdated,
    synopsisUpdated,
    summary: chOut.summary.trim(),
    endState: mergedEndState,
  };
}

export async function updateBookSynopsisIfChanged(params: {
  db: Database.Database;
  provider: LLMProvider;
  model?: string;
  force?: boolean;
  signal?: AbortSignal;
}): Promise<boolean> {
  const { db, provider, model } = params;
  const rows = db
    .prepare(
      `SELECT chapter_id, chapter_number, summary, source_hash
       FROM chapter_summaries
       ORDER BY max_story_time ASC, chapter_number ASC`
    )
    .all() as Array<{
    chapter_id: string;
    chapter_number: number;
    summary: string;
    source_hash: string;
  }>;

  if (rows.length === 0) return false;
  const combinedHash = sha(
    rows.map((r) => `${r.chapter_id}:${r.source_hash}:${r.summary}`).join('|')
  );

  const meta = db
    .prepare('SELECT id, title, synopsis_hash FROM books_meta LIMIT 1')
    .get() as
    | { id: string; title: string; synopsis_hash: string }
    | undefined;
  if (!meta) return false;
  if (!params.force && meta.synopsis_hash === combinedHash) return false;

  const out = await provider.generateJSON(
    BookSynopsisOutputSchema,
    [
      {
        role: 'system',
        content:
          'Synthesize a concise book-level synopsis strictly from the chapter summaries provided. Output JSON { synopsis }.',
      },
      {
        role: 'user',
        content: `BOOK: ${meta.title}\n\nCHAPTER SUMMARIES (STORY ORDER):\n${rows
          .map((r) => `Ch. ${r.chapter_number}: ${r.summary}`)
          .join('\n')}`,
      },
    ],
    { model, temperature: 0.1, signal: params.signal }
  );

  if (!out) return false;

  db.prepare(
    `UPDATE books_meta
     SET synopsis = ?, synopsis_hash = ?, synopsis_updated_at = ?
     WHERE id = ?`
  ).run(out.synopsis.trim(), combinedHash, new Date().toISOString(), meta.id);

  return true;
}

/**
 * Formats previous chapters' summary & end_state_json in story_time order
 * strictly excluding full prose text, for Step 5 contextPack injection.
 */
export function getPreviousChaptersEndStateLines(
  db: Database.Database,
  currentStoryTime: number,
  currentChapterId?: string | null
): string[] {
  const rows = db
    .prepare(
      `SELECT cs.chapter_id, cs.chapter_number, cs.summary, cs.end_state_json, cs.max_story_time,
              c.title AS chapter_title
       FROM chapter_summaries cs
       JOIN chapters c ON c.id = cs.chapter_id
       WHERE cs.max_story_time < ?
         AND (? IS NULL OR cs.chapter_id != ?)
       ORDER BY cs.max_story_time ASC, cs.chapter_number ASC`
    )
    .all(currentStoryTime, currentChapterId ?? null, currentChapterId ?? null) as Array<{
    chapter_id: string;
    chapter_number: number;
    summary: string;
    end_state_json: string;
    max_story_time: number;
    chapter_title: string;
  }>;

  const lines: string[] = [];
  for (const row of rows) {
    let endState: Partial<ChapterEndState> = {};
    try {
      endState = JSON.parse(row.end_state_json || '{}');
    } catch {
      endState = {};
    }

    const parts: string[] = [];
    if (row.summary) parts.push(`Summary: ${row.summary}`);
    if (endState.who_is_alive && endState.who_is_alive.length > 0) {
      parts.push(
        `Status: ${endState.who_is_alive.map((w) => `${w.entity}=${w.status}`).join(', ')}`
      );
    }
    if (endState.locations && endState.locations.length > 0) {
      parts.push(
        `Locations: ${endState.locations.map((l) => `${l.entity}@${l.location}`).join(', ')}`
      );
    }
    if (endState.secrets_known && endState.secrets_known.length > 0) {
      parts.push(
        `Secrets: ${endState.secrets_known.map((s) => `${s.holder} knows "${s.secret}"`).join('; ')}`
      );
    }
    if (endState.open_threads && endState.open_threads.length > 0) {
      parts.push(`Threads: ${endState.open_threads.join('; ')}`);
    }

    if (parts.length > 0) {
      lines.push(
        `- Ch. ${row.chapter_number} (${row.chapter_title}): ${parts.join(' | ')}`
      );
    }
  }

  return lines;
}
