import type Database from 'better-sqlite3';
import type {
  BulkEntityReviewInput,
  EntityCategory,
  EntityMergeSuggestion,
  EntityReviewBundle,
  SuggestedEntity,
} from '../../../src/types/studio';

export function getSuggestedEntitiesFromDb(
  db: Database.Database
): SuggestedEntity[] {
  const rows = db
    .prepare(
      `SELECT id, name, category, source_paragraph_id
       FROM entities
       WHERE status = 'suggested'
       ORDER BY name ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    category: EntityCategory;
    source_paragraph_id: string | null;
  }>;

  const aliasStmt = db.prepare('SELECT alias FROM aliases WHERE entity_id = ?');

  return rows.map((r) => {
    const aliases = (
      aliasStmt.all(r.id) as Array<{ alias: string }>
    ).map((a) => a.alias);
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      sourceParagraphId: r.source_paragraph_id,
      aliases,
    };
  });
}

export function confirmSuggestedEntityInDb(
  db: Database.Database,
  entityId: string
): SuggestedEntity[] {
  db.prepare(`UPDATE entities SET status = 'confirmed' WHERE id = ?`).run(
    entityId
  );
  return getSuggestedEntitiesFromDb(db);
}

export function mergeSuggestedEntityInDb(
  db: Database.Database,
  suggestedId: string,
  targetEntityId: string
): SuggestedEntity[] {
  if (suggestedId === targetEntityId) {
    return confirmSuggestedEntityInDb(db, suggestedId);
  }

  const tx = db.transaction(() => {
    const suggested = db
      .prepare('SELECT id, name FROM entities WHERE id = ?')
      .get(suggestedId) as { id: string; name: string } | undefined;
    const target = db
      .prepare('SELECT id FROM entities WHERE id = ?')
      .get(targetEntityId) as { id: string } | undefined;

    if (!suggested || !target) return;

    // Move facts, relationships, event_participants, and aliases to target
    db.prepare('UPDATE facts SET entity_id = ? WHERE entity_id = ?').run(
      targetEntityId,
      suggestedId
    );
    db.prepare('UPDATE facts SET claimed_by = ? WHERE claimed_by = ?').run(
      targetEntityId,
      suggestedId
    );
    db.prepare('UPDATE relationships SET a_id = ? WHERE a_id = ?').run(
      targetEntityId,
      suggestedId
    );
    db.prepare('UPDATE relationships SET b_id = ? WHERE b_id = ?').run(
      targetEntityId,
      suggestedId
    );

    const participantRows = db
      .prepare('SELECT event_id, role FROM event_participants WHERE entity_id = ?')
      .all(suggestedId) as Array<{ event_id: string; role: string }>;
    const insertPart = db.prepare(
      'INSERT OR IGNORE INTO event_participants (event_id, entity_id, role) VALUES (?, ?, ?)'
    );
    for (const p of participantRows) {
      insertPart.run(p.event_id, targetEntityId, p.role);
    }
    db.prepare('DELETE FROM event_participants WHERE entity_id = ?').run(
      suggestedId
    );

    const aliasRows = db
      .prepare('SELECT alias FROM aliases WHERE entity_id = ?')
      .all(suggestedId) as Array<{ alias: string }>;
    const insertAlias = db.prepare(
      'INSERT OR IGNORE INTO aliases (entity_id, alias) VALUES (?, ?)'
    );
    insertAlias.run(targetEntityId, suggested.name);
    for (const a of aliasRows) {
      insertAlias.run(targetEntityId, a.alias);
    }

    db.prepare('UPDATE scenes SET pov_entity_id = ? WHERE pov_entity_id = ?').run(
      targetEntityId,
      suggestedId
    );
    db.prepare(
      'UPDATE scenes SET location_entity_id = ? WHERE location_entity_id = ?'
    ).run(targetEntityId, suggestedId);

    db.prepare('DELETE FROM entities WHERE id = ?').run(suggestedId);
  });

  tx();
  return getSuggestedEntitiesFromDb(db);
}

export function ignoreSuggestedEntityInDb(
  db: Database.Database,
  entityId: string
): SuggestedEntity[] {
  const tx = db.transaction(() => {
    db.prepare(`UPDATE entities SET status = 'ignored' WHERE id = ?`).run(
      entityId
    );
  });
  tx();
  return getSuggestedEntitiesFromDb(db);
}

const TITLE_PREFIX_RE =
  /^(mr|mrs|ms|miss|dr|prof|lord|lady|sir|dame|capt|captain|general|king|queen|prince|princess)\.?\s+/i;

function normalizeEntityToken(name: string): string {
  return name.trim().toLowerCase().replace(TITLE_PREFIX_RE, '').trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[b.length];
}

function matchEntityPair(
  aName: string,
  aAliases: string[],
  bName: string,
  bAliases: string[]
): { confidence: number; reason: string } | null {
  const aNorm = normalizeEntityToken(aName);
  const bNorm = normalizeEntityToken(bName);
  if (!aNorm || !bNorm) return null;

  if (aNorm === bNorm) {
    return { confidence: 0.95, reason: 'Matches name or title variant' };
  }

  const aAliasSet = new Set(aAliases.map(normalizeEntityToken));
  const bAliasSet = new Set(bAliases.map(normalizeEntityToken));
  if (aAliasSet.has(bNorm) || bAliasSet.has(aNorm)) {
    return { confidence: 0.95, reason: 'Matches known alias' };
  }

  const aTokens = aNorm.split(/\s+/).filter(Boolean);
  const bTokens = bNorm.split(/\s+/).filter(Boolean);
  if (
    aTokens.length !== bTokens.length &&
    (aTokens.some((t) => t.length >= 3 && bTokens.includes(t)) ||
      bTokens.some((t) => t.length >= 3 && aTokens.includes(t)))
  ) {
    return { confidence: 0.88, reason: 'Partial or full-name match' };
  }

  // First-token nickname / prefix / spelling comparisons
  const aFirst = aTokens[0] ?? aNorm;
  const bFirst = bTokens[0] ?? bNorm;
  if (aFirst.length >= 3 && bFirst.length >= 3) {
    const shorter = aFirst.length <= bFirst.length ? aFirst : bFirst;
    const longer = aFirst.length <= bFirst.length ? bFirst : aFirst;
    if (longer.startsWith(shorter) && shorter.length >= 3) {
      return {
        confidence: 0.82,
        reason: 'Shortened name or nickname match',
      };
    }
    const dimStem = shorter.replace(/(?:ie|y)$/i, '');
    if (
      dimStem.length >= 2 &&
      longer.startsWith(dimStem.slice(0, Math.min(2, dimStem.length))) &&
      /(?:ie|y)$/i.test(shorter) &&
      dimStem.length >= 2 &&
      shorter.length <= 7
    ) {
      // Check shared vowel/consonant root at start (e.g. Elly <-> Elena, Kat <-> Katherine)
      if (longer.startsWith(dimStem.slice(0, 2))) {
        return {
          confidence: 0.78,
          reason: 'Possible nickname variant',
        };
      }
    }
  }

  if (aNorm.length >= 4 && bNorm.length >= 4) {
    const maxLen = Math.max(aNorm.length, bNorm.length);
    const dist = levenshtein(aNorm, bNorm);
    if (dist <= 2 && dist / maxLen <= 0.35) {
      return { confidence: 0.8, reason: 'Similar spelling' };
    }
  }

  return null;
}

export function computeEntityMergeSuggestions(
  suggested: SuggestedEntity[],
  confirmed: Array<{
    id: string;
    name: string;
    category: EntityCategory;
    aliases: string[];
  }>
): EntityMergeSuggestion[] {
  const suggestions: EntityMergeSuggestion[] = [];
  const usedSuggestedIds = new Set<string>();

  // 1. Match suggested entities against confirmed entities first
  for (const s of suggested) {
    let best: EntityMergeSuggestion | null = null;
    for (const c of confirmed) {
      if (c.category !== s.category) continue;
      const match = matchEntityPair(s.name, s.aliases, c.name, c.aliases);
      if (match && (!best || match.confidence > best.confidence)) {
        best = {
          suggestedId: s.id,
          suggestedName: s.name,
          suggestedCategory: s.category,
          targetEntityId: c.id,
          targetName: c.name,
          reason: match.reason,
          confidence: match.confidence,
        };
      }
    }
    if (best) {
      suggestions.push(best);
      usedSuggestedIds.add(s.id);
    }
  }

  // 2. Match remaining suggested entities with each other (prefer longer/more specific name as target)
  const remaining = suggested.filter((s) => !usedSuggestedIds.has(s.id));
  const targetedOrMerged = new Set<string>();

  for (let i = 0; i < remaining.length; i++) {
    const a = remaining[i];
    if (targetedOrMerged.has(a.id)) continue;

    let bestMatch: {
      other: SuggestedEntity;
      confidence: number;
      reason: string;
    } | null = null;

    for (let j = i + 1; j < remaining.length; j++) {
      const b = remaining[j];
      if (b.category !== a.category || targetedOrMerged.has(b.id)) continue;
      const match = matchEntityPair(a.name, a.aliases, b.name, b.aliases);
      if (match && (!bestMatch || match.confidence > bestMatch.confidence)) {
        bestMatch = { other: b, ...match };
      }
    }

    if (bestMatch) {
      const b = bestMatch.other;
      // Keep the longer/multi-word name as target; on equal length keep earlier alphabetically
      const aScore = a.name.trim().length + (a.name.includes(' ') ? 10 : 0);
      const bScore = b.name.trim().length + (b.name.includes(' ') ? 10 : 0);
      const target =
        bScore > aScore || (bScore === aScore && b.name < a.name) ? b : a;
      const source = target.id === a.id ? b : a;

      suggestions.push({
        suggestedId: source.id,
        suggestedName: source.name,
        suggestedCategory: source.category,
        targetEntityId: target.id,
        targetName: target.name,
        reason: bestMatch.reason,
        confidence: bestMatch.confidence,
      });
      targetedOrMerged.add(source.id);
    }
  }

  return suggestions.sort((a, b) => b.confidence - a.confidence);
}

export function getEntityReviewBundleFromDb(
  db: Database.Database
): EntityReviewBundle {
  const suggested = getSuggestedEntitiesFromDb(db);
  const confirmedRows = db
    .prepare(
      `SELECT id, name, category, role, initials
       FROM entities
       WHERE status = 'confirmed'
       ORDER BY name ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    category: EntityCategory;
    role: string;
    initials: string;
  }>;

  const aliasStmt = db.prepare('SELECT alias FROM aliases WHERE entity_id = ?');
  const confirmed = confirmedRows.map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category,
    role: row.role,
    initials: row.initials,
    aliases: (aliasStmt.all(row.id) as Array<{ alias: string }>).map(
      (a) => a.alias
    ),
  }));

  const mergeSuggestions = computeEntityMergeSuggestions(suggested, confirmed);
  return {
    suggested,
    confirmed,
    mergeSuggestions,
  };
}

export function bulkResolveSuggestedEntitiesInDb(
  db: Database.Database,
  input: BulkEntityReviewInput
): EntityReviewBundle {
  for (const pair of input.mergePairs ?? []) {
    mergeSuggestedEntityInDb(db, pair.suggestedId, pair.targetEntityId);
  }
  if (input.confirmIds && input.confirmIds.length > 0) {
    const confirmStmt = db.prepare(
      `UPDATE entities SET status = 'confirmed' WHERE id = ?`
    );
    const tx = db.transaction((ids: string[]) => {
      for (const id of ids) confirmStmt.run(id);
    });
    tx(input.confirmIds);
  }
  if (input.ignoreIds && input.ignoreIds.length > 0) {
    const ignoreStmt = db.prepare(
      `UPDATE entities SET status = 'ignored' WHERE id = ?`
    );
    const tx = db.transaction((ids: string[]) => {
      for (const id of ids) ignoreStmt.run(id);
    });
    tx(input.ignoreIds);
  }
  return getEntityReviewBundleFromDb(db);
}
