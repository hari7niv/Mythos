import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { autoCloseVanishedIssuesForParagraph } from './issues';

export interface ParsedParagraph {
  pid?: string;
  idx: number;
  text: string;
  textHash: string;
}

export interface ParagraphRow {
  id: string;
  scene_id: string;
  idx: number;
  text: string;
  text_hash: string;
  analyzed_hash: string | null;
  status: string;
}

export function hashParagraphText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function decodeBasicEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export function extractParagraphsFromHtml(html: string): ParsedParagraph[] {
  if (!html) return [];

  const blocks: Array<{ pid?: string; text: string }> = [];
  const blockRegex = /<(p|h1|h2|h3|blockquote)([^>]*)>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(html)) !== null) {
    const attrs = match[2] || '';
    const pidMatch = attrs.match(/\bdata-pid=["']([^"']+)["']/i);
    const plain = decodeBasicEntities(
      match[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    );
    if (plain.length > 0) {
      blocks.push({ pid: pidMatch?.[1], text: plain });
    }
  }

  if (blocks.length === 0) {
    const fallback = decodeBasicEntities(
      html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    );
    if (fallback.length > 0) {
      blocks.push({ text: fallback });
    }
  }

  return blocks.map((b, i) => ({
    pid: b.pid,
    idx: i + 1,
    text: b.text,
    textHash: hashParagraphText(b.text),
  }));
}

/**
 * Syncs paragraphs for a scene while preserving stable paragraph IDs when
 * paragraph text or position matches existing rows. Must be called inside a transaction.
 */
export function syncSceneParagraphs(
  db: Database.Database,
  sceneId: string,
  contentHtml: string
): ParagraphRow[] {
  const existing = db
    .prepare(
      'SELECT id, scene_id, idx, text, text_hash, analyzed_hash, status FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC'
    )
    .all(sceneId) as ParagraphRow[];

  const parsed = extractParagraphsFromHtml(contentHtml);
  const usedIds = new Set<string>();
  const existingByHash = new Map<string, ParagraphRow[]>();

  for (const row of existing) {
    const list = existingByHash.get(row.text_hash) || [];
    list.push(row);
    existingByHash.set(row.text_hash, list);
  }

  const nextRows: ParagraphRow[] = parsed.map((p) => {
    // 1. Prefer explicit data-pid from editor HTML if available
    if (p.pid && !usedIds.has(p.pid)) {
      const matchedByPid = existing.find((r) => r.id === p.pid);
      usedIds.add(p.pid);
      const unchanged = Boolean(matchedByPid && matchedByPid.text_hash === p.textHash);
      return {
        id: p.pid,
        scene_id: sceneId,
        idx: p.idx,
        text: p.text,
        text_hash: p.textHash,
        analyzed_hash: unchanged ? matchedByPid!.analyzed_hash : null,
        status: unchanged ? matchedByPid!.status : 'pending',
      };
    }

    // 2. Try matching unchanged text hash
    const sameHashList = existingByHash.get(p.textHash);
    let matched: ParagraphRow | undefined;
    if (sameHashList && sameHashList.length > 0) {
      matched = sameHashList.find((r) => !usedIds.has(r.id));
    }

    // 3. Otherwise try keeping stable ID at same index if unused
    if (!matched) {
      const sameIdx = existing.find((r) => r.idx === p.idx && !usedIds.has(r.id));
      if (sameIdx) {
        matched = sameIdx;
      }
    }

    const stableId = matched ? matched.id : `${sceneId}:p:${p.idx}:${crypto.randomUUID().slice(0, 6)}`;
    usedIds.add(stableId);

    const unchanged = matched && matched.text_hash === p.textHash;
    return {
      id: stableId,
      scene_id: sceneId,
      idx: p.idx,
      text: p.text,
      text_hash: p.textHash,
      analyzed_hash: unchanged ? matched!.analyzed_hash : null,
      status: unchanged ? matched!.status : 'pending',
    };
  });

  // Delete stale paragraphs removed from scene (with cascade)
  for (const oldRow of existing) {
    if (!usedIds.has(oldRow.id)) {
      deleteParagraphWithCascade(db, oldRow.id);
    }
  }

  const upsertStmt = db.prepare(`
    INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, analyzed_hash, status)
    VALUES (@id, @scene_id, @idx, @text, @text_hash, @analyzed_hash, @status)
    ON CONFLICT(id) DO UPDATE SET
      idx = excluded.idx,
      text = excluded.text,
      text_hash = excluded.text_hash,
      analyzed_hash = excluded.analyzed_hash,
      status = excluded.status
  `);

  for (const row of nextRows) {
    upsertStmt.run(row);
  }

  return nextRows;
}

