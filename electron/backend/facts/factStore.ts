import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type {
  AttributeRegistryConfig,
  DossierAppearanceItem,
  DossierClaimItem,
  DossierFactItem,
  DossierRelationshipItem,
  EntityCategory,
  EntityDossier,
  EntityStateFact,
  EntityStateSnapshot,
  FactCertainty,
  FactScope,
  FactStatus,
  SceneTimeMode,
  UpsertFactInput,
} from '../../../src/types/studio';
import {
  DEFAULT_ATTRIBUTE_REGISTRY,
  normalizeValue,
  resolveAttributeDefinition,
  resolveCanonicalAttributeKey,
} from './attributeRegistry';

function cleanWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isCanonFact(
  certainty: string,
  claimedBy: string | null | undefined
): boolean {
  return (certainty === 'stated' || certainty === 'implied') && !claimedBy;
}

interface RawFactRow {
  rowid: number;
  id: string;
  entity_id: string;
  attribute: string;
  value: string;
  value_norm: string;
  certainty: FactCertainty;
  claimed_by: string | null;
  paragraph_id: string | null;
  source_hash: string;
  story_time: number;
  scope: FactScope;
  evidence: string;
  status: FactStatus;
}

export interface UpsertFactResult {
  id: string;
  canonicalAttribute: string;
  valueNorm: string;
  status: FactStatus;
  supersededIds: string[];
}

