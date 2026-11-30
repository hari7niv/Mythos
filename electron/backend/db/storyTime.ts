import type Database from 'better-sqlite3';
import type {
  AttributeRegistryConfig,
  EntityStateSnapshot,
  SceneTimeMode,
  StoryTimeAnchor,
  StoryTimeOrderItem,
} from '../../../src/types/studio';
import { DEFAULT_ATTRIBUTE_REGISTRY, getStateAt } from '../facts';

const MIN_STORY_TIME_GAP = 1e-4;
const RENORMALIZE_STEP = 1000;

interface SceneTimeRow {
  id: string;
  title: string;
  chapter_number: number;
  sequence_index: number;
  story_time: number;
  time_mode: SceneTimeMode;
}

export function computeDefaultStoryTime(
  chapterNumber: number,
  sequenceIndex: number
): number {
  return chapterNumber * 1000 + sequenceIndex;
}

export function getStoryTimeOrderFromDb(
  db: Database.Database
): StoryTimeOrderItem[] {
  const rows = db
    .prepare(
      `SELECT id, title, chapter_number, sequence_index, story_time, time_mode
       FROM scenes
       ORDER BY story_time ASC, sequence_index ASC`
    )
    .all() as SceneTimeRow[];

  return rows.map((r) => ({
    sceneId: r.id,
    title: r.title,
    chapterNumber: r.chapter_number,
    sequenceIndex: r.sequence_index,
    storyTime: r.story_time,
    timeMode: r.time_mode || 'present',
  }));
}

function renormalizeStoryTimesTx(
  db: Database.Database,
  orderedOthers: SceneTimeRow[]
): void {
  const updateScene = db.prepare('UPDATE scenes SET story_time = ? WHERE id = ?');
  const updateEvents = db.prepare('UPDATE events SET story_time = ? WHERE scene_id = ?');
  const updateFacts = db.prepare(
    `UPDATE facts SET story_time = ?
     WHERE paragraph_id IN (SELECT id FROM paragraphs WHERE scene_id = ?)`
  );

  orderedOthers.forEach((row, idx) => {
    const normalized = (idx + 1) * RENORMALIZE_STEP;
    row.story_time = normalized;
    updateScene.run(normalized, row.id);
    updateEvents.run(normalized, row.id);
    updateFacts.run(normalized, row.id);
  });
}

function computeAnchoredStoryTime(
  db: Database.Database,
  others: SceneTimeRow[],
  anchor: StoryTimeAnchor
): number {
  if (others.length === 0) {
    return RENORMALIZE_STEP;
  }

  const findIndex = (id: string) => others.findIndex((s) => s.id === id);

  if ('before' in anchor) {
    const idx = findIndex(anchor.before);
    if (idx === -1) return others[0].story_time - RENORMALIZE_STEP;
    if (idx === 0) return others[0].story_time - RENORMALIZE_STEP;

    let lower = others[idx - 1].story_time;
    let upper = others[idx].story_time;
    if (upper - lower < MIN_STORY_TIME_GAP) {
      renormalizeStoryTimesTx(db, others);
      lower = others[idx - 1].story_time;
      upper = others[idx].story_time;
    }
    return (lower + upper) / 2;
  }

  if ('after' in anchor) {
    const idx = findIndex(anchor.after);
    if (idx === -1) return others[others.length - 1].story_time + RENORMALIZE_STEP;
    if (idx === others.length - 1) {
      return others[others.length - 1].story_time + RENORMALIZE_STEP;
    }

    let lower = others[idx].story_time;
    let upper = others[idx + 1].story_time;
    if (upper - lower < MIN_STORY_TIME_GAP) {
      renormalizeStoryTimesTx(db, others);
      lower = others[idx].story_time;
      upper = others[idx + 1].story_time;
    }
    return (lower + upper) / 2;
  }

  // { between: [a, b] }
  const [aId, bId] = anchor.between;
  const idxA = findIndex(aId);
  const idxB = findIndex(bId);
  if (idxA === -1 && idxB === -1) return others[others.length - 1].story_time + RENORMALIZE_STEP;
  if (idxA === -1) return computeAnchoredStoryTime(db, others, { after: bId });
  if (idxB === -1) return computeAnchoredStoryTime(db, others, { after: aId });

  const lowIdx = Math.min(idxA, idxB);
  const highIdx = Math.max(idxA, idxB);
  let lower = others[lowIdx].story_time;
  let upper = others[highIdx].story_time;

  if (upper - lower < MIN_STORY_TIME_GAP) {
    renormalizeStoryTimesTx(db, others);
    lower = others[lowIdx].story_time;
    upper = others[highIdx].story_time;
  }
  return (lower + upper) / 2;
}

export function placeSceneInDb(
  db: Database.Database,
  sceneId: string,
  mode: SceneTimeMode,
  anchor?: StoryTimeAnchor
): StoryTimeOrderItem[] {
  const tx = db.transaction(() => {
    const allScenes = db
      .prepare(
        `SELECT id, title, chapter_number, sequence_index, story_time, time_mode
         FROM scenes
         ORDER BY story_time ASC, sequence_index ASC`
      )
      .all() as SceneTimeRow[];

    const target = allScenes.find((s) => s.id === sceneId);
    if (!target) return;

    let nextStoryTime: number;
    if (mode === 'present' && !anchor) {
      nextStoryTime = computeDefaultStoryTime(
        target.chapter_number,
        target.sequence_index
      );
    } else if (anchor) {
      const others = allScenes.filter((s) => s.id !== sceneId);
      nextStoryTime = computeAnchoredStoryTime(db, others, anchor);
    } else {
      nextStoryTime = target.story_time;
    }

    db.prepare('UPDATE scenes SET story_time = ?, time_mode = ? WHERE id = ?').run(
      nextStoryTime,
      mode,
      sceneId
    );
    db.prepare('UPDATE events SET story_time = ? WHERE scene_id = ?').run(
      nextStoryTime,
      sceneId
    );
    db.prepare(
      `UPDATE facts SET story_time = ?
       WHERE paragraph_id IN (SELECT id FROM paragraphs WHERE scene_id = ?)`
    ).run(nextStoryTime, sceneId);
  });

  tx();
  return getStoryTimeOrderFromDb(db);
}

export function getStateAtFromDb(
  db: Database.Database,
  entityId: string,
  storyTime: number,
  registry: AttributeRegistryConfig = DEFAULT_ATTRIBUTE_REGISTRY
): EntityStateSnapshot {
  return getStateAt(db, entityId, storyTime, registry);
}
