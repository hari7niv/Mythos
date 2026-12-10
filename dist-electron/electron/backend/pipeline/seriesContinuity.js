"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSeriesSharedCanonData = getSeriesSharedCanonData;
exports.generateCrossBookCandidates = generateCrossBookCandidates;
const fs_1 = __importDefault(require("fs"));
const connection_1 = require("../db/connection");
const facts_1 = require("../facts");
function normKey(raw) {
    return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}
function readBookCanon(db, registry) {
    const metaRow = db
        .prepare('SELECT title FROM books_meta LIMIT 1')
        .get();
    const entRows = db
        .prepare(`SELECT id, name, category, role
       FROM entities
       WHERE status != 'ignored'
       ORDER BY name ASC`)
        .all();
    const aliasStmt = db.prepare('SELECT alias FROM aliases WHERE entity_id = ?');
    const entitiesById = new Map();
    const entities = entRows.map((e) => {
        const aliases = aliasStmt.all(e.id).map((a) => a.alias);
        const matchKeys = new Set([normKey(e.name)]);
        for (const a of aliases)
            matchKeys.add(normKey(a));
        const entry = {
            entityId: e.id,
            entityName: e.name,
            entityNorm: normKey(e.name),
            category: e.category,
            role: e.role || '',
            aliases,
            matchKeys,
        };
        entitiesById.set(e.id, entry);
        return entry;
    });
    const factRows = db
        .prepare(`SELECT f.id, f.entity_id, e.name AS entity_name, f.attribute, f.value, f.value_norm,
              f.certainty, f.claimed_by, f.scope, f.evidence, f.story_time, f.paragraph_id,
              p.scene_id AS scene_id, p.idx AS paragraph_idx,
              s.chapter_number AS chapter_number, s.time_mode AS time_mode
       FROM facts f
       JOIN entities e ON e.id = f.entity_id
       LEFT JOIN paragraphs p ON p.id = f.paragraph_id
       LEFT JOIN scenes s ON s.id = p.scene_id
       WHERE f.status = 'active' AND e.status != 'ignored'
       ORDER BY f.story_time ASC, f.rowid ASC`)
        .all();
    const facts = [];
    for (const r of factRows) {
        if (!(0, facts_1.isCanonFact)(r.certainty, r.claimed_by))
            continue;
        const ent = entitiesById.get(r.entity_id);
        const canonAttr = (0, facts_1.resolveCanonicalAttributeKey)(registry, r.attribute);
        facts.push({
            id: r.id,
            entityId: r.entity_id,
            entityName: r.entity_name,
            entityNorm: normKey(r.entity_name),
            matchKeys: ent ? ent.matchKeys : new Set([normKey(r.entity_name)]),
            attribute: r.attribute,
            canonAttr,
            value: r.value,
            valueNorm: (0, facts_1.normalizeValue)(canonAttr, r.value, registry),
            certainty: r.certainty,
            scope: r.scope,
            evidence: r.evidence,
            storyTime: Number(r.story_time ?? 1000),
            chapterNumber: Number(r.chapter_number ?? 1),
            sceneId: r.scene_id ?? null,
            paragraphId: r.paragraph_id ?? null,
            paragraphIdx: r.paragraph_idx ?? 1,
            timeMode: r.time_mode ?? 'present',
        });
    }
    return {
        title: metaRow?.title || 'Untitled Book',
        entities,
        facts,
    };
}
function getSeriesSharedCanonData(series, bookFilePath, registry = facts_1.DEFAULT_ATTRIBUTE_REGISTRY) {
    const books = [];
    const entityMap = new Map();
    series.bookIds.forEach((bookId, idx) => {
        const order = idx + 1;
        const fp = bookFilePath(bookId);
        if (!fs_1.default.existsSync(fp))
            return;
        const db = (0, connection_1.openBookDatabase)(fp);
        try {
            const canon = readBookCanon(db, registry);
            books.push({ bookId, title: canon.title, order });
            // Ensure each entity merges with any existing series entity sharing a name or alias
            const entityKeyById = new Map();
            for (const ent of canon.entities) {
                let matchedKey = null;
                for (const [k, existing] of entityMap.entries()) {
                    if (existing.category !== ent.category)
                        continue;
                    const existingKeys = new Set([
                        normKey(existing.name),
                        ...existing.aliases.map(normKey),
                    ]);
                    for (const mk of ent.matchKeys) {
                        if (existingKeys.has(mk)) {
                            matchedKey = k;
                            break;
                        }
                    }
                    if (matchedKey)
                        break;
                }
                const key = matchedKey || `${ent.category}::${ent.entityNorm}`;
                entityKeyById.set(ent.entityId, key);
                let entry = entityMap.get(key);
                if (!entry) {
                    entry = {
                        name: ent.entityName,
                        category: ent.category,
                        role: ent.role,
                        aliases: [...ent.aliases],
                        booksPresent: [],
                        facts: [],
                    };
                    entityMap.set(key, entry);
                }
                else {
                    for (const a of ent.aliases) {
                        if (!entry.aliases.includes(a) && normKey(a) !== normKey(entry.name)) {
                            entry.aliases.push(a);
                        }
                    }
                }
                entry.booksPresent.push({
                    bookId,
                    bookTitle: canon.title,
                    bookOrder: order,
                    entityId: ent.entityId,
                });
            }
            for (const f of canon.facts) {
                const key = entityKeyById.get(f.entityId) || `character::${f.entityNorm}`;
                const entry = entityMap.get(key);
                if (!entry)
                    continue;
                entry.facts.push({
                    bookId,
                    bookTitle: canon.title,
                    bookOrder: order,
                    globalStoryTime: order * 1_000_000 + f.storyTime,
                    attribute: f.canonAttr,
                    value: f.value,
                    scope: f.scope,
                    certainty: f.certainty,
                    evidence: f.evidence,
                    chapterNumber: f.chapterNumber,
                });
            }
        }
        finally {
            db.close();
        }
    });
    const entities = Array.from(entityMap.values()).sort((a, b) => {
        const diff = b.booksPresent.length - a.booksPresent.length;
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
    for (const e of entities) {
        e.facts.sort((a, b) => a.globalStoryTime - b.globalStoryTime);
    }
    return { series, books, entities };
}
function generateCrossBookCandidates(params) {
    const { currentBookId, currentBookDb, series, bookFilePath } = params;
    const registry = params.registry || facts_1.DEFAULT_ATTRIBUTE_REGISTRY;
    const currentOrderIdx = series.bookIds.indexOf(currentBookId);
    if (currentOrderIdx <= 0) {
        // Either not in series or Book 1 (no prior books to inherit from)
        return [];
    }
    const currentOrder = currentOrderIdx + 1;
    const decidedSigs = new Set(currentBookDb
        .prepare('SELECT issue_signature FROM decisions')
        .all().map((r) => r.issue_signature));
    const currentCanon = readBookCanon(currentBookDb, registry);
    const currentStateChanges = currentBookDb
        .prepare(`SELECT sc.entity_id, e.name AS entity_name, sc.attribute, sc.to_norm, sc.story_time
       FROM state_changes sc
       JOIN entities e ON e.id = sc.entity_id`)
        .all();
    const currentScenes = currentBookDb
        .prepare(`SELECT id, title, chapter_number, story_time, time_mode, pov_entity_id, cast_ids_json
       FROM scenes`)
        .all();
    const statusDef = (0, facts_1.resolveAttributeDefinition)(registry, 'status');
    const terminalValues = new Set((statusDef?.terminalValues || ['dead']).map((v) => v.toLowerCase()));
    const candidates = [];
    const seenSigs = new Set();
    for (let i = 0; i < currentOrderIdx; i++) {
        const priorBookId = series.bookIds[i];
        const priorOrder = i + 1;
        const priorPath = bookFilePath(priorBookId);
        if (!fs_1.default.existsSync(priorPath))
            continue;
        const priorDb = (0, connection_1.openBookDatabase)(priorPath);
        try {
            const priorCanon = readBookCanon(priorDb, registry);
            for (const curEnt of currentCanon.entities) {
                const curFacts = currentCanon.facts.filter((f) => f.entityId === curEnt.entityId);
                // Find matching facts in prior book by entity name/alias match
                const priorFactsForEnt = priorCanon.facts.filter((pf) => {
                    for (const mk of curEnt.matchKeys) {
                        if (pf.matchKeys.has(mk))
                            return true;
                    }
                    return false;
                });
                if (priorFactsForEnt.length === 0)
                    continue;
                // 1. Permanent trait conflicts across books
                const priorTraits = priorFactsForEnt.filter((pf) => {
                    const def = (0, facts_1.resolveAttributeDefinition)(registry, pf.canonAttr);
                    return def?.kind === 'trait';
                });
                const curTraits = curFacts.filter((cf) => {
                    const def = (0, facts_1.resolveAttributeDefinition)(registry, cf.canonAttr);
                    return def?.kind === 'trait';
                });
                for (const pf of priorTraits) {
                    for (const cf of curTraits) {
                        if (cf.canonAttr !== pf.canonAttr)
                            continue;
                        if (cf.valueNorm === pf.valueNorm)
                            continue;
                        // Skip if current book has a state change explaining the transition to cf.valueNorm
                        const explained = currentStateChanges.some((sc) => (sc.entity_id === curEnt.entityId ||
                            curEnt.matchKeys.has(normKey(sc.entity_name))) &&
                            (0, facts_1.resolveCanonicalAttributeKey)(registry, sc.attribute) ===
                                cf.canonAttr &&
                            sc.to_norm === cf.valueNorm &&
                            sc.story_time <= cf.storyTime);
                        if (explained)
                            continue;
                        const attrDef = (0, facts_1.resolveAttributeDefinition)(registry, cf.canonAttr);
                        const attrLabel = attrDef?.label || cf.canonAttr;
                        const sig = `series::${curEnt.entityNorm}::${cf.canonAttr}::${priorBookId}:${pf.id}::${currentBookId}:${cf.id}`;
                        if (decidedSigs.has(sig) || seenSigs.has(sig))
                            continue;
                        seenSigs.add(sig);
                        candidates.push({
                            signature: sig,
                            kind: 'trait_conflict',
                            entityId: curEnt.entityId,
                            entityName: curEnt.entityName,
                            attribute: cf.canonAttr,
                            attributeLabel: attrLabel,
                            factAId: pf.id,
                            factBId: cf.id,
                            valueA: pf.value,
                            valueB: cf.value,
                            evidenceA: pf.evidence,
                            evidenceB: cf.evidence,
                            sceneAId: pf.sceneId,
                            sceneBId: cf.sceneId,
                            chapterA: pf.chapterNumber,
                            chapterB: cf.chapterNumber,
                            paragraphAId: pf.paragraphId,
                            paragraphBId: cf.paragraphId,
                            paragraphAIdx: pf.paragraphIdx ?? 1,
                            paragraphBIdx: cf.paragraphIdx ?? 1,
                            storyTimeA: priorOrder * 1_000_000 + pf.storyTime,
                            storyTimeB: currentOrder * 1_000_000 + cf.storyTime,
                            surroundingContextA: `Book ${priorOrder} (${priorCanon.title}), Ch. ${pf.chapterNumber}: ${pf.evidence}`,
                            surroundingContextB: `Book ${currentOrder} (Ch. ${cf.chapterNumber}): ${cf.evidence}`,
                            deterministicReason: `Across series: ${curEnt.entityName} had ${attrLabel} "${pf.value}" in Book ${priorOrder} (${priorCanon.title}, Ch. ${pf.chapterNumber}), which conflicts with "${cf.value}" in Book ${currentOrder} (Ch. ${cf.chapterNumber}).`,
                            sourceBookId: priorBookId,
                            sourceBookTitle: priorCanon.title,
                            sourceBookOrder: priorOrder,
                        });
                    }
                }
                // 2. Terminal state (dead) in prior book followed by present-time appearance in current book
                const priorStatusFacts = priorFactsForEnt.filter((pf) => pf.canonAttr === 'status');
                const latestPriorStatus = priorStatusFacts.length > 0
                    ? priorStatusFacts[priorStatusFacts.length - 1]
                    : null;
                if (latestPriorStatus &&
                    terminalValues.has(latestPriorStatus.valueNorm)) {
                    const presentScenes = currentScenes.filter((sc) => sc.time_mode === 'present');
                    for (const sc of presentScenes) {
                        let castIds = [];
                        try {
                            castIds = JSON.parse(sc.cast_ids_json || '[]');
                        }
                        catch {
                            castIds = [];
                        }
                        const actingFact = curFacts.find((cf) => cf.sceneId === sc.id &&
                            !terminalValues.has(cf.valueNorm));
                        const inScene = sc.pov_entity_id === curEnt.entityId ||
                            castIds.includes(curEnt.entityId) ||
                            Boolean(actingFact);
                        if (!inScene)
                            continue;
                        const sig = `series::${curEnt.entityNorm}::status::${priorBookId}:${latestPriorStatus.id}::${currentBookId}:${actingFact?.id || sc.id}`;
                        if (decidedSigs.has(sig) || seenSigs.has(sig))
                            continue;
                        seenSigs.add(sig);
                        const evidenceB = actingFact?.evidence ||
                            `${curEnt.entityName} active in Book ${currentOrder}, Scene "${sc.title}"`;
                        candidates.push({
                            signature: sig,
                            kind: 'terminal_presence',
                            entityId: curEnt.entityId,
                            entityName: curEnt.entityName,
                            attribute: 'status',
                            attributeLabel: statusDef?.label || 'Status',
                            factAId: latestPriorStatus.id,
                            factBId: actingFact?.id ?? null,
                            valueA: latestPriorStatus.value,
                            valueB: actingFact?.value || 'alive/active',
                            evidenceA: latestPriorStatus.evidence,
                            evidenceB,
                            sceneAId: latestPriorStatus.sceneId,
                            sceneBId: sc.id,
                            chapterA: latestPriorStatus.chapterNumber,
                            chapterB: sc.chapter_number,
                            paragraphAId: latestPriorStatus.paragraphId,
                            paragraphBId: actingFact?.paragraphId ?? null,
                            paragraphAIdx: latestPriorStatus.paragraphIdx ?? 1,
                            paragraphBIdx: actingFact?.paragraphIdx ?? 1,
                            storyTimeA: priorOrder * 1_000_000 + latestPriorStatus.storyTime,
                            storyTimeB: currentOrder * 1_000_000 + sc.story_time,
                            surroundingContextA: `Book ${priorOrder} (${priorCanon.title}), Ch. ${latestPriorStatus.chapterNumber}: ${latestPriorStatus.evidence}`,
                            surroundingContextB: `Book ${currentOrder} (Ch. ${sc.chapter_number}): ${evidenceB}`,
                            deterministicReason: `Across series: ${curEnt.entityName} was "${latestPriorStatus.value}" in Book ${priorOrder} (${priorCanon.title}, Ch. ${latestPriorStatus.chapterNumber}), yet appears alive in Book ${currentOrder} (Ch. ${sc.chapter_number}).`,
                            sourceBookId: priorBookId,
                            sourceBookTitle: priorCanon.title,
                            sourceBookOrder: priorOrder,
                        });
                    }
                }
            }
        }
        finally {
            priorDb.close();
        }
    }
    return candidates;
}
