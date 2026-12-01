"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.estimateTokens = estimateTokens;
exports.buildExtractionContextPack = buildExtractionContextPack;
const storyTime_1 = require("../db/storyTime");
const summaries_1 = require("./summaries");
const MAX_TOKENS_BUDGET = 2500;
const CHARS_PER_TOKEN = 4;
const MAX_CHARS_BUDGET = MAX_TOKENS_BUDGET * CHARS_PER_TOKEN; // 10,000 chars
function estimateTokens(text) {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}
/**
 * Builds a bounded (< ~2,500 tokens) context pack for extracting structured facts,
 * events, relationships, and state changes from a single target paragraph.
 */
function buildExtractionContextPack(db, sceneId, paragraphIdx, paragraphText) {
    const sceneRow = db
        .prepare(`SELECT id, chapter_id, title, chapter_number, story_time, time_mode,
              pov_entity_id, location_entity_id, cast_ids_json
       FROM scenes WHERE id = ?`)
        .get(sceneId);
    const prevRows = db
        .prepare(`SELECT idx, text FROM paragraphs
       WHERE scene_id = ? AND idx < ?
       ORDER BY idx DESC LIMIT 3`)
        .all(sceneId, paragraphIdx);
    const previousParagraphs = [...prevRows].reverse();
    const entityRows = db
        .prepare(`SELECT id, name, category FROM entities WHERE status != 'ignored' ORDER BY name ASC`)
        .all();
    const aliasRows = db
        .prepare('SELECT entity_id, alias FROM aliases')
        .all();
    const aliasesByEntity = new Map();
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
    let chapterSummary = null;
    if (sceneRow?.chapter_id) {
        const sumRow = db
            .prepare('SELECT summary FROM chapter_summaries WHERE chapter_id = ?')
            .get(sceneRow.chapter_id);
        if (sumRow?.summary) {
            chapterSummary = sumRow.summary;
        }
    }
    // Determine entities mentioned in this scene (cast + POV + location + text mentions)
    const mentionedIds = new Set();
    if (sceneRow?.pov_entity_id)
        mentionedIds.add(sceneRow.pov_entity_id);
    if (sceneRow?.location_entity_id)
        mentionedIds.add(sceneRow.location_entity_id);
    if (sceneRow?.cast_ids_json) {
        try {
            const cast = JSON.parse(sceneRow.cast_ids_json);
            cast.forEach((id) => mentionedIds.add(id));
        }
        catch {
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
    const previousChapterEndStates = (0, summaries_1.getPreviousChaptersEndStateLines)(db, storyTime, sceneRow?.chapter_id);
    const knownFactsSnapshot = [];
    for (const entId of mentionedIds) {
        const entName = entityNameById.get(entId);
        if (!entName)
            continue;
        const snap = (0, storyTime_1.getStateAtFromDb)(db, entId, storyTime);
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
    const sections = [
        `SCENE: Ch. ${sceneMeta.chapterNumber} "${sceneMeta.title}" | time_mode=${sceneMeta.timeMode} | story_time=${sceneMeta.storyTime}${povName ? ` | POV=${povName}` : ''}${locationName ? ` | Location=${locationName}` : ''}`,
    ];
    if (previousChapterEndStates.length > 0) {
        sections.push(`PREVIOUS CHAPTERS END STATES (STORY ORDER):\n${previousChapterEndStates
            .slice(-5)
            .join('\n')
            .slice(0, 1400)}`);
    }
    if (chapterSummary) {
        sections.push(`CHAPTER SUMMARY SO FAR: ${chapterSummary.slice(0, 600)}`);
    }
    if (entityRoster.length > 0) {
        const rosterLines = entityRoster
            .slice(0, 30)
            .map((e) => `- ${e.id}: ${e.name} (${e.category})${e.aliases.length > 0 ? ` [aliases: ${e.aliases.join(', ')}]` : ''}`)
            .join('\n');
        sections.push(`ENTITY ROSTER:\n${rosterLines}`);
    }
    if (knownFactsSnapshot.length > 0) {
        const factLines = knownFactsSnapshot
            .slice(0, 12)
            .map((s) => `- ${s.entityName} (${s.entityId}): ${s.facts
            .map((f) => `${f.attribute}=${f.value} (${f.certainty})`)
            .join('; ')}`)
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
