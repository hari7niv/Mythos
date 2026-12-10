"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExtractionOutputSchema = void 0;
exports.normalizeWhitespace = normalizeWhitespace;
exports.isEvidenceGrounded = isEvidenceGrounded;
exports.normalizeFactValue = normalizeFactValue;
exports.extractAndPersistParagraph = extractAndPersistParagraph;
const crypto_1 = __importDefault(require("crypto"));
const zod_1 = require("zod");
const issues_1 = require("../db/issues");
const facts_1 = require("../facts");
const errors_1 = require("../providers/errors");
const timeouts_1 = require("../providers/timeouts");
const contextPack_1 = require("./contextPack");
exports.ExtractionOutputSchema = zod_1.z.object({
    entities_mentioned: zod_1.z.array(zod_1.z.object({
        surface: zod_1.z.string().min(1),
        resolved_entity_id: zod_1.z.string().nullable(),
        category: zod_1.z.enum(['character', 'location', 'faction', 'artifact']),
    })),
    facts: zod_1.z.array(zod_1.z.object({
        entity: zod_1.z.string().min(1),
        attribute: zod_1.z.string().min(1),
        value: zod_1.z.string().min(1),
        scope: zod_1.z.enum(['permanent', 'current', 'past']),
        certainty: zod_1.z.enum(['stated', 'implied', 'claim', 'belief']),
        claimed_by: zod_1.z.string().nullable(),
        evidence: zod_1.z.string().min(1),
    })),
    events: zod_1.z.array(zod_1.z.object({
        title: zod_1.z.string().min(1),
        summary: zod_1.z.string().min(1),
        participants: zod_1.z.array(zod_1.z.string()),
        location: zod_1.z.string().nullable(),
    })),
    relationships: zod_1.z.array(zod_1.z.object({
        a: zod_1.z.string().min(1),
        b: zod_1.z.string().min(1),
        type: zod_1.z.string().min(1),
        directed: zod_1.z.boolean(),
        evidence: zod_1.z.string().min(1),
    })),
    state_changes: zod_1.z.array(zod_1.z.object({
        entity: zod_1.z.string().min(1),
        attribute: zod_1.z.string().min(1),
        from: zod_1.z.string().nullable(),
        to: zod_1.z.string().min(1),
        evidence: zod_1.z.string().min(1),
    })),
});
function normalizeWhitespace(text) {
    return text.replace(/\s+/g, ' ').trim();
}
function isEvidenceGrounded(paragraphText, evidence) {
    const normPara = normalizeWhitespace(paragraphText).toLowerCase();
    const normEv = normalizeWhitespace(evidence).toLowerCase();
    if (!normEv || normEv.length < 2)
        return false;
    return normPara.includes(normEv);
}
function normalizeFactValue(val) {
    return normalizeWhitespace(val).toLowerCase();
}
function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++)
        dp[i][0] = i;
    for (let j = 0; j <= n; j++)
        dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[m][n];
}
function makeInitials(name) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0)
        return '?';
    if (parts.length === 1)
        return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
