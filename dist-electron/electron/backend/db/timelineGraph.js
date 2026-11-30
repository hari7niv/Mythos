"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.queryTimelineEventsInDb = queryTimelineEventsInDb;
exports.createManualEventInDb = createManualEventInDb;
exports.updateEventInDb = updateEventInDb;
exports.reorderEventsInDb = reorderEventsInDb;
exports.getDerivedRelationshipGraphInDb = getDerivedRelationshipGraphInDb;
const crypto_1 = __importDefault(require("crypto"));
const facts_1 = require("../facts");
const storyTime_1 = require("./storyTime");
function parseStringArray(json) {
    if (!json)
        return [];
    try {
        const parsed = JSON.parse(json);
        return Array.isArray(parsed) ? parsed.map(String) : [];
    }
    catch {
        return [];
    }
}
function queryTimelineEventsInDb(db, filter = {}) {
    const orderMode = filter.orderMode || 'story';
    const entityRows = db
        .prepare(`SELECT id, name, category, status FROM entities WHERE status != 'ignored'`)
        .all();
    const entityNameById = new Map(entityRows.map((e) => [e.id, e.name]));
    const characterFirstNames = entityRows
        .filter((e) => e.category === 'character')
        .map((e) => ({ id: e.id, first: e.name.split(' ')[0].toLowerCase(), full: e.name.toLowerCase() }));
    const participantRows = db
        .prepare('SELECT event_id, entity_id FROM event_participants')
        .all();
    const participantsByEvent = new Map();
    for (const p of participantRows) {
        const list = participantsByEvent.get(p.event_id) || [];
        if (!list.includes(p.entity_id))
            list.push(p.entity_id);
        participantsByEvent.set(p.event_id, list);
    }
    const openIssueRows = db
        .prepare(`SELECT scene_id, paragraph_id FROM issues WHERE status = 'open' AND is_maybe = 0`)
        .all();
    const conflictSceneIds = new Set(openIssueRows.map((r) => r.scene_id).filter(Boolean));
    const conflictParaIds = new Set(openIssueRows.map((r) => r.paragraph_id).filter(Boolean));
    const rawRows = db
        .prepare(`SELECT e.rowid AS _rowid, e.id, e.scene_id, e.paragraph_id, e.title, e.summary,
              e.story_time, e.location_id, e.chapter_number, e.track, e.color,
              e.order_index, e.origin, e.paragraph_idx AS ev_p_idx,
              s.title AS scene_title, s.chapter_number AS s_chapter,
              s.sequence_index AS s_seq, s.time_mode AS s_time_mode,
              s.pov_entity_id AS s_pov, s.location_entity_id AS s_loc,
              s.cast_ids_json AS s_cast,
              p.idx AS p_idx,
              loc.name AS location_name,
              pov.name AS pov_name
       FROM events e
       LEFT JOIN scenes s ON s.id = e.scene_id
       LEFT JOIN paragraphs p ON p.id = e.paragraph_id
       LEFT JOIN entities loc ON loc.id = COALESCE(e.location_id, s.location_entity_id)
       LEFT JOIN entities pov ON pov.id = s.pov_entity_id`)
        .all();
    const mapped = rawRows.map((r) => {
        const chapterNumber = r.s_chapter ?? r.chapter_number ?? 1;
        const sequenceIndex = r.s_seq ?? chapterNumber * 100;
        const paragraphIndex = r.p_idx ?? r.ev_p_idx ?? null;
        const locationId = r.location_id ?? r.s_loc ?? null;
        const povEntityId = r.s_pov ?? null;
        const explicitParts = participantsByEvent.get(r.id) || [];
        const sceneCast = parseStringArray(r.s_cast);
        const combinedSet = new Set(explicitParts);
        if (povEntityId)
            combinedSet.add(povEntityId);
        for (const c of sceneCast)
            combinedSet.add(c);
        if (combinedSet.size === 0) {
            const text = `${r.title || ''} ${r.summary || ''}`.toLowerCase();
            for (const ch of characterFirstNames) {
                if ((ch.first.length >= 2 && text.includes(ch.first)) || text.includes(ch.full)) {
                    combinedSet.add(ch.id);
                }
            }
        }
        const participantIds = Array.from(combinedSet);
        const participantNames = participantIds.map((id) => entityNameById.get(id) || id);
        const hasConflict = Boolean((r.paragraph_id && conflictParaIds.has(r.paragraph_id)) ||
            (r.scene_id && conflictSceneIds.has(r.scene_id)));
        return {
            id: r.id,
            title: r.title,
            summary: r.summary || '',
            storyTime: r.story_time ?? (0, storyTime_1.computeDefaultStoryTime)(chapterNumber, r.order_index ?? 0),
            chapterNumber,
            sequenceIndex,
            sceneId: r.scene_id ?? null,
            sceneTitle: r.scene_title ?? null,
            timeMode: (r.s_time_mode || 'present'),
            paragraphId: r.paragraph_id ?? null,
            paragraphIndex,
            locationId,
            locationName: r.location_name ?? null,
            povEntityId,
            povName: r.pov_name ?? null,
            participantIds,
            participantNames,
            track: r.track || 'Story event',
            color: r.color || '#2F5D62',
            orderIndex: r.order_index ?? 0,
            origin: (r.origin === 'user' ? 'user' : 'extracted'),
            hasConflict,
        };
    });
    const filtered = mapped.filter((ev) => {
        if (filter.chapterFrom !== undefined &&
            ev.chapterNumber > 0 &&
            ev.chapterNumber < filter.chapterFrom) {
            return false;
        }
        if (filter.chapterTo !== undefined &&
            ev.chapterNumber > 0 &&
            ev.chapterNumber > filter.chapterTo) {
            return false;
        }
        if (filter.locationId && ev.locationId !== filter.locationId) {
            return false;
        }
        if (filter.characterIds && filter.characterIds.length > 0) {
            if (filter.povOnly) {
                if (!ev.povEntityId || !filter.characterIds.includes(ev.povEntityId)) {
                    return false;
                }
            }
            else if (filter.matchMode === 'all') {
                const allOk = filter.characterIds.every((cid) => ev.participantIds.includes(cid));
                if (!allOk)
                    return false;
            }
            else {
                const anyOk = filter.characterIds.some((cid) => ev.participantIds.includes(cid));
                if (!anyOk)
                    return false;
            }
        }
        return true;
    });
    filtered.sort((a, b) => {
        if (orderMode === 'reading') {
            if (a.chapterNumber !== b.chapterNumber) {
                return a.chapterNumber - b.chapterNumber;
            }
            if (a.sequenceIndex !== b.sequenceIndex) {
                return a.sequenceIndex - b.sequenceIndex;
            }
            const pa = a.paragraphIndex ?? 0;
            const pb = b.paragraphIndex ?? 0;
            if (pa !== pb)
                return pa - pb;
            return a.orderIndex - b.orderIndex;
        }
        // Story order
        if (a.storyTime !== b.storyTime) {
            return a.storyTime - b.storyTime;
        }
        if (a.orderIndex !== b.orderIndex) {
            return a.orderIndex - b.orderIndex;
        }
        return (a.paragraphIndex ?? 0) - (b.paragraphIndex ?? 0);
    });
    return filtered;
}
function createManualEventInDb(db, input) {
    const id = `ev_user_${crypto_1.default.randomUUID().slice(0, 10)}`;
    const maxRow = db
        .prepare('SELECT COALESCE(MAX(order_index), 0) AS m FROM events')
        .get();
    const nextOrder = (maxRow?.m ?? 0) + 1;
    let storyTime = (0, storyTime_1.computeDefaultStoryTime)(input.chapterNumber, nextOrder);
    let chapterNum = input.chapterNumber;
    let paragraphIdx = null;
    let locationId = input.locationId ?? null;
    if (input.sceneId) {
        const sc = db
            .prepare('SELECT story_time, chapter_number, location_entity_id FROM scenes WHERE id = ?')
            .get(input.sceneId);
        if (sc) {
            storyTime = sc.story_time + nextOrder * 1e-3;
            chapterNum = sc.chapter_number || input.chapterNumber;
            if (!locationId)
                locationId = sc.location_entity_id;
        }
    }
    if (input.paragraphId) {
        const pr = db
            .prepare('SELECT idx FROM paragraphs WHERE id = ?')
            .get(input.paragraphId);
        if (pr)
            paragraphIdx = pr.idx;
    }
    const tx = db.transaction(() => {
        db.prepare(`INSERT INTO events (
        id, scene_id, paragraph_id, title, summary, story_time, location_id,
        chapter_number, track, color, order_index, origin, paragraph_idx
      ) VALUES (
        @id, @scene_id, @paragraph_id, @title, @summary, @story_time, @location_id,
        @chapter_number, @track, '#2F5D62', @order_index, 'user', @paragraph_idx
      )`).run({
            id,
            scene_id: input.sceneId ?? null,
            paragraph_id: input.paragraphId ?? null,
            title: input.title.trim(),
            summary: input.summary.trim(),
            story_time: storyTime,
            location_id: locationId,
            chapter_number: chapterNum,
            track: input.track || 'Manual event',
            order_index: nextOrder,
            paragraph_idx: paragraphIdx,
        });
        if (input.participantIds && input.participantIds.length > 0) {
            const ins = db.prepare('INSERT OR IGNORE INTO event_participants (event_id, entity_id, role) VALUES (?, ?, ?)');
            for (const pid of input.participantIds) {
                ins.run(id, pid, 'participant');
            }
        }
    });
    tx();
    const created = queryTimelineEventsInDb(db).find((e) => e.id === id);
    if (!created) {
        throw new Error('Failed to read newly created manual event');
    }
    return created;
}
function updateEventInDb(db, eventId, patch) {
    const existing = db
        .prepare('SELECT * FROM events WHERE id = ?')
        .get(eventId);
    if (!existing)
        return null;
    const nextChapter = patch.chapterNumber ?? existing.chapter_number;
    const nextSceneId = patch.sceneId !== undefined ? patch.sceneId : existing.scene_id;
    let nextStoryTime = patch.storyTime ?? existing.story_time;
    if (patch.storyTime === undefined && patch.sceneId && patch.sceneId !== existing.scene_id) {
        const sc = db
            .prepare('SELECT story_time FROM scenes WHERE id = ?')
            .get(patch.sceneId);
        if (sc)
            nextStoryTime = sc.story_time;
    }
    else if (patch.storyTime === undefined &&
        patch.chapterNumber !== undefined &&
        patch.chapterNumber !== existing.chapter_number &&
        !nextSceneId) {
        nextStoryTime = (0, storyTime_1.computeDefaultStoryTime)(nextChapter, existing.order_index ?? 0);
    }
    const tx = db.transaction(() => {
        db.prepare(`UPDATE events
       SET title = @title,
           summary = @summary,
           chapter_number = @chapter_number,
           scene_id = @scene_id,
           location_id = @location_id,
           track = @track,
           story_time = @story_time,
           origin = 'user'
       WHERE id = @id`).run({
            id: eventId,
            title: (patch.title ?? existing.title).trim(),
            summary: (patch.summary ?? existing.summary ?? '').trim(),
            chapter_number: nextChapter,
            scene_id: nextSceneId ?? null,
            location_id: patch.locationId !== undefined ? patch.locationId : existing.location_id,
            track: patch.track ?? existing.track,
            story_time: nextStoryTime,
        });
        if (patch.participantIds) {
            db.prepare('DELETE FROM event_participants WHERE event_id = ?').run(eventId);
            const ins = db.prepare('INSERT OR IGNORE INTO event_participants (event_id, entity_id, role) VALUES (?, ?, ?)');
            for (const pid of patch.participantIds) {
                ins.run(eventId, pid, 'participant');
            }
        }
    });
    tx();
    return queryTimelineEventsInDb(db).find((e) => e.id === eventId) ?? null;
}
function reorderEventsInDb(db, draggedId, targetId, orderMode = 'story') {
    if (draggedId === targetId) {
        return queryTimelineEventsInDb(db, { orderMode });
    }
    const tx = db.transaction(() => {
        const ordered = queryTimelineEventsInDb(db, { orderMode });
        const fromIdx = ordered.findIndex((e) => e.id === draggedId);
        const toIdx = ordered.findIndex((e) => e.id === targetId);
        if (fromIdx === -1 || toIdx === -1)
            return;
        const list = [...ordered];
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        // Assign monotonic order_index and update dragged event's story_time + origin = 'user'
        const updateOrder = db.prepare(`UPDATE events SET order_index = ? WHERE id = ?`);
        list.forEach((ev, idx) => {
            updateOrder.run(idx + 1, ev.id);
        });
        if (orderMode === 'story') {
            const prev = list[toIdx - 1];
            const next = list[toIdx + 1];
            let nextStoryTime = moved.storyTime;
            if (prev && next) {
                nextStoryTime = (prev.storyTime + next.storyTime) / 2;
            }
            else if (!prev && next) {
                nextStoryTime = next.storyTime - 1;
            }
            else if (prev && !next) {
                nextStoryTime = prev.storyTime + 1;
            }
            db.prepare(`UPDATE events SET story_time = ?, origin = 'user' WHERE id = ?`).run(nextStoryTime, draggedId);
        }
        else {
            db.prepare(`UPDATE events SET origin = 'user' WHERE id = ?`).run(draggedId);
        }
    });
    tx();
    return queryTimelineEventsInDb(db, { orderMode });
}
function getDerivedRelationshipGraphInDb(db, upToStoryTime, registry = facts_1.DEFAULT_ATTRIBUTE_REGISTRY) {
    const chars = db
        .prepare(`SELECT id, name, initials, role, category, data_json
       FROM entities
       WHERE category = 'character' AND status != 'ignored'
       ORDER BY name ASC`)
        .all();
    const charIds = new Set(chars.map((c) => c.id));
    const charSceneSets = new Map();
    for (const c of chars) {
        charSceneSets.set(c.id, new Set());
    }
    // 1. Collect scene appearances <= upToStoryTime
    const sceneRows = db
        .prepare(`SELECT id, chapter_number, story_time, time_mode, pov_entity_id, cast_ids_json
       FROM scenes
       WHERE story_time <= ?`)
        .all(upToStoryTime);
    for (const s of sceneRows) {
        if (s.pov_entity_id && charSceneSets.has(s.pov_entity_id)) {
            charSceneSets.get(s.pov_entity_id).add(s.id);
        }
        for (const cid of parseStringArray(s.cast_ids_json)) {
            if (charSceneSets.has(cid)) {
                charSceneSets.get(cid).add(s.id);
            }
        }
    }
    const eventPartRows = db
        .prepare(`SELECT ep.entity_id, COALESCE(e.scene_id, 'ev:' || e.id) AS loc_key
       FROM event_participants ep
       JOIN events e ON e.id = ep.event_id
       WHERE e.story_time <= ?`)
        .all(upToStoryTime);
    for (const ep of eventPartRows) {
        if (charSceneSets.has(ep.entity_id)) {
            charSceneSets.get(ep.entity_id).add(ep.loc_key);
        }
    }
    const factSceneRows = db
        .prepare(`SELECT f.entity_id, p.scene_id
       FROM facts f
       JOIN paragraphs p ON p.id = f.paragraph_id
       WHERE f.story_time <= ?`)
        .all(upToStoryTime);
    for (const fsRow of factSceneRows) {
        if (charSceneSets.has(fsRow.entity_id)) {
            charSceneSets.get(fsRow.entity_id).add(fsRow.scene_id);
        }
    }
    // Fallback legacy appearances if SQLite scene cast/facts/events empty for imported sample chars
    for (const c of chars) {
        const set = charSceneSets.get(c.id);
        if (set.size === 0 && c.data_json) {
            try {
                const parsed = JSON.parse(c.data_json);
                const maxCh = sceneRows.reduce((m, s) => Math.max(m, s.chapter_number), Math.floor(upToStoryTime / 1000) || 1);
                if (Array.isArray(parsed.appearances)) {
                    for (const app of parsed.appearances) {
                        if ((app.chapterNumber ?? 1) <= maxCh && app.sceneId) {
                            set.add(app.sceneId);
                        }
                    }
                }
            }
            catch {
                // Ignore invalid data_json
            }
        }
    }
    // Helper: scene co-occurrence count between a and b
    const coOccur = (a, b) => {
        const setA = charSceneSets.get(a);
        const setB = charSceneSets.get(b);
        if (!setA || !setB)
            return 0;
        let count = 0;
        for (const scId of setA) {
            if (setB.has(scId))
                count += 1;
        }
        return count;
    };
    // 2. Collect open non-Maybe issues to highlight affected edges and nodes
    const openIssues = db
        .prepare(`SELECT i.id, i.fact_a_id, i.fact_b_id, i.scene_id, i.extra_json,
              fa.entity_id AS fa_ent, fa.claimed_by AS fa_claimer,
              fb.entity_id AS fb_ent, fb.claimed_by AS fb_claimer
       FROM issues i
       LEFT JOIN facts fa ON fa.id = i.fact_a_id
       LEFT JOIN facts fb ON fb.id = i.fact_b_id
       WHERE i.status = 'open' AND i.is_maybe = 0`)
        .all();
    const parsedOpenIssues = openIssues.map((r) => {
        const involvedChars = new Set();
        let extra = {};
        try {
            extra = JSON.parse(r.extra_json || '{}');
        }
        catch {
            extra = {};
        }
        for (const candidateId of [
            r.fa_ent,
            r.fa_claimer,
            r.fb_ent,
            r.fb_claimer,
            extra.entityId,
        ]) {
            if (candidateId && charIds.has(candidateId)) {
                involvedChars.add(candidateId);
            }
        }
        const text = `${extra.conflictingText || ''} ${extra.note || ''}`.toLowerCase();
        for (const c of chars) {
            if (involvedChars.has(c.id))
                continue;
            const first = c.name.split(' ')[0].toLowerCase();
            if ((first.length >= 3 && text.includes(first)) || text.includes(c.name.toLowerCase())) {
                involvedChars.add(c.id);
            }
        }
        return {
            id: r.id,
            sceneId: r.scene_id ?? extra.sceneId ?? null,
            involvedChars,
        };
    });
    // 3. Build edges active up to upToStoryTime (ignore flashback/dream chapter numbers when computing present chapter head)
    const upToChapter = Math.max(sceneRows
        .filter((s) => (s.time_mode || 'present') === 'present')
        .reduce((m, s) => Math.max(m, s.chapter_number), 1), upToStoryTime >= 1000 ? Math.floor(upToStoryTime / 1000) : 1);
    const relRows = db
        .prepare('SELECT * FROM relationships ORDER BY from_story_time ASC, rowid ASC')
        .all();
    const edges = [];
    for (const r of relRows) {
        if (!charIds.has(r.a_id) || !charIds.has(r.b_id))
            continue;
        const isManual = r.paragraph_id == null;
        const activeFrom = r.from_story_time ?? 1;
        if (isManual) {
            if (activeFrom > upToChapter)
                continue;
        }
        else {
            if (activeFrom > upToStoryTime)
                continue;
        }
        const brokenAtChapter = r.broken_at_chapter ?? null;
        const toStoryTime = r.to_story_time ?? null;
        const isBroken = Boolean((brokenAtChapter !== null && upToChapter >= brokenAtChapter) ||
            (toStoryTime !== null &&
                (isManual ? upToChapter >= toStoryTime : upToStoryTime >= toStoryTime)));
        const isSecret = Boolean(r.is_secret);
        const revealedAtChapter = r.revealed_at_chapter ?? null;
        const isRevealed = revealedAtChapter !== null ? upToChapter >= revealedAtChapter : !isSecret;
        const coCount = coOccur(r.a_id, r.b_id);
        const strength = Math.min(5, Math.max(1, coCount + 1));
        const openIssueIds = [];
        for (const iss of parsedOpenIssues) {
            const hasA = iss.involvedChars.has(r.a_id);
            const hasB = iss.involvedChars.has(r.b_id);
            if (hasA && hasB) {
                openIssueIds.push(iss.id);
            }
            else if (iss.involvedChars.size === 1 && (hasA || hasB)) {
                // Highlight incident edge if both appear in the issue's scene or if no scene info
                if (!iss.sceneId ||
                    (charSceneSets.get(r.a_id)?.has(iss.sceneId) &&
                        charSceneSets.get(r.b_id)?.has(iss.sceneId))) {
                    openIssueIds.push(iss.id);
                }
            }
        }
        edges.push({
            id: r.id,
            source: r.a_id,
            target: r.b_id,
            type: r.type,
            label: r.label || r.type,
            directed: Boolean(r.directed),
            fromStoryTime: activeFrom,
            toStoryTime,
            activeFromChapter: isManual
                ? Math.max(1, Math.round(activeFrom))
                : Math.max(1, Math.floor(activeFrom / 1000)),
            brokenAtChapter,
            revealedAtChapter,
            isBroken,
            isSecret,
            isRevealed,
            coOccurrenceCount: coCount,
            strength,
            hasOpenIssue: openIssueIds.length > 0,
            openIssueIds,
        });
    }
    // 4. Build nodes sized by appearance count
    const nodes = chars.map((c) => {
        const appCount = charSceneSets.get(c.id)?.size ?? 0;
        const snap = (0, facts_1.getStateAt)(db, c.id, upToStoryTime, registry);
        let status = snap.attributes['status']?.valueNorm;
        if (!status && c.data_json) {
            try {
                const parsed = JSON.parse(c.data_json);
                const byCh = parsed.statusByChapter || {};
                const keys = Object.keys(byCh)
                    .map(Number)
                    .filter((k) => k <= upToChapter)
                    .sort((a, b) => b - a);
                if (keys.length > 0)
                    status = String(byCh[keys[0]]).toLowerCase();
            }
            catch {
                // ignore
            }
        }
        const hasOpenIssue = parsedOpenIssues.some((iss) => iss.involvedChars.has(c.id));
        return {
            id: c.id,
            name: c.name,
            initials: c.initials || c.name.slice(0, 2).toUpperCase(),
            role: c.role || '',
            category: c.category,
            appearanceCount: appCount,
            nodeScale: Number((1 + Math.min(0.4, appCount * 0.06)).toFixed(2)),
            status: status || 'alive',
            hasOpenIssue,
        };
    });
    return {
        upToStoryTime,
        nodes,
        edges,
    };
}