export interface IncomingParagraphInput {
  pid: string;
  idx: number;
  text: string;
}

export interface ParagraphDiffResult {
  changed: Array<{ pid: string; idx: number; textHash: string }>;
  removedIds: string[];
}

/**
 * Deletes a paragraph and cascades its linked facts, issues, events, and relationships.
 * Must be called inside a transaction.
 */
export function deleteParagraphWithCascade(
  db: Database.Database,
  paragraphId: string
): void {
  const factRows = db
    .prepare('SELECT id FROM facts WHERE paragraph_id = ?')
    .all(paragraphId) as Array<{ id: string }>;

  if (factRows.length > 0) {
    const deleteIssueByFact = db.prepare(
      'DELETE FROM issues WHERE fact_a_id = ? OR fact_b_id = ?'
    );
    for (const f of factRows) {
      deleteIssueByFact.run(f.id, f.id);
    }
  }

  db.prepare('DELETE FROM facts WHERE paragraph_id = ?').run(paragraphId);
  db.prepare('DELETE FROM state_changes WHERE paragraph_id = ?').run(paragraphId);
  db.prepare('DELETE FROM events WHERE paragraph_id = ?').run(paragraphId);
  db.prepare('DELETE FROM relationships WHERE paragraph_id = ?').run(paragraphId);
  db.prepare('DELETE FROM paragraphs WHERE id = ?').run(paragraphId);
}

/**
 * Diffs incoming editor paragraphs (with stable `pid`) against stored rows for `sceneId`.
 * Upserts new/changed paragraphs, cascades deletions for removed paragraphs, and returns
 * only paragraphs whose `text_hash` changed (or were newly created).
 */
export function diffAndSyncSceneParagraphs(
  db: Database.Database,
  sceneId: string,
  incoming: IncomingParagraphInput[]
): ParagraphDiffResult {
  const existing = db
    .prepare(
      'SELECT id, scene_id, idx, text, text_hash, analyzed_hash, status FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC'
    )
    .all(sceneId) as ParagraphRow[];

  const existingById = new Map(existing.map((r) => [r.id, r]));
  const incomingIds = new Set(incoming.map((p) => p.pid));

  const removedIds: string[] = [];
  for (const oldRow of existing) {
    if (!incomingIds.has(oldRow.id)) {
      deleteParagraphWithCascade(db, oldRow.id);
      removedIds.push(oldRow.id);
    }
  }

  const upsertStmt = db.prepare(`
    INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, analyzed_hash, status)
    VALUES (@id, @scene_id, @idx, @text, @text_hash, @analyzed_hash, @status)
    ON CONFLICT(id) DO UPDATE SET
      idx = excluded.idx,
      text = excluded.text,
      text_hash = excluded.text_hash,
      analyzed_hash = excluded.analyzed_hash,
      status = excluded.status
  `);

  const changed: Array<{ pid: string; idx: number; textHash: string }> = [];

  for (const item of incoming) {
    const textHash = hashParagraphText(item.text);
    const prev = existingById.get(item.pid);
    const textChanged = !prev || prev.text_hash !== textHash;
    // Also enqueue if `saveScene`/`saveBook` already persisted the text with analyzed_hash = null.
    const needsAnalysis =
      textChanged || (prev.analyzed_hash !== textHash && prev.status !== 'failed');

    upsertStmt.run({
      id: item.pid,
      scene_id: sceneId,
      idx: item.idx,
      text: item.text,
      text_hash: textHash,
      analyzed_hash: textChanged ? prev?.analyzed_hash ?? null : prev.analyzed_hash,
      status: textChanged ? 'pending' : prev.status,
    });

    if (textChanged) {
      autoCloseVanishedIssuesForParagraph(db, item.pid, [], [], item.text);
    }
    if (needsAnalysis) {
      changed.push({ pid: item.pid, idx: item.idx, textHash });
    }
  }

  return { changed, removedIds };
}