export function upsertFact(
  db: Database.Database,
  input: UpsertFactInput,
  registry: AttributeRegistryConfig = DEFAULT_ATTRIBUTE_REGISTRY
): UpsertFactResult {
  const exec = (): UpsertFactResult => {
    const def = resolveAttributeDefinition(registry, input.attribute);
    const kind = def?.kind ?? 'state';
    const cardinality = def?.cardinality ?? 'single';
    const canonicalKey = resolveCanonicalAttributeKey(registry, input.attribute);
    const terminalSet = new Set(
      (def?.terminalValues ?? []).map((t) => t.toLowerCase())
    );

    const attrStored = cleanWhitespace(input.attribute) || canonicalKey;
    const valStored = cleanWhitespace(input.value);
    const valNorm = normalizeValue(attrStored, valStored, registry);
    const claimedBy = input.claimedBy ?? null;
    const canon = isCanonFact(input.certainty, claimedBy);
    const scope: FactScope =
      input.scope ?? (kind === 'trait' ? 'permanent' : 'current');
    const factId = input.id || `fact_${crypto.randomUUID().slice(0, 10)}`;
    const sourceHash = input.sourceHash || '';
    const evidence = cleanWhitespace(input.evidence);

    let newStatus: FactStatus = 'active';
    const supersededIds: string[] = [];

    if (canon) {
      const existingAll = db
        .prepare(
          `SELECT rowid, id, entity_id, attribute, value, value_norm, certainty, claimed_by,
                  paragraph_id, source_hash, story_time, scope, evidence, status
           FROM facts
           WHERE entity_id = ?
             AND certainty IN ('stated', 'implied')
             AND claimed_by IS NULL
           ORDER BY story_time ASC, rowid ASC`
        )
        .all(input.entityId) as RawFactRow[];

      const sameAttrRows = existingAll.filter(
        (r) =>
          r.id !== factId &&
          resolveCanonicalAttributeKey(registry, r.attribute) === canonicalKey
      );

      if (
        cardinality === 'single' &&
        (kind === 'state' || kind === 'mutable' || input.explicitSupersede)
      ) {
        const earlierTerminal = sameAttrRows.find(
          (r) =>
            r.status === 'active' &&
            r.story_time < input.storyTime &&
            terminalSet.has(r.value_norm) &&
            r.value_norm !== valNorm
        );

        if (earlierTerminal) {
          // Terminal state (e.g., dead) cannot be silently superseded by later events
          newStatus = 'active';
        } else {
          const laterTerminalConflict = sameAttrRows.some(
            (r) =>
              r.status === 'active' &&
              r.story_time > input.storyTime &&
              terminalSet.has(valNorm) &&
              r.value_norm !== valNorm
          );

          if (laterTerminalConflict) {
            // Terminal value inserted in a flashback while later alive state exists -> keep both active for checks
            newStatus = 'active';
          } else {
            const hasLaterSameAttr = sameAttrRows.some(
              (r) => r.story_time > input.storyTime
            );

            for (const r of sameAttrRows) {
              if (r.story_time <= input.storyTime && r.status === 'active') {
                // Do not supersede an earlier terminal fact with a different value
                if (
                  r.story_time < input.storyTime &&
                  terminalSet.has(r.value_norm) &&
                  r.value_norm !== valNorm
                ) {
                  continue;
                }
                supersededIds.push(r.id);
              }
            }

            if (hasLaterSameAttr) {
              newStatus = 'superseded';
            }
          }
        }
      } else if (cardinality === 'multi') {
        const sameValueRows = sameAttrRows.filter(
          (r) => r.value_norm === valNorm
        );
        if (kind !== 'trait' || input.explicitSupersede) {
          const hasLaterSameVal = sameValueRows.some(
            (r) => r.story_time > input.storyTime
          );
          for (const r of sameValueRows) {
            if (r.story_time <= input.storyTime && r.status === 'active') {
              supersededIds.push(r.id);
            }
          }
          if (hasLaterSameVal) {
            newStatus = 'superseded';
          }
        }
      }
      // Permanent single traits without explicitSupersede remain active so contradictions remain visible
    }

    if (supersededIds.length > 0) {
      const markSuperseded = db.prepare(
        `UPDATE facts SET status = 'superseded' WHERE id = ?`
      );
      for (const sid of supersededIds) {
        markSuperseded.run(sid);
      }
    }

    db.prepare(
      `INSERT INTO facts (
        id, entity_id, attribute, value, value_norm, certainty, claimed_by,
        paragraph_id, source_hash, story_time, scope, evidence, status
      ) VALUES (
        @id, @entity_id, @attribute, @value, @value_norm, @certainty, @claimed_by,
        @paragraph_id, @source_hash, @story_time, @scope, @evidence, @status
      )
      ON CONFLICT(id) DO UPDATE SET
        attribute = excluded.attribute,
        value = excluded.value,
        value_norm = excluded.value_norm,
        certainty = excluded.certainty,
        claimed_by = excluded.claimed_by,
        paragraph_id = excluded.paragraph_id,
        source_hash = excluded.source_hash,
        story_time = excluded.story_time,
        scope = excluded.scope,
        evidence = excluded.evidence,
        status = excluded.status`
    ).run({
      id: factId,
      entity_id: input.entityId,
      attribute: attrStored,
      value: valStored,
      value_norm: valNorm,
      certainty: input.certainty,
      claimed_by: claimedBy,
      paragraph_id: input.paragraphId ?? null,
      source_hash: sourceHash,
      story_time: input.storyTime,
      scope,
      evidence,
      status: newStatus,
    });

    return {
      id: factId,
      canonicalAttribute: canonicalKey,
      valueNorm: valNorm,
      status: newStatus,
      supersededIds,
    };
  };

  if (db.inTransaction) {
    return exec();
  }
  return db.transaction(exec)();
}

function compareFactPriorityDesc(a: RawFactRow, b: RawFactRow): number {
  if (a.story_time !== b.story_time) return b.story_time - a.story_time;
  const aActive = a.status === 'active' ? 1 : 0;
  const bActive = b.status === 'active' ? 1 : 0;
  if (aActive !== bActive) return bActive - aActive;
  return b.rowid - a.rowid;
}

function isRowPermanent(
  row: RawFactRow,
  defKey: string | null,
  defKind: 'trait' | 'state' | 'mutable'
): boolean {
  if (row.scope === 'past') return false;
  if (row.scope === 'permanent') return true;
  if (defKind === 'trait') {
    if (defKey === 'scar/mark' && row.scope === 'current') return false;
    return true;
  }
  return false;
}