const EXTRACTION_SYSTEM_PROMPT = [
    'You are a read-only continuity extractor for a fiction manuscript.',
    'Extract ONLY what the target paragraph explicitly states or strongly implies.',
    'Rules:',
    '1. Dialogue claims MUST use certainty="claim" and set claimed_by to the speaker name or entity id.',
    '2. Narrator statements use certainty="stated" or "implied" with claimed_by=null.',
    '3. Ignore metaphors, similes, and hypotheticals.',
    '4. Use null when unsure (resolved_entity_id, claimed_by, location, from).',
    '5. Every evidence field MUST be an exact verbatim substring of the TARGET PARAGRAPH.',
].join('\n');
const QUICK_EXTRACTION_SYSTEM_PROMPT = [
    EXTRACTION_SYSTEM_PROMPT,
    '6. QUICK SCAN MODE: focus strictly on characters/locations mentioned and trait/status/location facts (return empty arrays [] for events and relationships).',
].join('\n');
async function extractAndPersistParagraph(params) {
    const { db, provider, model, sceneId, paragraphId, paragraphIdx, textHash, roleConfig } = params;
    const isQuickMode = params.mode === 'quick';
    const systemPrompt = isQuickMode
        ? QUICK_EXTRACTION_SYSTEM_PROMPT
        : EXTRACTION_SYSTEM_PROMPT;
    const registry = params.registry || facts_1.DEFAULT_ATTRIBUTE_REGISTRY;
    const pRow = db
        .prepare('SELECT id, text, text_hash FROM paragraphs WHERE id = ? AND scene_id = ?')
        .get(paragraphId, sceneId);
    if (!pRow || pRow.text_hash !== textHash) {
        return {
            extracted: false,
            failureKind: 'stale',
            droppedUngroundedCount: 0,
            factsWritten: 0,
            eventsWritten: 0,
            relationshipsWritten: 0,
            suggestedCreated: 0,
        };
    }
    const baseCtxLen = roleConfig?.contextLength ?? 8192;
    const scale = typeof params.contextScale === 'number' && params.contextScale > 0
        ? Math.min(1, params.contextScale)
        : 1;
    const initialCtxLen = scale < 1 ? Math.max(1200, Math.round(baseCtxLen * scale)) : baseCtxLen;
    const maxOutTokens = roleConfig?.maxOutputTokens ?? timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS;
    const temp = roleConfig?.temperature ?? 0.1;
    const timeoutMs = params.timeoutOverrideMs ??
        roleConfig?.requestTimeoutMs ??
        timeouts_1.DEFAULT_COLD_START_TIMEOUT_MS;
    const structuredOutputMode = roleConfig?.structuredOutputMode ?? 'auto';
    const keepAlive = roleConfig?.keepAlive;
    let contextPack = (0, contextPack_1.buildExtractionContextPack)(db, sceneId, paragraphIdx, pRow.text, {
        contextLength: initialCtxLen,
        maxOutputTokens: maxOutTokens,
        schemaTokens: 550,
    });
    let rawOutput = null;
    try {
        rawOutput = await provider.generateJSON(exports.ExtractionOutputSchema, [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: contextPack.promptText },
        ], {
            model,
            temperature: temp,
            maxTokens: maxOutTokens,
            contextLength: initialCtxLen,
            timeoutMs,
            structuredOutputMode,
            keepAlive,
            signal: params.signal,
        });
    }
    catch (err) {
        if (err instanceof errors_1.ProviderClassifiedError &&
            err.kind === 'context-overflow') {
            const smallerCtxLen = Math.max(1200, Math.floor(initialCtxLen * 0.5));
            contextPack = (0, contextPack_1.buildExtractionContextPack)(db, sceneId, paragraphIdx, pRow.text, {
                contextLength: smallerCtxLen,
                maxOutputTokens: Math.min(maxOutTokens, timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS),
                schemaTokens: 550,
            });
            rawOutput = await provider.generateJSON(exports.ExtractionOutputSchema, [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: contextPack.promptText },
            ], {
                model,
                temperature: temp,
                maxTokens: Math.min(maxOutTokens, timeouts_1.DEFAULT_EXTRACTION_MAX_OUTPUT_TOKENS),
                contextLength: smallerCtxLen,
                timeoutMs,
                structuredOutputMode,
                keepAlive,
                signal: params.signal,
            });
        }
        else {
            throw err;
        }
    }
    if (!rawOutput) {
        return {
            extracted: false,
            failureKind: 'invalid-output',
            droppedUngroundedCount: 0,
            factsWritten: 0,
            eventsWritten: 0,
            relationshipsWritten: 0,
            suggestedCreated: 0,
        };
    }
    // Grounding check against target paragraph text (after whitespace normalization)
    let droppedUngroundedCount = 0;
    const groundedFacts = rawOutput.facts.filter((f) => {
        const ok = isEvidenceGrounded(pRow.text, f.evidence);
        if (!ok)
            droppedUngroundedCount += 1;
        return ok;
    });
    const groundedRelationships = rawOutput.relationships.filter((r) => {
        const ok = isEvidenceGrounded(pRow.text, r.evidence);
        if (!ok)
            droppedUngroundedCount += 1;
        return ok;
    });
    const groundedStateChanges = rawOutput.state_changes.filter((sc) => {
        const ok = isEvidenceGrounded(pRow.text, sc.evidence);
        if (!ok)
            droppedUngroundedCount += 1;
        return ok;
    });
    if (droppedUngroundedCount > 0) {
        (params.logger || console.warn)(`[Extraction] Dropped ${droppedUngroundedCount} ungrounded extraction item(s) for paragraph ${paragraphId}`);
    }
    let factsWritten = 0;
    let eventsWritten = 0;
    let relationshipsWritten = 0;
    let suggestedCreated = 0;
    const changedEntityIdsSet = new Set();
    const changedFactIds = [];
    const changedEventIds = [];
    const changedRelationshipIds = [];
    let removedEventIds = [];
    let removedRelationshipIds = [];
    // Single atomic transaction: delete previous derived rows, resolve entities, insert new rows
    const tx = db.transaction(() => {
        // Re-check paragraph hash inside transaction so stale job never overwrites newer edit
        const latestPara = db
            .prepare('SELECT text_hash FROM paragraphs WHERE id = ?')
            .get(paragraphId);
        if (!latestPara || latestPara.text_hash !== textHash) {
            return;
        }
        const sceneRow = db
            .prepare('SELECT story_time, chapter_number, location_entity_id FROM scenes WHERE id = ?')
            .get(sceneId);
        const storyTime = sceneRow?.story_time ?? 1000;
        const chapterNumber = sceneRow?.chapter_number ?? 1;
        // 1. Delete previous derived rows for this paragraph_id (preserve user-flagged manual events + issue lifecycle)
        const oldFacts = db
            .prepare('SELECT id FROM facts WHERE paragraph_id = ?')
            .all(paragraphId);
        const oldFactIds = oldFacts.map((f) => f.id);
        removedEventIds = db
            .prepare(`SELECT id FROM events WHERE paragraph_id = ? AND origin != 'user'`)
            .all(paragraphId).map((r) => r.id);
        removedRelationshipIds = db
            .prepare('SELECT id FROM relationships WHERE paragraph_id = ?')
            .all(paragraphId).map((r) => r.id);
        db.prepare('DELETE FROM facts WHERE paragraph_id = ?').run(paragraphId);
        db.prepare('DELETE FROM state_changes WHERE paragraph_id = ?').run(paragraphId);
        db.prepare(`DELETE FROM events WHERE paragraph_id = ? AND origin != 'user'`).run(paragraphId);
        db.prepare('DELETE FROM relationships WHERE paragraph_id = ?').run(paragraphId);
        // Clean up stale unconfirmed suggested entities solely created by this paragraph
        db.prepare(`DELETE FROM entities
       WHERE status = 'suggested'
         AND source_paragraph_id = ?
         AND id NOT IN (SELECT entity_id FROM facts)
         AND id NOT IN (SELECT a_id FROM relationships)
         AND id NOT IN (SELECT b_id FROM relationships)
         AND id NOT IN (SELECT entity_id FROM event_participants)`).run(paragraphId);
        // Load current entities & aliases for resolution
        const entityRows = db
            .prepare('SELECT id, name, category, status FROM entities')
            .all();
        const aliasRows = db
            .prepare('SELECT entity_id, alias FROM aliases')
            .all();
        const ignoredNames = new Set();
        const activeEntities = [];
        const aliasesByEnt = new Map();
        for (const a of aliasRows) {
            const list = aliasesByEnt.get(a.entity_id) || [];
            list.push(a.alias);
            aliasesByEnt.set(a.entity_id, list);
        }
        for (const e of entityRows) {
            const al = aliasesByEnt.get(e.id) || [];
            if (e.status === 'ignored') {
                ignoredNames.add(e.name.toLowerCase());
                al.forEach((a) => ignoredNames.add(a.toLowerCase()));
            }
            else {
                activeEntities.push({
                    id: e.id,
                    name: e.name,
                    category: e.category,
                    aliases: al,
                });
            }
        }
        // Index explicit LLM hints from entities_mentioned
        const hintBySurface = new Map();
        for (const m of rawOutput.entities_mentioned) {
            hintBySurface.set(m.surface.trim().toLowerCase(), {
                resolvedId: m.resolved_entity_id,
                category: m.category,
            });
        }
        const insertEntity = db.prepare(`
      INSERT INTO entities (id, name, category, color, notes, role, initials, data_json, status, source_paragraph_id)
      VALUES (@id, @name, @category, '#52525B', '', @role, @initials, '{}', 'suggested', @source_paragraph_id)
    `);
        const insertAlias = db.prepare('INSERT OR IGNORE INTO aliases (entity_id, alias) VALUES (?, ?)');
        const resolveEntity = (surfaceRaw, fallbackCategory = 'character') => {
            const surface = normalizeWhitespace(surfaceRaw);
            if (!surface)
                return null;
            const lower = surface.toLowerCase();
            if (ignoredNames.has(lower))
                return null;
            // 0. Check explicit resolved_entity_id hint if valid
            const hint = hintBySurface.get(lower);
            if (hint?.resolvedId) {
                const direct = activeEntities.find((e) => e.id === hint.resolvedId);
                if (direct)
                    return direct.id;
            }
            // 1. Exact id match
            const byId = activeEntities.find((e) => e.id.toLowerCase() === lower);
            if (byId)
                return byId.id;
            // 2. Exact name or alias match
            for (const ent of activeEntities) {
                if (ent.name.toLowerCase() === lower)
                    return ent.id;
                if (ent.aliases.some((a) => a.toLowerCase() === lower))
                    return ent.id;
            }
            // 3. Fuzzy match: unique token containment or Levenshtein <= 2 for len >= 4
            const tokenMatches = activeEntities.filter((ent) => {
                const nameTokens = ent.name.toLowerCase().split(/\s+/);
                if (nameTokens.includes(lower))
                    return true;
                return ent.aliases.some((a) => a.toLowerCase().split(/\s+/).includes(lower));
            });
            if (tokenMatches.length === 1) {
                return tokenMatches[0].id;
            }
            if (lower.length >= 4) {
                let bestId = null;
                let bestDist = 3;
                for (const ent of activeEntities) {
                    const candidates = [ent.name, ...ent.aliases];
                    for (const cand of candidates) {
                        const cLow = cand.toLowerCase();
                        if (Math.abs(cLow.length - lower.length) > 2)
                            continue;
                        const d = levenshtein(lower, cLow);
                        if (d <= 2 && d < bestDist) {
                            bestDist = d;
                            bestId = ent.id;
                        }
                    }
                }
                if (bestId)
                    return bestId;
            }
            // 4. Create 'suggested' entity awaiting writer confirmation
            const newId = `ent_sug_${crypto_1.default.randomUUID().slice(0, 8)}`;
            const category = hint?.category || fallbackCategory;
            insertEntity.run({
                id: newId,
                name: surface,
                category,
                role: `Detected in Ch. ${chapterNumber}`,
                initials: makeInitials(surface),
                source_paragraph_id: paragraphId,
            });
            insertAlias.run(newId, surface);
            activeEntities.push({
                id: newId,
                name: surface,
                category,
                aliases: [surface],
            });
            suggestedCreated += 1;
            return newId;
        };
        // Resolve all mentioned entities upfront so suggestions are created even if no facts attached
        for (const mentioned of rawOutput.entities_mentioned) {
            const id = resolveEntity(mentioned.surface, mentioned.category);
            if (id)
                changedEntityIdsSet.add(id);
        }
        const createdFactIds = [];
        const usedFactIds = new Set();
        const makeDeterministicFactId = (prefix, seed) => {
            const hash = crypto_1.default
                .createHash('sha256')
                .update(seed, 'utf8')
                .digest('hex')
                .slice(0, 12);
            let cand = `${prefix}${hash}`;
            let suffix = 2;
            while (usedFactIds.has(cand)) {
                cand = `${prefix}${hash}_${suffix++}`;
            }
            usedFactIds.add(cand);
            return cand;
        };
        for (const fact of groundedFacts) {
            const entityId = resolveEntity(fact.entity, 'character');
            if (!entityId)
                continue;
            const claimerId = fact.claimed_by
                ? resolveEntity(fact.claimed_by, 'character')
                : null;
            const attrClean = normalizeWhitespace(fact.attribute);
            const valClean = normalizeWhitespace(fact.value);
            const canonicalAttr = (0, facts_1.resolveCanonicalAttributeKey)(registry, attrClean);
            const valNorm = (0, facts_1.normalizeValue)(attrClean, valClean, registry);
            const factId = makeDeterministicFactId('fact_', `${paragraphId}::${entityId}::${canonicalAttr}::${valNorm}::${fact.certainty}::${claimerId ?? ''}`);
            const factRes = (0, facts_1.upsertFact)(db, {
                id: factId,
                entityId,
                attribute: attrClean,
                value: valClean,
                certainty: fact.certainty,
                claimedBy: claimerId,
                paragraphId,
                sourceHash: textHash,
                storyTime,
                scope: fact.scope,
                evidence: normalizeWhitespace(fact.evidence),
            }, registry);
            changedEntityIdsSet.add(entityId);
            changedFactIds.push(factId, ...factRes.supersededIds);
            createdFactIds.push(factId);
            factsWritten += 1;
        }
        const insertStateChangeStmt = db.prepare(`
      INSERT OR REPLACE INTO state_changes (
        id, entity_id, attribute, from_value, from_norm, to_value, to_norm,
        paragraph_id, scene_id, story_time, evidence
      ) VALUES (
        @id, @entity_id, @attribute, @from_value, @from_norm, @to_value, @to_norm,
        @paragraph_id, @scene_id, @story_time, @evidence
      )
    `);
        for (const sc of groundedStateChanges) {
            const entityId = resolveEntity(sc.entity, 'character');
            if (!entityId)
                continue;
            const attrClean = normalizeWhitespace(sc.attribute);
            const toClean = normalizeWhitespace(sc.to);
            const fromClean = sc.from ? normalizeWhitespace(sc.from) : null;
            const canonicalAttr = (0, facts_1.resolveCanonicalAttributeKey)(registry, attrClean);
            const toNorm = (0, facts_1.normalizeValue)(attrClean, toClean, registry);
            const fromNorm = fromClean
                ? (0, facts_1.normalizeValue)(attrClean, fromClean, registry)
                : null;
            const factId = makeDeterministicFactId('fact_sc_', `${paragraphId}::${entityId}::${canonicalAttr}::${toNorm}`);
            const scRes = (0, facts_1.upsertFact)(db, {
                id: factId,
                entityId,
                attribute: attrClean,
                value: toClean,
                certainty: 'stated',
                claimedBy: null,
                paragraphId,
                sourceHash: textHash,
                storyTime,
                scope: 'current',
                evidence: normalizeWhitespace(sc.evidence),
                explicitSupersede: true,
            }, registry);
            changedEntityIdsSet.add(entityId);
            changedFactIds.push(factId, ...scRes.supersededIds);
            insertStateChangeStmt.run({
                id: `sc_${factId}`,
                entity_id: entityId,
                attribute: canonicalAttr,
                from_value: fromClean,
                from_norm: fromNorm,
                to_value: toClean,
                to_norm: toNorm,
                paragraph_id: paragraphId,
                scene_id: sceneId,
                story_time: storyTime,
                evidence: normalizeWhitespace(sc.evidence),
            });
            createdFactIds.push(factId);
            factsWritten += 1;
        }
        (0, issues_1.autoCloseVanishedIssuesForParagraph)(db, paragraphId, oldFactIds, createdFactIds, pRow.text);
        const insertEvent = db.prepare(`
      INSERT INTO events (
        id, scene_id, paragraph_id, title, summary, story_time, location_id,
        chapter_number, track, color, order_index, origin, paragraph_idx
      ) VALUES (
        @id, @scene_id, @paragraph_id, @title, @summary, @story_time, @location_id,
        @chapter_number, 'Extracted event', '#2F5D62', @order_index, 'extracted', @paragraph_idx
      )
    `);
        const insertEventParticipant = db.prepare('INSERT OR IGNORE INTO event_participants (event_id, entity_id, role) VALUES (?, ?, ?)');
        if (!isQuickMode) {
            rawOutput.events.forEach((ev, idx) => {
                const eventId = `ev_${crypto_1.default.randomUUID().slice(0, 10)}`;
                const locId = ev.location ? resolveEntity(ev.location, 'location') : sceneRow?.location_entity_id ?? null;
                insertEvent.run({
                    id: eventId,
                    scene_id: sceneId,
                    paragraph_id: paragraphId,
                    title: normalizeWhitespace(ev.title),
                    summary: normalizeWhitespace(ev.summary),
                    story_time: storyTime + idx * 1e-4,
                    location_id: locId,
                    chapter_number: chapterNumber,
                    order_index: paragraphIdx * 10 + idx,
                    paragraph_idx: paragraphIdx,
                });
                for (const participant of ev.participants) {
                    const pid = resolveEntity(participant, 'character');
                    if (pid) {
                        insertEventParticipant.run(eventId, pid, 'participant');
                        changedEntityIdsSet.add(pid);
                    }
                }
                changedEventIds.push(eventId);
                eventsWritten += 1;
            });
        }
        const insertRel = db.prepare(`
      INSERT INTO relationships (
        id, a_id, b_id, type, directed, from_story_time, to_story_time,
        paragraph_id, evidence, label, is_secret
      ) VALUES (
        @id, @a_id, @b_id, @type, @directed, @from_story_time, NULL,
        @paragraph_id, @evidence, @label, 0
      )
    `);
        if (!isQuickMode) {
            for (const rel of groundedRelationships) {
                const aId = resolveEntity(rel.a, 'character');
                const bId = resolveEntity(rel.b, 'character');
                if (!aId || !bId || aId === bId)
                    continue;
                const relId = `rel_${crypto_1.default.randomUUID().slice(0, 10)}`;
                const cleanType = normalizeWhitespace(rel.type);
                insertRel.run({
                    id: relId,
                    a_id: aId,
                    b_id: bId,
                    type: cleanType,
                    directed: rel.directed ? 1 : 0,
                    from_story_time: storyTime,
                    paragraph_id: paragraphId,
                    evidence: normalizeWhitespace(rel.evidence),
                    label: cleanType,
                });
                changedEntityIdsSet.add(aId);
                changedEntityIdsSet.add(bId);
                changedRelationshipIds.push(relId);
                relationshipsWritten += 1;
            }
        }
        db.prepare(`UPDATE paragraphs
       SET analyzed_hash = ?, status = 'analyzed'
       WHERE id = ? AND text_hash = ?`).run(textHash, paragraphId, textHash);
    });
    tx();
    return {
        extracted: true,
        droppedUngroundedCount,
        factsWritten,
        eventsWritten,
        relationshipsWritten,
        suggestedCreated,
        changedEntityIds: Array.from(changedEntityIdsSet),
        changedFactIds: Array.from(new Set(changedFactIds)),
        changedEventIds,
        changedRelationshipIds,
        removedEventIds,
        removedRelationshipIds,
    };
}
