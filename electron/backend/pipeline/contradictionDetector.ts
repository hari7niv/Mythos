import type Database from 'better-sqlite3';
import type {
  AttributeRegistryConfig,
  FactCertainty,
  FactScope,
  FactStatus,
  SceneTimeMode,
} from '../../../src/types/studio';
import {
  DEFAULT_ATTRIBUTE_REGISTRY,
  isCanonFact,
  normalizeValue,
  resolveAttributeDefinition,
  resolveCanonicalAttributeKey,
} from '../facts';

export type CandidateKind =
  | 'trait_conflict'
  | 'state_conflict'
  | 'terminal_presence'
  | 'impossible_transition';

export interface ContradictionCandidate {
  signature: string;
  kind: CandidateKind;
  entityId: string;
  entityName: string;
  attribute: string;
  attributeLabel: string;
  factAId: string | null;
  factBId: string | null;
  valueA: string;
  valueB: string;
  evidenceA: string;
  evidenceB: string;
  sceneAId: string | null;
  sceneBId: string | null;
  chapterA: number;
  chapterB: number;
  paragraphAId: string | null;
  paragraphBId: string | null;
  paragraphAIdx: number | null;
  paragraphBIdx: number | null;
  storyTimeA: number;
  storyTimeB: number;
  surroundingContextA: string;
  surroundingContextB: string;
  deterministicReason: string;
  sourceBookId?: string | null;
  sourceBookTitle?: string | null;
  sourceBookOrder?: number | null;
}

interface FactJoinedRow {
  rowid: number;
  id: string;
  entity_id: string;
  entity_name: string;
  attribute: string;
  value: string;
  value_norm: string;
  certainty: FactCertainty;
  claimed_by: string | null;
  paragraph_id: string | null;
  story_time: number;
  scope: FactScope;
  evidence: string;
  status: FactStatus;
  scene_id: string | null;
  paragraph_idx: number | null;
  paragraph_text: string | null;
  chapter_number: number | null;
  time_mode: SceneTimeMode | null;
}

interface StateChangeRow {
  id: string;
  entity_id: string;
  attribute: string;
  from_value: string | null;
  from_norm: string | null;
  to_value: string;
  to_norm: string;
  paragraph_id: string | null;
  scene_id: string | null;
  story_time: number;
  evidence: string;
}

interface EventJoinedRow {
  id: string;
  scene_id: string | null;
  paragraph_id: string | null;
  title: string;
  summary: string;
  story_time: number;
  chapter_number: number;
  participant_ids_csv: string | null;
  paragraph_idx: number | null;
  paragraph_text: string | null;
}

interface SceneRow {
  id: string;
  title: string;
  chapter_number: number;
  story_time: number;
  time_mode: SceneTimeMode;
  pov_entity_id: string | null;
  cast_ids_json: string;
}

export function buildIssueSignature(
  entityId: string,
  canonicalAttribute: string,
  idA: string,
  idB: string
): string {
  const pair = [idA, idB].sort();
  return `${entityId}::${canonicalAttribute}::${pair[0]}::${pair[1]}`;
}

function getSurroundingContext(
  db: Database.Database,
  sceneId: string | null,
  paragraphIdx: number | null,
  fallbackEvidence: string
): string {
  if (!sceneId || paragraphIdx === null) return fallbackEvidence;
  const rows = db
    .prepare(
      `SELECT idx, text FROM paragraphs
       WHERE scene_id = ? AND idx BETWEEN ? AND ?
       ORDER BY idx ASC`
    )
    .all(sceneId, Math.max(1, paragraphIdx - 1), paragraphIdx + 1) as Array<{
    idx: number;
    text: string;
  }>;
  if (rows.length === 0) return fallbackEvidence;
  return rows.map((r) => `[¶${r.idx}] ${r.text}`).join('\n');
}

const CHANGE_VERBS_REGEX =
  /\b(dyed|dye|bleached|tinted|painted|shaved|cut|grew|shrunk|changed|altered|transformed|turned|became|replaced|lost|gained|cured|healed|broken|wounded|resurrected|revived|reborn|awakened)\b/i;