export function getStateAt(
  db: Database.Database,
  entityId: string,
  storyTime: number,
  registry: AttributeRegistryConfig = DEFAULT_ATTRIBUTE_REGISTRY
): EntityStateSnapshot {
  const rows = db
    .prepare(
      `SELECT rowid, id, entity_id, attribute, value, value_norm, certainty, claimed_by,
              paragraph_id, source_hash, story_time, scope, evidence, status
       FROM facts
       WHERE entity_id = ?
         AND certainty IN ('stated', 'implied')
         AND claimed_by IS NULL
       ORDER BY story_time ASC, rowid ASC`
    )
    .all(entityId) as RawFactRow[];

  const grouped = new Map<string, RawFactRow[]>();
  for (const r of rows) {
    const cKey = resolveCanonicalAttributeKey(registry, r.attribute);
    const list = grouped.get(cKey) || [];
    list.push(r);
    grouped.set(cKey, list);
  }

  const attributes: Record<string, EntityStateFact> = {};
  const multiAttributes: Record<string, EntityStateFact[]> = {};
  const facts: EntityStateFact[] = [];

  for (const [canonicalKey, groupRows] of grouped.entries()) {
    const def = resolveAttributeDefinition(registry, canonicalKey);
    const kind = def?.kind ?? 'state';
    const cardinality = def?.cardinality ?? 'single';

    const pastOrPresent = groupRows.filter((r) => r.story_time <= storyTime);
    const permanentFutures = groupRows.filter(
      (r) =>
        r.story_time > storyTime &&
        isRowPermanent(r, def?.key ?? null, kind)
    );

    const toSnapshotFact = (r: RawFactRow): EntityStateFact => ({
      id: r.id,
      attribute: r.attribute,
      value: r.value,
      valueNorm: r.value_norm,
      certainty: r.certainty,
      scope: r.scope,
      storyTime: r.story_time,
      evidence: r.evidence,
      paragraphId: r.paragraph_id,
      kind,
      cardinality,
    });

    if (cardinality === 'single') {
      let winner: RawFactRow | undefined;
      if (pastOrPresent.length > 0) {
        winner = [...pastOrPresent].sort(compareFactPriorityDesc)[0];
      } else if (permanentFutures.length > 0) {
        // Permanent traits apply at all times; if only introduced later, pick earliest established
        winner = [...permanentFutures].sort((a, b) => {
          if (a.story_time !== b.story_time) return a.story_time - b.story_time;
          const aAct = a.status === 'active' ? 1 : 0;
          const bAct = b.status === 'active' ? 1 : 0;
          if (aAct !== bAct) return bAct - aAct;
          return a.rowid - b.rowid;
        })[0];
      }

      if (winner) {
        const snapFact = toSnapshotFact(winner);
        facts.push(snapFact);
        attributes[canonicalKey] = snapFact;
        if (winner.attribute !== canonicalKey) {
          attributes[winner.attribute] = snapFact;
        }
      }
    } else {
      const eligible = [...pastOrPresent, ...permanentFutures];
      if (eligible.length === 0) continue;

      const byValueNorm = new Map<string, RawFactRow>();
      for (const r of eligible) {
        const prev = byValueNorm.get(r.value_norm);
        if (!prev || compareFactPriorityDesc(r, prev) < 0) {
          byValueNorm.set(r.value_norm, r);
        }
      }

      const winners = Array.from(byValueNorm.values())
        .sort((a, b) => a.story_time - b.story_time || a.rowid - b.rowid)
        .map(toSnapshotFact);

      multiAttributes[canonicalKey] = winners;
      facts.push(...winners);

      const latest = winners[winners.length - 1];
      attributes[canonicalKey] = latest;
      if (latest.attribute !== canonicalKey) {
        attributes[latest.attribute] = latest;
      }
    }
  }

  return {
    entityId,
    storyTime,
    attributes,
    multiAttributes,
    facts,
  };
}

interface RawFactWithLocation extends RawFactRow {
  scene_id: string | null;
  paragraph_idx: number | null;
  chapter_number: number | null;
  scene_title: string | null;
  claimer_name: string | null;
}

