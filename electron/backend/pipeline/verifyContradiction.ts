import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type {
  AttributeRegistryConfig,
  CanonConflict,
} from '../../../src/types/studio';
import { getIssuesFromDb } from '../db/issues';
import { DEFAULT_ATTRIBUTE_REGISTRY } from '../facts';
import type { LLMProvider } from '../providers/types';
import {
  generateContradictionCandidates,
  type ContradictionCandidate,
} from './contradictionDetector';

export const VerificationOutputSchema = z.object({
  verdict: z.enum([
    'true_contradiction',
    'legit_change',
    'different_entity',
    'figurative',
    'unclear',
  ]),
  confidence: z.number().min(0).max(1),
  explanation: z.string().min(1),
  suggested_fix: z.string().nullable().default(null),
});

export type VerificationOutput = z.infer<typeof VerificationOutputSchema>;

export interface ContradictionPipelineResult {
  candidatesEvaluated: number;
  openCreated: number;
  maybeCreated: number;
  autoResolved: number;
  changedIssueIds: string[];
  issues: CanonConflict[];
}

const VERIFICATION_SYSTEM_PROMPT = [
  'You are a careful literary continuity script supervisor.',
  'You receive a candidate continuity issue detected deterministically, with both evidence quotes and their surrounding paragraphs.',
  'Decide whether it is:',
  '- "true_contradiction": A genuine factual or physical contradiction that cannot be explained by time passing, disguise, figurative speech, or mistaken identity.',
  '- "legit_change": A deliberate in-universe change explained by context (e.g. dyed hair, aging, travel, injury healing, disguise, resurrection).',
  '- "different_entity": Two different characters/items share a similar name.',
  '- "figurative": Metaphor, simile, sarcasm, dream, or non-literal expression.',
  '- "unclear": Ambiguous; not enough context to be sure.',
  'Return JSON matching { verdict, confidence (0..1), explanation, suggested_fix }.',
  'Only suggest minimal text edits in suggested_fix when verdict="true_contradiction". Never rewrite full prose.',
].join('\n');

function formatVerificationUserPrompt(c: ContradictionCandidate): string {
  return [
    `CANDIDATE TYPE: ${c.kind}`,
    `ENTITY: ${c.entityName} (${c.entityId})`,
    `ATTRIBUTE: ${c.attributeLabel} (${c.attribute})`,
    `RULE NOTE: ${c.deterministicReason}`,
    ``,
    `EVIDENCE A (Ch. ${c.chapterA}, story_time=${c.storyTimeA}, value="${c.valueA}"):`,
    `Quote: "${c.evidenceA}"`,
    `Surrounding context:\n${c.surroundingContextA}`,
    ``,
    `EVIDENCE B (Ch. ${c.chapterB}, story_time=${c.storyTimeB}, value="${c.valueB}"):`,
    `Quote: "${c.evidenceB}"`,
    `Surrounding context:\n${c.surroundingContextB}`,
  ].join('\n');
}

export async function verifyCandidateWithProvider(params: {
  provider: LLMProvider;
  model?: string;
  candidate: ContradictionCandidate;
  signal?: AbortSignal;
}): Promise<VerificationOutput | null> {
  return params.provider.generateJSON(
    VerificationOutputSchema,
    [
      { role: 'system', content: VERIFICATION_SYSTEM_PROMPT },
      { role: 'user', content: formatVerificationUserPrompt(params.candidate) },
    ],
    {
      model: params.model,
      temperature: 0.1,
      signal: params.signal,
    }
  );
}

/**
 * Runs pure-TS contradiction candidate generation, skips existing decisions,
 * verifies unseen/updated candidates via the Verification model, applies confidence
 * threshold gating (default 0.8), routes 'unclear' to the quiet Maybe list,
 * and auto-resolves prior open signature issues that no longer reproduce.
 */
