import type Database from 'better-sqlite3';
import { getStateAtFromDb } from '../db/storyTime';
import { getPreviousChaptersEndStateLines } from './summaries';

export interface ContextPack {
  sceneMeta: {
    sceneId: string;
    title: string;
    chapterNumber: number;
    storyTime: number;
    timeMode: string;
    povName: string | null;
    locationName: string | null;
  };
  chapterSummary: string | null;
  previousChapterEndStates: string[];
  previousParagraphs: Array<{ idx: number; text: string }>;
  entityRoster: Array<{
    id: string;
    name: string;
    category: string;
    aliases: string[];
  }>;
  knownFactsSnapshot: Array<{
    entityId: string;
    entityName: string;
    facts: Array<{ attribute: string; value: string; certainty: string }>;
  }>;
  promptText: string;
  estimatedTokens: number;
}

const MAX_TOKENS_BUDGET = 2500;
const CHARS_PER_TOKEN = 4;
const MAX_CHARS_BUDGET = MAX_TOKENS_BUDGET * CHARS_PER_TOKEN; // 10,000 chars

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Builds a bounded (< ~2,500 tokens) context pack for extracting structured facts,
 * events, relationships, and state changes from a single target paragraph.
 */
export function buildExtractionContextPack(
  db: Database.Database,
  sceneId: string,
  paragraphIdx: number,
  paragraphText: string
): ContextPack {
  const sceneRow = db
    .prepare(
      `SELECT id, chapter_id, title, chapter_number, story_time, time_mode,
              pov_entity_id, location_entity_id, cast_ids_json
       FROM scenes WHERE id = ?`
    )
    .get(sceneId) as
    | {
        id: string;
        chapter_id: string | null;
        title: string;
        chapter_number: number;
        story_time: number;
        time_mode: string;
        pov_entity_id: string | null;
        location_entity_id: string | null;
        cast_ids_json: string;
      }
    | undefined;

  const prevRows = db
    .prepare(
      `SELECT idx, text FROM paragraphs
       WHERE scene_id = ? AND idx < ?
       ORDER BY idx DESC LIMIT 3`
    )
    .all(sceneId, paragraphIdx) as Array<{ idx: number; text: string }>;
  const previousParagraphs = [...prevRows].reverse();

  const entityRows = db
    .prepare(
      `SELECT id, name, category FROM entities WHERE status != 'ignored' ORDER BY name ASC`
    )
    .all() as Array<{ id: string; name: string; category: string }>;

  const aliasRows = db
    .prepare('SELECT entity_id, alias FROM aliases')
    .all() as Array<{ entity_id: string; alias: string }>;

  const aliasesByEntity = new Map<string, string[]>();
  for (const a of aliasRows) {
    const list = aliasesByEntity.get(a.entity_id) || [];
    list.push(a.alias);
    aliasesByEntity.set(a.entity_id, list);
  }

  const entityRoster = entityRows.map((e) => ({
    id: e.id,
    name: e.name,
    category: e.category,
    aliases: aliasesByEntity.get(e.id) || [],
  }));

  const entityNameById = new Map(entityRows.map((e) => [e.id, e.name]));

  const povName = sceneRow?.pov_entity_id
    ? entityNameById.get(sceneRow.pov_entity_id) ?? sceneRow.pov_entity_id
    : null;
  const locationName = sceneRow?.location_entity_id
    ? entityNameById.get(sceneRow.location_entity_id) ?? sceneRow.location_entity_id
    : null;

  let chapterSummary: string | null = null;
  if (sceneRow?.chapter_id) {
    const sumRow = db
      .prepare('SELECT summary FROM chapter_summaries WHERE chapter_id = ?')
      .get(sceneRow.chapter_id) as { summary: string } | undefined;
    if (sumRow?.summary) {
      chapterSummary = sumRow.summary;
    }
  }

  // Determine entities mentioned in this scene (cast + POV + location + text mentions)
  const mentionedIds = new Set<string>();
  if (sceneRow?.pov_entity_id) mentionedIds.add(sceneRow.pov_entity_id);
  if (sceneRow?.location_entity_id) mentionedIds.add(sceneRow.location_entity_id);
  if (sceneRow?.cast_ids_json) {
    try {
      const cast = JSON.parse(sceneRow.cast_ids_json) as string[];
      cast.forEach((id) => mentionedIds.add(id));
    } catch {
      // Ignore invalid JSON
    }
  }

  const combinedTextLower = [
    paragraphText,
    ...previousParagraphs.map((p) => p.text),
  ]
    .join(' ')
    .toLowerCase();

  for (const ent of entityRoster) {
    if (combinedTextLower.includes(ent.name.toLowerCase())) {
      mentionedIds.add(ent.id);
      continue;
    }
    if (ent.aliases.some((al) => combinedTextLower.includes(al.toLowerCase()))) {
      mentionedIds.add(ent.id);
    }
  }

  const storyTime = sceneRow?.story_time ?? 1000;
  const previousChapterEndStates = getPreviousChaptersEndStateLines(
    db,
    storyTime,
    sceneRow?.chapter_id
  );
  const knownFactsSnapshot: ContextPack['knownFactsSnapshot'] = [];
  for (const entId of mentionedIds) {
    const entName = entityNameById.get(entId);
    if (!entName) continue;
    const snap = getStateAtFromDb(db, entId, storyTime);
    const activeFacts = snap.facts;
    if (activeFacts.length > 0) {
      knownFactsSnapshot.push({
        entityId: entId,
        entityName: entName,
        facts: activeFacts.slice(0, 8).map((f) => ({
          attribute: f.attribute,
          value: f.value,
          certainty: f.certainty,
        })),
      });
    }
  }

  const sceneMeta = {
    sceneId,
    title: sceneRow?.title || 'Untitled Scene',
    chapterNumber: sceneRow?.chapter_number ?? 1,
    storyTime,
    timeMode: sceneRow?.time_mode || 'present',
    povName,
    locationName,
  };

  // Assemble compact prompt text strictly within ~2,500 tokens (10,000 chars)
  const sections: string[] = [
    `SCENE: Ch. ${sceneMeta.chapterNumber} "${sceneMeta.title}" | time_mode=${sceneMeta.timeMode} | story_time=${sceneMeta.storyTime}${
      povName ? ` | POV=${povName}` : ''
    }${locationName ? ` | Location=${locationName}` : ''}`,
  ];

  if (previousChapterEndStates.length > 0) {
    sections.push(
      `PREVIOUS CHAPTERS END STATES (STORY ORDER):\n${previousChapterEndStates
        .slice(-5)
        .join('\n')
        .slice(0, 1400)}`
    );
  }

  if (chapterSummary) {
    sections.push(`CHAPTER SUMMARY SO FAR: ${chapterSummary.slice(0, 600)}`);
  }

  if (entityRoster.length > 0) {
    const rosterLines = entityRoster
      .slice(0, 30)
      .map(
        (e) =>
          `- ${e.id}: ${e.name} (${e.category})${
            e.aliases.length > 0 ? ` [aliases: ${e.aliases.join(', ')}]` : ''
          }`
      )
      .join('\n');
    sections.push(`ENTITY ROSTER:\n${rosterLines}`);
  }

  if (knownFactsSnapshot.length > 0) {
    const factLines = knownFactsSnapshot
      .slice(0, 12)
      .map(
        (s) =>
          `- ${s.entityName} (${s.entityId}): ${s.facts
            .map((f) => `${f.attribute}=${f.value} (${f.certainty})`)
            .join('; ')}`
      )
      .join('\n');
    sections.push(`KNOWN FACTS AS OF STORY_TIME ${storyTime}:\n${factLines}`);
  }

  if (previousParagraphs.length > 0) {
    const prevText = previousParagraphs
      .map((p) => `[¶${p.idx}] ${p.text.slice(0, 600)}`)
      .join('\n');
    sections.push(`PREVIOUS PARAGRAPHS:\n${prevText}`);
  }

  sections.push(`TARGET PARAGRAPH [¶${paragraphIdx}]:\n${paragraphText}`);

  let promptText = sections.join('\n\n');
  if (promptText.length > MAX_CHARS_BUDGET) {
    // Trim previous paragraphs / facts first while preserving target paragraph verbatim
    const targetSection = `TARGET PARAGRAPH [¶${paragraphIdx}]:\n${paragraphText}`;
    const remainingBudget = Math.max(500, MAX_CHARS_BUDGET - targetSection.length - 4);
    const prefix = sections.slice(0, -1).join('\n\n').slice(0, remainingBudget);
    promptText = `${prefix}\n\n${targetSection}`;
  }

  return {
    sceneMeta,
    chapterSummary,
    previousChapterEndStates,
    previousParagraphs,
    entityRoster,
    knownFactsSnapshot,
    promptText,
    estimatedTokens: estimateTokens(promptText),
  };
}
