import type Database from 'better-sqlite3';
import type { EntityCategory, SuggestedEntity } from '../../../src/types/studio';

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
