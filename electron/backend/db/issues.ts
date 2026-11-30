import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type {
  AttributeRegistryConfig,
  CanonConflict,
  ConflictSeverity,
  VerificationVerdict,
} from '../../../src/types/studio';
import { DEFAULT_ATTRIBUTE_REGISTRY, upsertFact } from '../facts';

function mapDbStatusToConflict(dbStatus: string): ConflictSeverity {
  if (dbStatus === 'resolved' || dbStatus === 'accepted_as_canon') {
    return 'resolved';
  }
  if (dbStatus === 'ignored') {
    return 'disguise';
  }
  return 'contradiction';
}

export function getIssuesFromDb(db: Database.Database): CanonConflict[] {
  const rows = db
    .prepare(
      `SELECT id, kind, fact_a_id, fact_b_id, status, confidence, explanation,
              created_at, extra_json, issue_signature, verdict, is_maybe,
              suggested_fix, scene_id, paragraph_id
       FROM issues
       ORDER BY created_at DESC, rowid DESC`
    )
    .all() as Array<Record<string, any>>;

  return rows.map((row) => {
    let extra: Partial<CanonConflict> = {};
    try {
      extra = JSON.parse(row.extra_json || '{}');
    } catch {
      extra = {};
    }
    const mappedStatus = mapDbStatusToConflict(row.status);
    return {
      sceneId: row.scene_id || extra.sceneId || '',
      chapterNumber: extra.chapterNumber ?? 1,
      paragraphIndex: extra.paragraphIndex ?? 1,
      entityId: extra.entityId || '',
      entityName: extra.entityName || '',
      attribute: extra.attribute || '',
      establishedValue: extra.establishedValue || '',
      establishedFromChapter: extra.establishedFromChapter ?? 1,
      establishedUntilChapter: extra.establishedUntilChapter ?? 1,
      conflictingText: extra.conflictingText || '',
      proposedValue: extra.proposedValue || '',
      ...extra,
      id: row.id,
      status: mappedStatus,
      note: row.explanation || extra.note,
      confidence: row.confidence ?? extra.confidence,
      verdict: (row.verdict || extra.verdict || 'true_contradiction') as VerificationVerdict,
      isMaybe: Boolean(row.is_maybe ?? extra.isMaybe),
      suggestedFix: row.suggested_fix ?? extra.suggestedFix ?? undefined,
      issueSignature: row.issue_signature ?? extra.issueSignature ?? undefined,
    };
  });
}

/**
 * When a paragraph is edited, auto-close open issues tied to old facts that vanished
 * or whose quoted conflictingText no longer appears in the updated text.
 */