export function getEntityDossier(
  db: Database.Database,
  entityId: string,
  upToStoryTime: number,
  registry: AttributeRegistryConfig = DEFAULT_ATTRIBUTE_REGISTRY
): EntityDossier | null {
  const ent = db
    .prepare('SELECT id, name, category, role, initials FROM entities WHERE id = ?')
    .get(entityId) as
    | {
        id: string;
        name: string;
        category: EntityCategory;
        role: string;
        initials: string;
      }
    | undefined;
  if (!ent) return null;

  const snap = getStateAt(db, entityId, upToStoryTime, registry);

  // Resolve location & chapter links for winning facts
  const factMetaStmt = db.prepare(
    `SELECT f.id, p.scene_id, p.idx AS paragraph_idx, s.chapter_number, s.title AS scene_title, f.status
     FROM facts f
     LEFT JOIN paragraphs p ON p.id = f.paragraph_id
     LEFT JOIN scenes s ON s.id = p.scene_id
     WHERE f.id = ?`
  );

  const traits: DossierFactItem[] = [];
  const states: DossierFactItem[] = [];

  for (const f of snap.facts) {
    const def = resolveAttributeDefinition(registry, f.attribute);
    const canonicalKey = resolveCanonicalAttributeKey(registry, f.attribute);
    const kind = def?.kind ?? f.kind ?? 'state';
    const cardinality = def?.cardinality ?? f.cardinality ?? 'single';
    const terminalSet = new Set(
      (def?.terminalValues ?? []).map((t) => t.toLowerCase())
    );
    const meta = factMetaStmt.get(f.id) as
      | {
          scene_id: string | null;
          paragraph_idx: number | null;
          chapter_number: number | null;
          scene_title: string | null;
          status: FactStatus;
        }
      | undefined;

    const item: DossierFactItem = {
      id: f.id,
      attribute: canonicalKey,
      attributeLabel: def?.label || f.attribute,
      kind,
      cardinality,
      value: f.value,
      valueNorm: f.valueNorm,
      certainty: f.certainty as FactCertainty,
      claimedById: null,
      claimedByName: null,
      scope: f.scope as FactScope,
      status: meta?.status || 'active',
      storyTime: f.storyTime,
      evidence: f.evidence,
      sceneId: meta?.scene_id ?? null,
      chapterNumber: meta?.chapter_number ?? null,
      sceneTitle: meta?.scene_title ?? null,
      paragraphId: f.paragraphId,
      paragraphIndex: meta?.paragraph_idx ?? null,
      isTerminal: terminalSet.has(f.valueNorm),
    };

    if (kind === 'trait') {
      traits.push(item);
    } else {
      states.push(item);
    }
  }

  // Claims & beliefs ("what X says"), stored separately and excluded from canon
  const claimRows = db
    .prepare(
      `SELECT f.rowid, f.id, f.entity_id, f.attribute, f.value, f.value_norm,
              f.certainty, f.claimed_by, f.paragraph_id, f.source_hash, f.story_time,
              f.scope, f.evidence, f.status,
              p.scene_id, p.idx AS paragraph_idx,
              s.chapter_number, s.title AS scene_title,
              e.name AS claimer_name
       FROM facts f
       LEFT JOIN paragraphs p ON p.id = f.paragraph_id
       LEFT JOIN scenes s ON s.id = p.scene_id
       LEFT JOIN entities e ON e.id = f.claimed_by
       WHERE f.entity_id = ?
         AND (f.certainty IN ('claim', 'belief') OR f.claimed_by IS NOT NULL)
         AND f.story_time <= ?
       ORDER BY f.story_time ASC, f.rowid ASC`
    )
    .all(entityId, upToStoryTime) as RawFactWithLocation[];

  const claims: DossierClaimItem[] = claimRows.map((c) => {
    const def = resolveAttributeDefinition(registry, c.attribute);
    const canonicalKey = resolveCanonicalAttributeKey(registry, c.attribute);
    return {
      id: c.id,
      attribute: canonicalKey,
      attributeLabel: def?.label || c.attribute,
      value: c.value,
      valueNorm: c.value_norm,
      certainty: c.certainty,
      claimedById: c.claimed_by,
      claimedByName: c.claimer_name || c.claimed_by || 'Unknown speaker',
      storyTime: c.story_time,
      evidence: c.evidence,
      sceneId: c.scene_id ?? null,
      chapterNumber: c.chapter_number ?? null,
      sceneTitle: c.scene_title ?? null,
      paragraphId: c.paragraph_id,
      paragraphIndex: c.paragraph_idx ?? null,
    };
  });

  // Compute highest chapter number active at upToStoryTime (for manual chapter-indexed relationships)
  const maxChRow = db
    .prepare(
      `SELECT COALESCE(MAX(chapter_number), 1) AS max_ch
       FROM scenes WHERE story_time <= ?`
    )
    .get(upToStoryTime) as { max_ch: number };
  const upToChapter = Math.max(
    maxChRow?.max_ch ?? 1,
    upToStoryTime >= 1000 ? Math.floor(upToStoryTime / 1000) : 1
  );

  const chapterFirstSceneStmt = db.prepare(
    `SELECT id, title FROM scenes WHERE chapter_number = ? ORDER BY sequence_index ASC LIMIT 1`
  );

  const relRows = db
    .prepare(
      `SELECT r.*,
              p.scene_id AS p_scene_id, p.idx AS p_idx,
              s.chapter_number AS s_ch, s.title AS s_title,
              ea.name AS a_name, ea.category AS a_cat, ea.status AS a_status,
              eb.name AS b_name, eb.category AS b_cat, eb.status AS b_status
       FROM relationships r
       LEFT JOIN paragraphs p ON p.id = r.paragraph_id
       LEFT JOIN scenes s ON s.id = p.scene_id
       LEFT JOIN entities ea ON ea.id = r.a_id
       LEFT JOIN entities eb ON eb.id = r.b_id
       WHERE (r.a_id = ? OR r.b_id = ?)
       ORDER BY r.from_story_time ASC, r.rowid ASC`
    )
    .all(entityId, entityId) as Array<Record<string, any>>;

  const relationships: DossierRelationshipItem[] = [];
  for (const r of relRows) {
    const isManual = r.paragraph_id == null;
    if (isManual) {
      if ((r.from_story_time ?? 1) > upToChapter) continue;
    } else {
      if ((r.from_story_time ?? 0) > upToStoryTime) continue;
    }

    const isOutgoing = r.a_id === entityId;
    const otherStatus = isOutgoing ? r.b_status : r.a_status;
    if (otherStatus === 'ignored') continue;

    const otherId = isOutgoing ? r.b_id : r.a_id;
    const otherName = (isOutgoing ? r.b_name : r.a_name) || otherId;
    const otherCategory = (isOutgoing ? r.b_cat : r.a_cat) || 'character';
    const brokenAtChapter = r.broken_at_chapter ?? null;
    const isBroken =
      brokenAtChapter !== null && upToChapter >= brokenAtChapter;

    let sceneId: string | null = r.p_scene_id ?? null;
    let sceneTitle: string | null = r.s_title ?? null;
    let chapterNumber: number | null = r.s_ch ?? null;
    if (isManual && chapterNumber === null) {
      chapterNumber = Math.max(1, Math.round(r.from_story_time || 1));
      const sc = chapterFirstSceneStmt.get(chapterNumber) as
        | { id: string; title: string }
        | undefined;
      if (sc) {
        sceneId = sc.id;
        sceneTitle = sc.title;
      }
    }

    relationships.push({
      id: r.id,
      otherId,
      otherName,
      otherCategory,
      type: r.type,
      label: r.label || r.type,
      directed: Boolean(r.directed),
      isOutgoing,
      fromStoryTime: r.from_story_time,
      toStoryTime: r.to_story_time ?? null,
      brokenAtChapter,
      revealedAtChapter: r.revealed_at_chapter ?? null,
      isBroken,
      isSecret: Boolean(r.is_secret),
      evidence: r.evidence || '',
      sceneId,
      chapterNumber,
      sceneTitle,
      paragraphId: r.paragraph_id ?? null,
      paragraphIndex: r.p_idx ?? null,
    });
  }

  // Gather appearances up to upToStoryTime with evidence & chapter links
  const candidateScenes = db
    .prepare(
      `SELECT s.id, s.title, s.chapter_number, s.sequence_index, s.story_time,
              s.time_mode, s.pov_entity_id, s.location_entity_id, s.beat_summary,
              s.cast_ids_json, loc.name AS location_name
       FROM scenes s
       LEFT JOIN entities loc ON loc.id = s.location_entity_id
       WHERE s.story_time <= ?
       ORDER BY s.story_time ASC, s.sequence_index ASC`
    )
    .all(upToStoryTime) as Array<{
    id: string;
    title: string;
    chapter_number: number;
    sequence_index: number;
    story_time: number;
    time_mode: SceneTimeMode;
    pov_entity_id: string | null;
    location_entity_id: string | null;
    beat_summary: string;
    cast_ids_json: string;
    location_name: string | null;
  }>;

  const eventHits = db
    .prepare(
      `SELECT e.scene_id, e.summary, e.title, e.paragraph_id, p.idx AS paragraph_idx
       FROM event_participants ep
       JOIN events e ON e.id = ep.event_id
       LEFT JOIN paragraphs p ON p.id = e.paragraph_id
       WHERE ep.entity_id = ? AND e.story_time <= ? AND e.scene_id IS NOT NULL
       ORDER BY e.story_time ASC, e.order_index ASC`
    )
    .all(entityId, upToStoryTime) as Array<{
    scene_id: string;
    summary: string;
    title: string;
    paragraph_id: string | null;
    paragraph_idx: number | null;
  }>;

  const eventByScene = new Map<
    string,
    { summary: string; paragraphId: string | null; paragraphIdx: number | null }
  >();
  for (const eh of eventHits) {
    if (!eventByScene.has(eh.scene_id)) {
      eventByScene.set(eh.scene_id, {
        summary: eh.summary || eh.title,
        paragraphId: eh.paragraph_id,
        paragraphIdx: eh.paragraph_idx,
      });
    }
  }

  const factEvidenceByScene = new Map<
    string,
    { evidence: string; paragraphId: string | null; paragraphIdx: number | null }
  >();
  const factSceneRows = db
    .prepare(
      `SELECT p.scene_id, f.evidence, f.paragraph_id, p.idx AS paragraph_idx
       FROM facts f
       JOIN paragraphs p ON p.id = f.paragraph_id
       WHERE f.entity_id = ? AND f.story_time <= ?
       ORDER BY p.idx ASC, f.rowid ASC`
    )
    .all(entityId, upToStoryTime) as Array<{
    scene_id: string;
    evidence: string;
    paragraph_id: string | null;
    paragraph_idx: number | null;
  }>;

  for (const fr of factSceneRows) {
    if (!factEvidenceByScene.has(fr.scene_id)) {
      factEvidenceByScene.set(fr.scene_id, {
        evidence: fr.evidence,
        paragraphId: fr.paragraph_id,
        paragraphIdx: fr.paragraph_idx,
      });
    }
  }

  const firstParaBySceneStmt = db.prepare(
    `SELECT id, idx FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC LIMIT 1`
  );

  const appearances: DossierAppearanceItem[] = [];
  for (const sc of candidateScenes) {
    let castIds: string[] = [];
    try {
      castIds = JSON.parse(sc.cast_ids_json || '[]') as string[];
    } catch {
      castIds = [];
    }

    const evHit = eventByScene.get(sc.id);
    const factHit = factEvidenceByScene.get(sc.id);
    const inCast =
      sc.pov_entity_id === entityId ||
      sc.location_entity_id === entityId ||
      castIds.includes(entityId);

    if (!evHit && !factHit && !inCast) continue;

    let paragraphId = factHit?.paragraphId ?? evHit?.paragraphId ?? null;
    let paragraphIndex = factHit?.paragraphIdx ?? evHit?.paragraphIdx ?? null;
    if (paragraphIndex === null) {
      const fp = firstParaBySceneStmt.get(sc.id) as
        | { id: string; idx: number }
        | undefined;
      if (fp) {
        paragraphId = fp.id;
        paragraphIndex = fp.idx;
      }
    }

    appearances.push({
      sceneId: sc.id,
      chapterNumber: sc.chapter_number,
      sceneTitle: sc.title,
      storyTime: sc.story_time,
      timeMode: sc.time_mode || 'present',
      summary: evHit?.summary || sc.beat_summary || '',
      locationName: sc.location_name ?? null,
      evidence: factHit?.evidence ?? null,
      paragraphId,
      paragraphIndex,
    });
  }

  return {
    entityId: ent.id,
    entityName: ent.name,
    category: ent.category,
    role: ent.role || '',
    initials: ent.initials || '',
    upToStoryTime,
    traits,
    states,
    claims,
    relationships,
    appearances,
  };
}