const RESURRECTION_REGEX =
  /\b(resurrect|resurrection|revived|revival|reborn|raised from|back from the dead|came back to life|restored to life)\b/i;

const TRAVEL_REGEX =
  /\b(travel|traveled|travelled|journey|journeyed|rode|ride|sail|sailed|voyage|walked|marched|flew|fly|departed|arrived|reached|set out|carriage|horseback|ship|ferry|teleport)\b/i;

const CONSTRAINING_STATUSES = new Set([
  'dead',
  'imprisoned',
  'trapped',
  'locked',
  'confined',
  'shackled',
]);

const POSTMORTEM_EVENT_REGEX =
  /\b(funeral|burial|buried|grave|tomb|memorial|mourning|mourned|corpse|body of)\b/i;

function eventMatchesEntity(
  ev: EventJoinedRow,
  entityId: string,
  names: string[]
): boolean {
  if (ev.participant_ids_csv) {
    const pids = ev.participant_ids_csv.split(',');
    if (pids.includes(entityId)) return true;
  }
  const haystack = `${ev.title} ${ev.summary}`.toLowerCase();
  return names.some((n) => n.length >= 2 && haystack.includes(n.toLowerCase()));
}

function eventExplainsTraitChange(
  ev: EventJoinedRow,
  canonicalAttr: string,
  targetNorm: string
): boolean {
  const haystack = `${ev.title} ${ev.summary}`.toLowerCase();
  if (!CHANGE_VERBS_REGEX.test(haystack)) return false;

  const attrWords = canonicalAttr.replace(/[_/]/g, ' ').split(/\s+/).filter(Boolean);
  const mentionsAttr = attrWords.some((w) => w.length >= 3 && haystack.includes(w));
  const mentionsValue = targetNorm.length >= 2 && haystack.includes(targetNorm.toLowerCase());
  return mentionsAttr || mentionsValue;
}

function hasExplicitTraitChangeBetween(params: {
  entityId: string;
  entityNames: string[];
  canonicalAttr: string;
  factA: FactJoinedRow;
  factB: FactJoinedRow;
  stateChanges: StateChangeRow[];
  events: EventJoinedRow[];
  registry: AttributeRegistryConfig;
}): boolean {
  const {
    entityId,
    entityNames,
    canonicalAttr,
    factA,
    factB,
    stateChanges,
    events,
    registry,
  } = params;

  if (factB.id.startsWith('fact_sc_')) return true;

  const minTime = Math.min(factA.story_time, factB.story_time);
  const maxTime = Math.max(factA.story_time, factB.story_time);

  // Explicit state_changes row between (or at) the timestamps matching target value or attribute
  for (const sc of stateChanges) {
    if (sc.entity_id !== entityId) continue;
    if (resolveCanonicalAttributeKey(registry, sc.attribute) !== canonicalAttr) {
      continue;
    }
    if (sc.story_time >= minTime && sc.story_time <= maxTime) {
      if (sc.to_norm === factB.value_norm || sc.story_time === factB.story_time) {
        return true;
      }
    }
  }

  // Explicit change event in events table between minTime and maxTime
  for (const ev of events) {
    if (ev.story_time < minTime || ev.story_time > maxTime) continue;
    if (!eventMatchesEntity(ev, entityId, entityNames)) continue;
    if (eventExplainsTraitChange(ev, canonicalAttr, factB.value_norm)) {
      return true;
    }
  }

  return false;
}

function hasResurrectionBetween(
  entityId: string,
  entityNames: string[],
  tStart: number,
  tEnd: number,
  stateChanges: StateChangeRow[],
  events: EventJoinedRow[],
  registry: AttributeRegistryConfig
): boolean {
  for (const sc of stateChanges) {
    if (sc.entity_id !== entityId) continue;
    if (sc.story_time < tStart || sc.story_time > tEnd) continue;
    const attr = resolveCanonicalAttributeKey(registry, sc.attribute);
    if (
      attr === 'status' &&
      sc.from_norm === 'dead' &&
      sc.to_norm !== 'dead'
    ) {
      return true;
    }
    if (RESURRECTION_REGEX.test(sc.evidence)) return true;
  }

  for (const ev of events) {
    if (ev.story_time < tStart || ev.story_time > tEnd) continue;
    if (!eventMatchesEntity(ev, entityId, entityNames)) continue;
    if (RESURRECTION_REGEX.test(`${ev.title} ${ev.summary}`)) return true;
  }

  return false;
}