export function autoCloseVanishedIssuesForParagraph(
  db: Database.Database,
  paragraphId: string,
  oldFactIds: string[],
  currentFactIds: string[],
  updatedParagraphText?: string
): number {
  const vanished = oldFactIds.filter((id) => !currentFactIds.includes(id));
  let closed = 0;

  const closeStmt = db.prepare(
    `UPDATE issues SET status = 'resolved' WHERE id = ? AND status = 'open'`
  );

  if (vanished.length > 0) {
    const matching = db
      .prepare(
        `SELECT id FROM issues
         WHERE status = 'open' AND (fact_a_id = ? OR fact_b_id = ?)`
      );
    for (const fid of vanished) {
      const rows = matching.all(fid, fid) as Array<{ id: string }>;
      for (const r of rows) {
        const res = closeStmt.run(r.id);
        closed += res.changes;
      }
    }
  }

  // Also check open issues pointing directly at this paragraph whose conflicting text disappeared
  if (typeof updatedParagraphText === 'string') {
    const normPara = updatedParagraphText.replace(/\s+/g, ' ').trim().toLowerCase();
    const paraOpenIssues = db
      .prepare(
        `SELECT id, extra_json, fact_a_id, fact_b_id
         FROM issues
         WHERE status = 'open' AND paragraph_id = ?`
      )
      .all(paragraphId) as Array<{
      id: string;
      extra_json: string;
      fact_a_id: string | null;
      fact_b_id: string | null;
    }>;

    for (const row of paraOpenIssues) {
      let extra: Partial<CanonConflict> = {};
      try {
        extra = JSON.parse(row.extra_json || '{}');
      } catch {
        extra = {};
      }
      const conflictingText = (extra.conflictingText || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (conflictingText && !normPara.includes(conflictingText)) {
        const res = closeStmt.run(row.id);
        closed += res.changes;
      }
    }
  }

  return closed;
}

export function resolveIssueInDb(
  db: Database.Database,
  params: {
    conflictId: string;
    resolution: 'update-canon' | 'fix-text' | 'disguise' | 'ignore' | 'dismiss-maybe';
    registry?: AttributeRegistryConfig;
  }
): CanonConflict[] {
  const registry = params.registry || DEFAULT_ATTRIBUTE_REGISTRY;
  const row = db
    .prepare('SELECT * FROM issues WHERE id = ?')
    .get(params.conflictId) as Record<string, any> | undefined;

  if (!row) {
    return getIssuesFromDb(db);
  }

  let extra: Partial<CanonConflict> = {};
  try {
    extra = JSON.parse(row.extra_json || '{}');
  } catch {
    extra = {};
  }

  const tx = db.transaction(() => {
    const sig: string | null = row.issue_signature || extra.issueSignature || null;

    if (params.resolution === 'fix-text' || params.resolution === 'dismiss-maybe') {
      db.prepare(`UPDATE issues SET status = 'resolved' WHERE id = ?`).run(
        params.conflictId
      );
      if (sig && params.resolution === 'dismiss-maybe') {
        db.prepare(
          `INSERT OR REPLACE INTO decisions (issue_signature, decision) VALUES (?, 'ignored')`
        ).run(sig);
      }
      return;
    }

    if (params.resolution === 'ignore' || params.resolution === 'disguise') {
      const updatedExtra: Partial<CanonConflict> = {
        ...extra,
        status: 'disguise',
      };
      db.prepare(
        `UPDATE issues SET status = 'ignored', extra_json = ? WHERE id = ?`
      ).run(JSON.stringify(updatedExtra), params.conflictId);
      if (sig) {
        db.prepare(
          `INSERT OR REPLACE INTO decisions (issue_signature, decision) VALUES (?, 'ignored')`
        ).run(sig);
      }
      return;
    }

    if (params.resolution === 'update-canon') {
      const entityId = extra.entityId || '';
      const attribute = extra.attribute || '';
      const proposedValue = extra.proposedValue || '';
      const chNum = extra.chapterNumber ?? 1;
      const note = `Canon updated: ${proposedValue} active from Ch. ${chNum} onward.`;
      const updatedExtra: Partial<CanonConflict> = {
        ...extra,
        status: 'resolved',
        note,
      };

      db.prepare(
        `UPDATE issues SET status = 'accepted_as_canon', explanation = ?, extra_json = ? WHERE id = ?`
      ).run(note, JSON.stringify(updatedExtra), params.conflictId);

      if (sig) {
        db.prepare(
          `INSERT OR REPLACE INTO decisions (issue_signature, decision) VALUES (?, 'accepted_as_canon')`
        ).run(sig);
      }

      if (entityId && attribute && proposedValue) {
        const sceneRow = extra.sceneId
          ? (db
              .prepare('SELECT story_time FROM scenes WHERE id = ?')
              .get(extra.sceneId) as { story_time: number } | undefined)
          : undefined;
        const storyTime = sceneRow?.story_time ?? chNum * 1000;

        const factB = row.fact_b_id
          ? (db
              .prepare('SELECT id, paragraph_id, source_hash, evidence, story_time FROM facts WHERE id = ?')
              .get(row.fact_b_id) as
              | {
                  id: string;
                  paragraph_id: string | null;
                  source_hash: string;
                  evidence: string;
                  story_time: number;
                }
              | undefined)
          : undefined;

        const targetTime = factB?.story_time ?? storyTime;

        upsertFact(
          db,
          {
            id: factB?.id,
            entityId,
            attribute,
            value: proposedValue,
            certainty: 'stated',
            claimedBy: null,
            paragraphId: factB?.paragraph_id ?? row.paragraph_id ?? null,
            sourceHash: factB?.source_hash ?? '',
            storyTime: targetTime,
            scope: 'current',
            evidence: factB?.evidence || extra.conflictingText || proposedValue,
            explicitSupersede: true,
          },
          registry
        );

        db.prepare(
          `INSERT INTO state_changes (
            id, entity_id, attribute, from_value, from_norm, to_value, to_norm,
            paragraph_id, scene_id, story_time, evidence
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `sc_canon_${crypto.randomUUID().slice(0, 8)}`,
          entityId,
          attribute,
          extra.establishedValue || null,
          (extra.establishedValue || '').toLowerCase() || null,
          proposedValue,
          proposedValue.toLowerCase(),
          factB?.paragraph_id ?? row.paragraph_id ?? null,
          extra.sceneId || null,
          targetTime,
          factB?.evidence || extra.conflictingText || proposedValue
        );
      }
    }
  });

  tx();
  return getIssuesFromDb(db);
}
