"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSuggestedEntitiesFromDb = getSuggestedEntitiesFromDb;
exports.confirmSuggestedEntityInDb = confirmSuggestedEntityInDb;
exports.mergeSuggestedEntityInDb = mergeSuggestedEntityInDb;
exports.ignoreSuggestedEntityInDb = ignoreSuggestedEntityInDb;
function getSuggestedEntitiesFromDb(db) {
    const rows = db
        .prepare(`SELECT id, name, category, source_paragraph_id
       FROM entities
       WHERE status = 'suggested'
       ORDER BY name ASC`)
        .all();
    const aliasStmt = db.prepare('SELECT alias FROM aliases WHERE entity_id = ?');
    return rows.map((r) => {
        const aliases = aliasStmt.all(r.id).map((a) => a.alias);
        return {
            id: r.id,
            name: r.name,
            category: r.category,
            sourceParagraphId: r.source_paragraph_id,
            aliases,
        };
    });
}
function confirmSuggestedEntityInDb(db, entityId) {
    db.prepare(`UPDATE entities SET status = 'confirmed' WHERE id = ?`).run(entityId);
    return getSuggestedEntitiesFromDb(db);
}
function mergeSuggestedEntityInDb(db, suggestedId, targetEntityId) {
    if (suggestedId === targetEntityId) {
        return confirmSuggestedEntityInDb(db, suggestedId);
    }
    const tx = db.transaction(() => {
        const suggested = db
            .prepare('SELECT id, name FROM entities WHERE id = ?')
            .get(suggestedId);
        const target = db
            .prepare('SELECT id FROM entities WHERE id = ?')
            .get(targetEntityId);
        if (!suggested || !target)
            return;
        // Move facts, relationships, event_participants, and aliases to target
        db.prepare('UPDATE facts SET entity_id = ? WHERE entity_id = ?').run(targetEntityId, suggestedId);
        db.prepare('UPDATE facts SET claimed_by = ? WHERE claimed_by = ?').run(targetEntityId, suggestedId);
        db.prepare('UPDATE relationships SET a_id = ? WHERE a_id = ?').run(targetEntityId, suggestedId);
        db.prepare('UPDATE relationships SET b_id = ? WHERE b_id = ?').run(targetEntityId, suggestedId);
        const participantRows = db
            .prepare('SELECT event_id, role FROM event_participants WHERE entity_id = ?')
            .all(suggestedId);
        const insertPart = db.prepare('INSERT OR IGNORE INTO event_participants (event_id, entity_id, role) VALUES (?, ?, ?)');
        for (const p of participantRows) {
            insertPart.run(p.event_id, targetEntityId, p.role);
        }
        db.prepare('DELETE FROM event_participants WHERE entity_id = ?').run(suggestedId);
        const aliasRows = db
            .prepare('SELECT alias FROM aliases WHERE entity_id = ?')
            .all(suggestedId);
        const insertAlias = db.prepare('INSERT OR IGNORE INTO aliases (entity_id, alias) VALUES (?, ?)');
        insertAlias.run(targetEntityId, suggested.name);
        for (const a of aliasRows) {
            insertAlias.run(targetEntityId, a.alias);
        }
        db.prepare('UPDATE scenes SET pov_entity_id = ? WHERE pov_entity_id = ?').run(targetEntityId, suggestedId);
        db.prepare('UPDATE scenes SET location_entity_id = ? WHERE location_entity_id = ?').run(targetEntityId, suggestedId);
        db.prepare('DELETE FROM entities WHERE id = ?').run(suggestedId);
    });
    tx();
    return getSuggestedEntitiesFromDb(db);
}
function ignoreSuggestedEntityInDb(db, entityId) {
    const tx = db.transaction(() => {
        db.prepare(`UPDATE entities SET status = 'ignored' WHERE id = ?`).run(entityId);
    });
    tx();
    return getSuggestedEntitiesFromDb(db);
}