function hasTravelBetween(
  entityId: string,
  entityNames: string[],
  tStart: number,
  tEnd: number,
  locBNorm: string,
  stateChanges: StateChangeRow[],
  events: EventJoinedRow[],
  registry: AttributeRegistryConfig
): boolean {
  for (const sc of stateChanges) {
    if (sc.entity_id !== entityId) continue;
    if (sc.story_time < tStart || sc.story_time > tEnd) continue;
    const attr = resolveCanonicalAttributeKey(registry, sc.attribute);
    if (attr === 'location' && sc.to_norm === locBNorm) return true;
    if (TRAVEL_REGEX.test(sc.evidence)) return true;
  }

  for (const ev of events) {
    if (ev.story_time < tStart || ev.story_time > tEnd) continue;
    if (!eventMatchesEntity(ev, entityId, entityNames)) continue;
    if (TRAVEL_REGEX.test(`${ev.title} ${ev.summary}`)) return true;
  }

  return false;
}

/**
 * Pure TypeScript deterministic contradiction candidate generator (zero LLM calls).
 * Generates candidates across:
 *  1) trait conflicts (different normalized values across book unless state_change/event explains)
 *  2) state/mutable overlapping story_time conflicts
 *  3) terminal status ('dead') followed by later present-mode participant/speaker/actor appearance
 *  4) impossible transitions (dead->alive without resurrection; impossible-marked location jumps without travel)
 * Skips any candidate whose signature already exists in `decisions`.
 */