export async function runContradictionDetectionPipeline(params: {
  db: Database.Database;
  verificationProvider?: LLMProvider | null;
  verificationModel?: string;
  confidenceThreshold?: number;
  registry?: AttributeRegistryConfig;
  crossBookCandidates?: ContradictionCandidate[];
  signal?: AbortSignal;
}): Promise<ContradictionPipelineResult> {
  const { db } = params;
  const threshold = params.confidenceThreshold ?? 0.8;
  const registry = params.registry || DEFAULT_ATTRIBUTE_REGISTRY;

  const intraBookCandidates = generateContradictionCandidates(db, {
    registry,
    skipExistingDecisions: true,
  });
  const candidates =
    params.crossBookCandidates && params.crossBookCandidates.length > 0
      ? [...intraBookCandidates, ...params.crossBookCandidates]
      : intraBookCandidates;

  const activeSignatureSet = new Set(candidates.map((c) => c.signature));

  // Existing open issues keyed by signature
  const existingOpenBySig = new Map<
    string,
    { id: string; evidenceA: string; evidenceB: string }
  >();
  const existingRows = db
    .prepare(
      `SELECT id, issue_signature, extra_json FROM issues
       WHERE status = 'open' AND issue_signature IS NOT NULL`
    )
    .all() as Array<{
    id: string;
    issue_signature: string;
    extra_json: string;
  }>;

  let autoResolved = 0;
  const changedIssueIds: string[] = [];
  const resolveStmt = db.prepare(
    `UPDATE issues SET status = 'resolved' WHERE id = ? AND status = 'open'`
  );

  for (const row of existingRows) {
    if (!activeSignatureSet.has(row.issue_signature)) {
      const res = resolveStmt.run(row.id);
      if (res.changes > 0) changedIssueIds.push(row.id);
      autoResolved += res.changes;
    } else {
      let extra: Partial<CanonConflict> = {};
      try {
        extra = JSON.parse(row.extra_json || '{}');
      } catch {
        extra = {};
      }
      existingOpenBySig.set(row.issue_signature, {
        id: row.id,
        evidenceA: extra.evidenceA || '',
        evidenceB: extra.conflictingText || '',
      });
    }
  }

  // Decide which candidates need fresh verification
  const toVerify = candidates.filter((cand) => {
    const existing = existingOpenBySig.get(cand.signature);
    if (!existing) return true;
    // Re-verify only if evidence text changed
    return (
      existing.evidenceA !== cand.evidenceA ||
      existing.evidenceB !== cand.evidenceB
    );
  });

  const verifications: Array<{
    candidate: ContradictionCandidate;
    result: VerificationOutput | null;
  }> = [];

  if (params.verificationProvider && toVerify.length > 0) {
    for (const candidate of toVerify) {
      if (params.signal?.aborted) break;
      const result = await verifyCandidateWithProvider({
        provider: params.verificationProvider,
        model: params.verificationModel,
        candidate,
        signal: params.signal,
      });
      verifications.push({ candidate, result });
    }
  }

  let openCreated = 0;
  let maybeCreated = 0;

  if (verifications.length > 0) {
    const upsertIssueStmt = db.prepare(`
      INSERT INTO issues (
        id, kind, fact_a_id, fact_b_id, status, confidence, explanation, created_at,
        extra_json, issue_signature, verdict, is_maybe, suggested_fix, scene_id, paragraph_id
      ) VALUES (
        @id, @kind, @fact_a_id, @fact_b_id, @status, @confidence, @explanation, @created_at,
        @extra_json, @issue_signature, @verdict, @is_maybe, @suggested_fix, @scene_id, @paragraph_id
      )
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        confidence = excluded.confidence,
        explanation = excluded.explanation,
        extra_json = excluded.extra_json,
        verdict = excluded.verdict,
        is_maybe = excluded.is_maybe,
        suggested_fix = excluded.suggested_fix,
        scene_id = excluded.scene_id,
        paragraph_id = excluded.paragraph_id
    `);

    const tx = db.transaction(() => {
      for (const { candidate, result } of verifications) {
        if (!result) continue;

        const existing = existingOpenBySig.get(candidate.signature);
        const isTrueContradiction =
          result.verdict === 'true_contradiction' &&
          result.confidence >= threshold;
        const isUnclear = result.verdict === 'unclear';

        if (!isTrueContradiction && !isUnclear) {
          // Verification cleared it (legit_change / different_entity / figurative) or below threshold
          if (existing) {
            const res = resolveStmt.run(existing.id);
            if (res.changes > 0) changedIssueIds.push(existing.id);
            autoResolved += res.changes;
          }
          continue;
        }

        const issueId =
          existing?.id ||
          `iss_${crypto
            .createHash('sha256')
            .update(candidate.signature)
            .digest('hex')
            .slice(0, 12)}`;

        changedIssueIds.push(issueId);

        const isMaybe = isUnclear ? 1 : 0;
        const extraConflict: CanonConflict = {
          id: issueId,
          sceneId: candidate.sceneBId || '',
          chapterNumber: candidate.chapterB,
          paragraphIndex: candidate.paragraphBIdx ?? 1,
          entityId: candidate.entityId,
          entityName: candidate.entityName,
          attribute: candidate.attributeLabel,
          establishedValue: candidate.valueA,
          establishedFromChapter: candidate.chapterA,
          establishedUntilChapter: Math.max(
            candidate.chapterA,
            candidate.chapterB - 1
          ),
          conflictingText: candidate.evidenceB,
          proposedValue: candidate.valueB,
          status: 'contradiction',
          dbStatus: 'open',
          ruleTriggered: candidate.kind,
          ruleExplanation: candidate.deterministicReason,
          note: result.explanation,
          suggestedFix: result.suggested_fix ?? undefined,
          confidence: result.confidence,
          verdict: result.verdict,
          isMaybe: Boolean(isMaybe),
          issueSignature: candidate.signature,
          evidenceA: candidate.evidenceA,
          sceneAId: candidate.sceneAId,
          paragraphAIndex: candidate.paragraphAIdx,
          sourceBookId: candidate.sourceBookId ?? null,
          sourceBookTitle: candidate.sourceBookTitle ?? null,
          sourceBookOrder: candidate.sourceBookOrder ?? null,
        };

        upsertIssueStmt.run({
          id: issueId,
          kind: candidate.kind,
          fact_a_id: candidate.sourceBookId ? null : candidate.factAId,
          fact_b_id: candidate.factBId,
          status: 'open',
          confidence: result.confidence,
          explanation: result.explanation,
          created_at: new Date().toISOString(),
          extra_json: JSON.stringify(extraConflict),
          issue_signature: candidate.signature,
          verdict: result.verdict,
          is_maybe: isMaybe,
          suggested_fix: result.suggested_fix,
          scene_id: candidate.sceneBId,
          paragraph_id: candidate.paragraphBId,
        });

        if (isMaybe) {
          maybeCreated += 1;
        } else {
          openCreated += 1;
        }
      }
    });

    tx();
  }

  return {
    candidatesEvaluated: toVerify.length,
    openCreated,
    maybeCreated,
    autoResolved,
    changedIssueIds: Array.from(new Set(changedIssueIds)),
    issues: getIssuesFromDb(db),
  };
}