export function generateContradictionCandidates(
  db: Database.Database,
  options?: {
    registry?: AttributeRegistryConfig;
    skipExistingDecisions?: boolean;
  }
): ContradictionCandidate[] {
  const registry = options?.registry || DEFAULT_ATTRIBUTE_REGISTRY;
  const skipExistingDecisions = options?.skipExistingDecisions ?? true;

  const entityRows = db
    .prepare(
      `SELECT id, name, status, data_json FROM entities WHERE status != 'ignored'`
    )
    .all() as Array<{
    id: string;
    name: string;
    status: string;
    data_json: string;
  }>;

  const aliasRows = db
    .prepare('SELECT entity_id, alias FROM aliases')
    .all() as Array<{ entity_id: string; alias: string }>;

  const namesByEntity = new Map<string, string[]>();
  const entityNameById = new Map<string, string>();
  const entityDataById = new Map<string, Record<string, any>>();

  for (const e of entityRows) {
    entityNameById.set(e.id, e.name);
    namesByEntity.set(e.id, [e.name]);
    try {
      entityDataById.set(e.id, JSON.parse(e.data_json || '{}'));
    } catch {
      entityDataById.set(e.id, {});
    }
  }
  for (const a of aliasRows) {
    const list = namesByEntity.get(a.entity_id);
    if (list && !list.includes(a.alias)) list.push(a.alias);
  }

  const decisionSet = new Set<string>();
  if (skipExistingDecisions) {
    const dRows = db
      .prepare('SELECT issue_signature, decision FROM decisions')
      .all() as Array<{ issue_signature: string; decision: string }>;
    for (const d of dRows) {
      if (d.decision === 'ignored' || d.decision === 'accepted_as_canon') {
        decisionSet.add(d.issue_signature);
      }
    }
  }

  const strictSetting = db
    .prepare(`SELECT value FROM settings WHERE key = 'impossible_location_jumps'`)
    .get() as { value: string } | undefined;
  const bookStrictLocationJumps = strictSetting?.value === '1';

  const allFacts = db
    .prepare(
      `SELECT f.rowid, f.id, f.entity_id, e.name AS entity_name, f.attribute,
              f.value, f.value_norm, f.certainty, f.claimed_by, f.paragraph_id,
              f.story_time, f.scope, f.evidence, f.status,
              p.scene_id, p.idx AS paragraph_idx, p.text AS paragraph_text,
              s.chapter_number, s.time_mode
       FROM facts f
       JOIN entities e ON e.id = f.entity_id
       LEFT JOIN paragraphs p ON p.id = f.paragraph_id
       LEFT JOIN scenes s ON s.id = p.scene_id
       WHERE e.status != 'ignored'
       ORDER BY f.story_time ASC, f.rowid ASC`
    )
    .all() as FactJoinedRow[];

  const stateChanges = db
    .prepare(
      `SELECT id, entity_id, attribute, from_value, from_norm, to_value, to_norm,
              paragraph_id, scene_id, story_time, evidence
       FROM state_changes
       ORDER BY story_time ASC`
    )
    .all() as StateChangeRow[];

  const events = db
    .prepare(
      `SELECT e.id, e.scene_id, e.paragraph_id, e.title, e.summary, e.story_time,
              e.chapter_number,
              GROUP_CONCAT(ep.entity_id) AS participant_ids_csv,
              p.idx AS paragraph_idx, p.text AS paragraph_text
       FROM events e
       LEFT JOIN event_participants ep ON ep.event_id = e.id
       LEFT JOIN paragraphs p ON p.id = e.paragraph_id
       GROUP BY e.id
       ORDER BY e.story_time ASC, e.order_index ASC`
    )
    .all() as EventJoinedRow[];

  const scenes = db
    .prepare(
      `SELECT id, title, chapter_number, story_time, time_mode, pov_entity_id, cast_ids_json
       FROM scenes
       ORDER BY story_time ASC, sequence_index ASC`
    )
    .all() as SceneRow[];

  const sceneById = new Map(scenes.map((s) => [s.id, s]));

  // Canon facts excluding dreams
  const canonFacts = allFacts.filter(
    (f) => isCanonFact(f.certainty, f.claimed_by) && f.time_mode !== 'dream'
  );

  const candidates: ContradictionCandidate[] = [];
  const emittedSignatures = new Set<string>();
  const terminalPairKeys = new Set<string>();

  const pushCandidate = (cand: ContradictionCandidate) => {
    if (skipExistingDecisions && decisionSet.has(cand.signature)) return;
    if (emittedSignatures.has(cand.signature)) return;
    emittedSignatures.add(cand.signature);
    candidates.push(cand);
  };

  // Group canon facts by entityId -> canonicalAttribute
  const byEntityAttr = new Map<string, FactJoinedRow[]>();
  const byEntity = new Map<string, FactJoinedRow[]>();
  for (const f of canonFacts) {
    const cAttr = resolveCanonicalAttributeKey(registry, f.attribute);
    const eaKey = `${f.entity_id}::${cAttr}`;
    const listEA = byEntityAttr.get(eaKey) || [];
    listEA.push(f);
    byEntityAttr.set(eaKey, listEA);

    const listE = byEntity.get(f.entity_id) || [];
    listE.push(f);
    byEntity.set(f.entity_id, listE);
  }

  // 1 & 2: Trait conflicts + Overlapping State/Mutable conflicts
  for (const [eaKey, groupFacts] of byEntityAttr.entries()) {
    if (groupFacts.length < 2) continue;
    const sepIdx = eaKey.indexOf('::');
    const entityId = eaKey.slice(0, sepIdx);
    const canonicalAttr = eaKey.slice(sepIdx + 2);
    const def = resolveAttributeDefinition(registry, canonicalAttr);
    const kind = def?.kind ?? 'state';
    const cardinality = def?.cardinality ?? 'single';
    const label = def?.label || canonicalAttr;
    const entityName = entityNameById.get(entityId) || entityId;
    const entityNames = namesByEntity.get(entityId) || [entityName];

    if (kind === 'trait' && cardinality === 'single') {
      // Compare consecutive distinct normalized values in chronological story_time order
      for (let i = 1; i < groupFacts.length; i++) {
        const prev = groupFacts[i - 1];
        const curr = groupFacts[i];
        const valNormA = normalizeValue(canonicalAttr, prev.value, registry);
        const valNormB = normalizeValue(canonicalAttr, curr.value, registry);
        if (valNormA === valNormB) continue;

        if (
          hasExplicitTraitChangeBetween({
            entityId,
            entityNames,
            canonicalAttr,
            factA: prev,
            factB: curr,
            stateChanges,
            events,
            registry,
          })
        ) {
          continue;
        }

        const sig = buildIssueSignature(entityId, canonicalAttr, prev.id, curr.id);
        pushCandidate({
          signature: sig,
          kind: 'trait_conflict',
          entityId,
          entityName,
          attribute: canonicalAttr,
          attributeLabel: label,
          factAId: prev.id,
          factBId: curr.id,
          valueA: prev.value,
          valueB: curr.value,
          evidenceA: prev.evidence,
          evidenceB: curr.evidence,
          sceneAId: prev.scene_id,
          sceneBId: curr.scene_id,
          chapterA: prev.chapter_number ?? 1,
          chapterB: curr.chapter_number ?? 1,
          paragraphAId: prev.paragraph_id,
          paragraphBId: curr.paragraph_id,
          paragraphAIdx: prev.paragraph_idx ?? 1,
          paragraphBIdx: curr.paragraph_idx ?? 1,
          storyTimeA: prev.story_time,
          storyTimeB: curr.story_time,
          surroundingContextA: getSurroundingContext(
            db,
            prev.scene_id,
            prev.paragraph_idx,
            prev.evidence
          ),
          surroundingContextB: getSurroundingContext(
            db,
            curr.scene_id,
            curr.paragraph_idx,
            curr.evidence
          ),
          deterministicReason: `${entityName}'s permanent trait "${label}" changed from "${prev.value}" (Ch. ${prev.chapter_number ?? 1}) to "${curr.value}" (Ch. ${curr.chapter_number ?? 1}) without an explicit change event.`,
        });
      }
    } else if ((kind === 'state' || kind === 'mutable') && cardinality === 'single') {
      // Overlapping story_time with different values
      for (let i = 0; i < groupFacts.length; i++) {
        for (let j = i + 1; j < groupFacts.length; j++) {
          const a = groupFacts[i];
          const b = groupFacts[j];
          if (Math.abs(a.story_time - b.story_time) >= 1e-6) break;
          const valNormA = normalizeValue(canonicalAttr, a.value, registry);
          const valNormB = normalizeValue(canonicalAttr, b.value, registry);
          if (valNormA === valNormB) continue;

          // If b came from an explicit state_change from a within the same scene/paragraph, not a contradiction
          const explained = stateChanges.some(
            (sc) =>
              sc.entity_id === entityId &&
              resolveCanonicalAttributeKey(registry, sc.attribute) === canonicalAttr &&
              Math.abs(sc.story_time - b.story_time) < 1e-6 &&
              (sc.to_norm === valNormB || sc.to_norm === valNormA)
          );
          if (explained) continue;

          const sig = buildIssueSignature(entityId, canonicalAttr, a.id, b.id);
          pushCandidate({
            signature: sig,
            kind: 'state_conflict',
            entityId,
            entityName,
            attribute: canonicalAttr,
            attributeLabel: label,
            factAId: a.id,
            factBId: b.id,
            valueA: a.value,
            valueB: b.value,
            evidenceA: a.evidence,
            evidenceB: b.evidence,
            sceneAId: a.scene_id,
            sceneBId: b.scene_id,
            chapterA: a.chapter_number ?? 1,
            chapterB: b.chapter_number ?? 1,
            paragraphAId: a.paragraph_id,
            paragraphBId: b.paragraph_id,
            paragraphAIdx: a.paragraph_idx ?? 1,
            paragraphBIdx: b.paragraph_idx ?? 1,
            storyTimeA: a.story_time,
            storyTimeB: b.story_time,
            surroundingContextA: getSurroundingContext(
              db,
              a.scene_id,
              a.paragraph_idx,
              a.evidence
            ),
            surroundingContextB: getSurroundingContext(
              db,
              b.scene_id,
              b.paragraph_idx,
              b.evidence
            ),
            deterministicReason: `${entityName}'s ${label} has conflicting values "${a.value}" and "${b.value}" at overlapping story time (${a.story_time}).`,
          });
        }
      }
    }
  }

  // 3: Terminal state ('dead' at story_time T) followed by later-story-time PRESENT-mode participant/speaker/actor
  const statusDef = resolveAttributeDefinition(registry, 'status');
  const terminalValues = new Set(
    (statusDef?.terminalValues ?? ['dead']).map((v) => v.toLowerCase())
  );

  for (const [entityId, entFacts] of byEntity.entries()) {
    const entityName = entityNameById.get(entityId) || entityId;
    const entityNames = namesByEntity.get(entityId) || [entityName];

    const statusFacts = entFacts.filter(
      (f) => resolveCanonicalAttributeKey(registry, f.attribute) === 'status'
    );
    const deadFact = statusFacts.find((f) =>
      terminalValues.has(normalizeValue('status', f.value, registry))
    );
    if (deadFact) {
    const deadTime = deadFact.story_time;

    // Check every scene strictly after deadTime that is explicitly 'present' mode (not dream/flashback/flashforward/unknown)
    for (const sc of scenes) {
      if (sc.story_time <= deadTime) continue;
      if ((sc.time_mode || 'present') !== 'present') continue;

      if (
        hasResurrectionBetween(
          entityId,
          entityNames,
          deadTime,
          sc.story_time,
          stateChanges,
          events,
          registry
        )
      ) {
        continue;
      }

      // 3a. Dialogue speaker (`claimed_by = entityId`) in scene sc
      const speakerHit = allFacts.find(
        (f) =>
          f.scene_id === sc.id &&
          f.claimed_by === entityId &&
          f.story_time > deadTime
      );

      // 3b. Active non-corpse fact (`entity_id = entityId`) in scene sc
      const actorFactHit = entFacts.find((f) => {
        if (f.scene_id !== sc.id || f.story_time <= deadTime) return false;
        const cAttr = resolveCanonicalAttributeKey(registry, f.attribute);
        if (
          cAttr === 'status' &&
          terminalValues.has(normalizeValue('status', f.value, registry))
        ) {
          return false;
        }
        return true;
      });

      // 3c. Participant in event inside scene sc (excluding funeral/memorial-only events)
      const eventHit = events.find((ev) => {
        if (ev.scene_id !== sc.id || ev.story_time <= deadTime) return false;
        if (!ev.participant_ids_csv?.split(',').includes(entityId)) return false;
        if (POSTMORTEM_EVENT_REGEX.test(`${ev.title} ${ev.summary}`)) return false;
        return true;
      });

      // 3d. Scene POV or cast_ids_json with a paragraph mentioning entity (and not purely reiterating death)
      let castParagraphHit: { id: string; idx: number; text: string } | null =
        null;
      if (!speakerHit && !actorFactHit && !eventHit) {
        let castIds: string[] = [];
        try {
          castIds = JSON.parse(sc.cast_ids_json || '[]') as string[];
        } catch {
          castIds = [];
        }
        const onlyReiteratesDeath = entFacts.some((f) => {
          if (f.scene_id !== sc.id) return false;
          const cAttr = resolveCanonicalAttributeKey(registry, f.attribute);
          return (
            cAttr === 'status' &&
            terminalValues.has(normalizeValue('status', f.value, registry))
          );
        });
        if (
          !onlyReiteratesDeath &&
          (sc.pov_entity_id === entityId || castIds.includes(entityId))
        ) {
          const paras = db
            .prepare(
              'SELECT id, idx, text FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC'
            )
            .all(sc.id) as Array<{ id: string; idx: number; text: string }>;
          for (const p of paras) {
            const low = p.text.toLowerCase();
            if (entityNames.some((n) => n.length >= 2 && low.includes(n.toLowerCase()))) {
              castParagraphHit = p;
              break;
            }
          }
        }
      }

      if (!speakerHit && !actorFactHit && !eventHit && !castParagraphHit) {
        continue;
      }

      const targetFact = actorFactHit || speakerHit || null;
      const targetParaId =
        targetFact?.paragraph_id ||
        eventHit?.paragraph_id ||
        castParagraphHit?.id ||
        null;
      const targetParaIdx =
        targetFact?.paragraph_idx ??
        eventHit?.paragraph_idx ??
        castParagraphHit?.idx ??
        1;
      const targetEvidence =
        targetFact?.evidence ||
        eventHit?.title ||
        entityNames.find((n) =>
          (castParagraphHit?.text || '').toLowerCase().includes(n.toLowerCase())
        ) ||
        entityName;

      const idB =
        targetFact?.id ||
        `scene:${sc.id}:${targetParaId || 'cast'}`;
      const sig = buildIssueSignature(entityId, 'status', deadFact.id, idB);

      if (targetFact) {
        terminalPairKeys.add(`${deadFact.id}::${targetFact.id}`);
      }

      pushCandidate({
        signature: sig,
        kind: 'terminal_presence',
        entityId,
        entityName,
        attribute: 'status',
        attributeLabel: statusDef?.label || 'Status',
        factAId: deadFact.id,
        factBId: targetFact?.id ?? null,
        valueA: deadFact.value,
        valueB: actorFactHit
          ? actorFactHit.value
          : speakerHit
            ? 'Speaking in scene'
            : 'Active in scene',
        evidenceA: deadFact.evidence,
        evidenceB: targetEvidence,
        sceneAId: deadFact.scene_id,
        sceneBId: sc.id,
        chapterA: deadFact.chapter_number ?? 1,
        chapterB: sc.chapter_number,
        paragraphAId: deadFact.paragraph_id,
        paragraphBId: targetParaId,
        paragraphAIdx: deadFact.paragraph_idx ?? 1,
        paragraphBIdx: targetParaIdx,
        storyTimeA: deadTime,
        storyTimeB: sc.story_time,
        surroundingContextA: getSurroundingContext(
          db,
          deadFact.scene_id,
          deadFact.paragraph_idx,
          deadFact.evidence
        ),
        surroundingContextB: getSurroundingContext(
          db,
          sc.id,
          targetParaIdx,
          targetEvidence
        ),
        deterministicReason: `${entityName} is marked "${deadFact.value}" in Ch. ${deadFact.chapter_number ?? 1}, but appears in present-time scene "${sc.title}" (Ch. ${sc.chapter_number}).`,
      });
    }

    // 4a. Impossible transition: dead -> alive without resurrection event
    for (let i = 1; i < statusFacts.length; i++) {
      const prev = statusFacts[i - 1];
      const curr = statusFacts[i];
      if (curr.time_mode && curr.time_mode !== 'present') continue;
      if (curr.story_time <= prev.story_time) continue;
      const prevNorm = normalizeValue('status', prev.value, registry);
      const currNorm = normalizeValue('status', curr.value, registry);
      if (!terminalValues.has(prevNorm) || terminalValues.has(currNorm)) {
        continue;
      }
      if (terminalPairKeys.has(`${prev.id}::${curr.id}`)) continue;
      if (
        hasResurrectionBetween(
          entityId,
          entityNames,
          prev.story_time,
          curr.story_time,
          stateChanges,
          events,
          registry
        )
      ) {
        continue;
      }

      const sig = buildIssueSignature(entityId, 'status', prev.id, curr.id);
      pushCandidate({
        signature: sig,
        kind: 'impossible_transition',
        entityId,
        entityName,
        attribute: 'status',
        attributeLabel: statusDef?.label || 'Status',
        factAId: prev.id,
        factBId: curr.id,
        valueA: prev.value,
        valueB: curr.value,
        evidenceA: prev.evidence,
        evidenceB: curr.evidence,
        sceneAId: prev.scene_id,
        sceneBId: curr.scene_id,
        chapterA: prev.chapter_number ?? 1,
        chapterB: curr.chapter_number ?? 1,
        paragraphAId: prev.paragraph_id,
        paragraphBId: curr.paragraph_id,
        paragraphAIdx: prev.paragraph_idx ?? 1,
        paragraphBIdx: curr.paragraph_idx ?? 1,
        storyTimeA: prev.story_time,
        storyTimeB: curr.story_time,
        surroundingContextA: getSurroundingContext(
          db,
          prev.scene_id,
          prev.paragraph_idx,
          prev.evidence
        ),
        surroundingContextB: getSurroundingContext(
          db,
          curr.scene_id,
          curr.paragraph_idx,
          curr.evidence
        ),
        deterministicReason: `Impossible status transition for ${entityName}: "${prev.value}" (Ch. ${prev.chapter_number ?? 1}) -> "${curr.value}" (Ch. ${curr.chapter_number ?? 1}) without a resurrection event.`,
      });
    }
    }

    // 4b. Impossible location jump without travel event when marked impossible
    const locFacts = entFacts.filter(
      (f) => resolveCanonicalAttributeKey(registry, f.attribute) === 'location'
    );
    const entData = entityDataById.get(entityId) || {};
    const entMarksImpossible =
      Boolean(entData.impossibleLocationJumps) || bookStrictLocationJumps;

    for (let i = 1; i < locFacts.length; i++) {
      const prev = locFacts[i - 1];
      const curr = locFacts[i];
      if (curr.story_time <= prev.story_time) continue;
      if (curr.time_mode && curr.time_mode !== 'present') continue;
      const locANorm = normalizeValue('location', prev.value, registry);
      const locBNorm = normalizeValue('location', curr.value, registry);
      if (locANorm === locBNorm) continue;

      // Check whether entity is immobilized/dead between prev and curr
      const immobilized = statusFacts.some(
        (sf) =>
          sf.story_time >= prev.story_time &&
          sf.story_time <= curr.story_time &&
          CONSTRAINING_STATUSES.has(normalizeValue('status', sf.value, registry))
      );

      const impossibleMarked = entMarksImpossible || immobilized;
      if (!impossibleMarked) continue;

      if (
        hasTravelBetween(
          entityId,
          entityNames,
          prev.story_time,
          curr.story_time,
          locBNorm,
          stateChanges,
          events,
          registry
        )
      ) {
        continue;
      }

      const sig = buildIssueSignature(entityId, 'location', prev.id, curr.id);
      const locSceneB = curr.scene_id ? sceneById.get(curr.scene_id) : undefined;
      pushCandidate({
        signature: sig,
        kind: 'impossible_transition',
        entityId,
        entityName,
        attribute: 'location',
        attributeLabel: 'Location',
        factAId: prev.id,
        factBId: curr.id,
        valueA: prev.value,
        valueB: curr.value,
        evidenceA: prev.evidence,
        evidenceB: curr.evidence,
        sceneAId: prev.scene_id,
        sceneBId: curr.scene_id,
        chapterA: prev.chapter_number ?? 1,
        chapterB: curr.chapter_number ?? locSceneB?.chapter_number ?? 1,
        paragraphAId: prev.paragraph_id,
        paragraphBId: curr.paragraph_id,
        paragraphAIdx: prev.paragraph_idx ?? 1,
        paragraphBIdx: curr.paragraph_idx ?? 1,
        storyTimeA: prev.story_time,
        storyTimeB: curr.story_time,
        surroundingContextA: getSurroundingContext(
          db,
          prev.scene_id,
          prev.paragraph_idx,
          prev.evidence
        ),
        surroundingContextB: getSurroundingContext(
          db,
          curr.scene_id,
          curr.paragraph_idx,
          curr.evidence
        ),
        deterministicReason: `Impossible location jump for ${entityName}: "${prev.value}" -> "${curr.value}" with no travel event.`,
      });
    }
  }

  return candidates;
}
