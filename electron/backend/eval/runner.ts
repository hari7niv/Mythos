import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  CanonConflict,
  RoleAssignment,
  SceneItem,
} from '../../../src/types/studio';
import {
  SqliteBookRepository,
  diffAndSyncSceneParagraphs,
  openBookDatabase,
} from '../db';
import { extractAndPersistParagraph } from '../pipeline/extractParagraph';
import { runContradictionDetectionPipeline } from '../pipeline/verifyContradiction';
import type { LLMProvider } from '../providers/types';
import { buildPublicDomainEvalFixture, type EvalGroundTruthCase } from './corpus';

export interface AttributeEvalMetrics {
  attribute: string;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
}

export interface NegativeCaseResult {
  id: string;
  kind: EvalGroundTruthCase['kind'];
  description: string;
  passed: boolean;
  falseFlagCount: number;
}

export interface EvalReport {
  timestamp: string;
  modelName: string;
  verificationModelName: string;
  providerName: string;
  durationMs: number;
  paragraphsProcessed: number;
  totalIssuesFlagged: number;
  overallPrecision: number;
  overallRecall: number;
  perAttribute: AttributeEvalMetrics[];
  negativeCases: NegativeCaseResult[];
  matchedCases: Array<{
    id: string;
    expectedFlag: boolean;
    detected: boolean;
    passed: boolean;
    description: string;
  }>;
  unmatchedOpenIssues: Array<{
    entityName: string;
    attribute: string;
    chapterNumber: number;
    sceneId: string;
  }>;
}

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

function issueMatchesCase(iss: CanonConflict, c: EvalGroundTruthCase): boolean {
  const entA = norm(iss.entityName || '');
  const entB = norm(c.entityName || '');
  const entMatch =
    entA === entB ||
    entA.includes(entB.split('_')[0]) ||
    entB.includes(entA.split('_')[0]);
  if (!entMatch) return false;

  const attrA = norm(iss.attribute || '');
  const attrB = norm(c.attribute || '');
  const attrMatch =
    attrA === attrB ||
    (attrB === 'eye_color' && attrA.includes('eye')) ||
    (attrB === 'hair_color' && attrA.includes('hair')) ||
    (attrB === 'status' &&
      (attrA.includes('status') ||
        iss.ruleTriggered === 'terminal_presence')) ||
    (attrB === 'location' && attrA.includes('location'));
  if (!attrMatch) return false;

  if (iss.sceneId && iss.sceneId === c.sceneId) return true;
  if (iss.chapterNumber === c.chapterNumber) {
    // Disambiguate flashback / dream / present scenes inside same chapter
    if (c.sceneId.includes('flashback') || c.sceneId.includes('dream')) {
      return iss.sceneId === c.sceneId;
    }
    return true;
  }
  return false;
}

export async function runEvaluationHarness(params: {
  extractionProvider: LLMProvider;
  extractionModel: string;
  verificationProvider?: LLMProvider;
  verificationModel?: string;
  extractionRoleConfig?: RoleAssignment;
  outPath?: string;
}): Promise<EvalReport> {
  const start = Date.now();
  const fixture = buildPublicDomainEvalFixture();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-eval-'));
  const repo = new SqliteBookRepository(tmpDir);

  try {
    const created = repo.createBook({
      title: fixture.title,
      author: fixture.author,
    });

    const chaptersMap = new Map<number, { title: string; sceneIds: string[] }>();
    const scenesObj: Record<string, SceneItem> = {};

    fixture.scenes.forEach((sc, idx) => {
      if (!chaptersMap.has(sc.chapterNumber)) {
        chaptersMap.set(sc.chapterNumber, {
          title: sc.chapterTitle,
          sceneIds: [],
        });
      }
      chaptersMap.get(sc.chapterNumber)!.sceneIds.push(sc.sceneId);
      const html = sc.paragraphs
        .map((p) => `<p data-pid="${p.pid}">${p.text}</p>`)
        .join('');
      scenesObj[sc.sceneId] = {
        id: sc.sceneId,
        parentId: `ch_${sc.chapterNumber}`,
        type: 'scene',
        title: sc.title,
        chapterNumber: sc.chapterNumber,
        sequenceIndex: idx,
        storyTime: sc.storyTime,
        timeMode: sc.timeMode,
        povCharacterId: '',
        dateline: '',
        beatSummary: '',
        locationId: '',
        castIds: [],
        contentHtml: html,
        wordCount: html.split(/\s+/).length,
        spellingIssues: [],
      };
    });

    const binderChapters = Array.from(chaptersMap.entries()).map(
      ([chNum, chData]) => ({
        id: `ch_${chNum}`,
        title: chData.title,
        type: 'chapter' as const,
        chapterNumber: chNum,
        children: chData.sceneIds.map((sid) => ({
          id: `b-${sid}`,
          title: scenesObj[sid].title,
          type: 'scene' as const,
          chapterNumber: chNum,
          sceneId: sid,
        })),
      })
    );

    await repo.saveBook({
      ...created,
      totalChapters: chaptersMap.size,
      binder: [
        {
          id: 'part_eval',
          title: 'Part I',
          type: 'part',
          children: binderChapters,
        },
      ],
      scenes: scenesObj,
      activeSceneId: fixture.scenes[0].sceneId,
    });

    const db = openBookDatabase(repo.bookFilePath(created.id));
    let paragraphsProcessed = 0;
    let issues: CanonConflict[] = [];

    try {
      // Seed canonical confirmed entities with their flags (e.g. Darcy impossibleLocationJumps)
      db.prepare(`DELETE FROM entities`).run();
      const insertEnt = db.prepare(
        `INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES (?, ?, ?, 'Cast', '#444', ?, 'confirmed', ?)`
      );
      for (const eh of fixture.entityHints) {
        const initials = eh.name
          .split(/\s+/)
          .map((w) => w[0])
          .join('')
          .slice(0, 2)
          .toUpperCase();
        insertEnt.run(
          eh.id,
          eh.name,
          eh.category,
          initials,
          JSON.stringify(
            eh.impossibleLocationJumps ? { impossibleLocationJumps: true } : {}
          )
        );
      }

      const registry = repo.getAttributeRegistry();
      const paraStmt = db.prepare(
        `SELECT id, idx, text_hash FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC`
      );
      for (const sc of fixture.scenes) {
        diffAndSyncSceneParagraphs(db, sc.sceneId, sc.paragraphs);
        const rows = paraStmt.all(sc.sceneId) as Array<{
          id: string;
          idx: number;
          text_hash: string;
        }>;
        for (const row of rows) {
          await extractAndPersistParagraph({
            db,
            provider: params.extractionProvider,
            model: params.extractionModel,
            sceneId: sc.sceneId,
            paragraphId: row.id,
            paragraphIdx: row.idx,
            textHash: row.text_hash,
            registry,
            roleConfig: params.extractionRoleConfig,
          });
          paragraphsProcessed += 1;
        }
      }

      const pipelineRes = await runContradictionDetectionPipeline({
        db,
        verificationProvider:
          params.verificationProvider ?? params.extractionProvider,
        verificationModel: params.verificationModel ?? params.extractionModel,
        confidenceThreshold: 0.8,
        registry,
      });
      issues = pipelineRes.issues;
    } finally {
      db.close();
    }

    const openIssues = issues.filter(
      (i) => (i.dbStatus ? i.dbStatus === 'open' : i.status === 'contradiction') && !i.isMaybe
    );

    const matchedIssueIds = new Set<string>();
    const positiveCases = fixture.cases.filter((c) => c.expectedFlag);
    const negativeFixtures = fixture.cases.filter((c) => !c.expectedFlag);

    const matchedCases: EvalReport['matchedCases'] = [];
    const attrBuckets = new Map<
      string,
      { tp: number; fp: number; fn: number }
    >();
    const ensureBucket = (attr: string) => {
      if (!attrBuckets.has(attr)) {
        attrBuckets.set(attr, { tp: 0, fp: 0, fn: 0 });
      }
      return attrBuckets.get(attr)!;
    };

    for (const c of positiveCases) {
      const hit = openIssues.find((iss) => issueMatchesCase(iss, c));
      const b = ensureBucket(c.attribute);
      if (hit) {
        matchedIssueIds.add(hit.id);
        b.tp += 1;
      } else {
        b.fn += 1;
      }
      matchedCases.push({
        id: c.id,
        expectedFlag: true,
        detected: Boolean(hit),
        passed: Boolean(hit),
        description: c.description,
      });
    }

    const negativeCases: NegativeCaseResult[] = [];
    for (const c of negativeFixtures) {
      const falseHits = openIssues.filter((iss) => issueMatchesCase(iss, c));
      const b = ensureBucket(c.attribute);
      for (const h of falseHits) {
        matchedIssueIds.add(h.id);
        b.fp += 1;
      }
      negativeCases.push({
        id: c.id,
        kind: c.kind,
        description: c.description,
        passed: falseHits.length === 0,
        falseFlagCount: falseHits.length,
      });
      matchedCases.push({
        id: c.id,
        expectedFlag: false,
        detected: falseHits.length > 0,
        passed: falseHits.length === 0,
        description: c.description,
      });
    }

    // Any remaining unmatched open issues count as false positives on their attribute
    const unmatchedOpenIssues: EvalReport['unmatchedOpenIssues'] = [];
    for (const iss of openIssues) {
      if (matchedIssueIds.has(iss.id)) continue;
      const attrKey = norm(iss.attribute || 'other');
      const bucket = ensureBucket(attrKey);
      bucket.fp += 1;
      unmatchedOpenIssues.push({
        entityName: iss.entityName,
        attribute: iss.attribute,
        chapterNumber: iss.chapterNumber,
        sceneId: iss.sceneId,
      });
    }

    const perAttribute: AttributeEvalMetrics[] = Array.from(
      attrBuckets.entries()
    ).map(([attribute, counts]) => {
      const precision =
        counts.tp + counts.fp > 0
          ? Number((counts.tp / (counts.tp + counts.fp)).toFixed(3))
          : 1;
      const recall =
        counts.tp + counts.fn > 0
          ? Number((counts.tp / (counts.tp + counts.fn)).toFixed(3))
          : 1;
      return {
        attribute,
        truePositives: counts.tp,
        falsePositives: counts.fp,
        falseNegatives: counts.fn,
        precision,
        recall,
      };
    });

    const totalTp = perAttribute.reduce((s, a) => s + a.truePositives, 0);
    const totalFp = perAttribute.reduce((s, a) => s + a.falsePositives, 0);
    const totalFn = perAttribute.reduce((s, a) => s + a.falseNegatives, 0);

    const report: EvalReport = {
      timestamp: new Date().toISOString(),
      modelName: params.extractionModel,
      verificationModelName:
        params.verificationModel ?? params.extractionModel,
      providerName: params.extractionProvider.name,
      durationMs: Date.now() - start,
      paragraphsProcessed,
      totalIssuesFlagged: openIssues.length,
      overallPrecision:
        totalTp + totalFp > 0
          ? Number((totalTp / (totalTp + totalFp)).toFixed(3))
          : 1,
      overallRecall:
        totalTp + totalFn > 0
          ? Number((totalTp / (totalTp + totalFn)).toFixed(3))
          : 1,
      perAttribute,
      negativeCases,
      matchedCases,
      unmatchedOpenIssues,
    };

    if (params.outPath) {
      fs.mkdirSync(path.dirname(path.resolve(params.outPath)), {
        recursive: true,
      });
      fs.writeFileSync(
        params.outPath,
        JSON.stringify(report, null, 2),
        'utf-8'
      );
    }

    return report;
  } finally {
    await repo.flushPendingBackups().catch(() => {});
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  }
}

export function formatEvalReportTable(report: EvalReport): string {
  const lines = [
    `Mythos Continuity Evaluation Report`,
    `Model: ${report.modelName} (Verifier: ${report.verificationModelName}) | Provider: ${report.providerName}`,
    `Paragraphs: ${report.paragraphsProcessed} | Flagged: ${report.totalIssuesFlagged} | Duration: ${report.durationMs}ms`,
    `Overall Precision: ${(report.overallPrecision * 100).toFixed(1)}% | Overall Recall: ${(report.overallRecall * 100).toFixed(1)}%`,
    ``,
    `Per-Attribute Metrics:`,
    `  Attribute       TP   FP   FN   Precision   Recall`,
  ];
  for (const a of report.perAttribute) {
    lines.push(
      `  ${a.attribute.padEnd(14)}  ${String(a.truePositives).padStart(2)}   ${String(a.falsePositives).padStart(2)}   ${String(a.falseNegatives).padStart(2)}   ${(a.precision * 100).toFixed(1).padStart(7)}%   ${(a.recall * 100).toFixed(1).padStart(6)}%`
    );
  }
  lines.push('', 'Negative Cases (must NOT flag):');
  for (const n of report.negativeCases) {
    lines.push(
      `  [${n.passed ? 'PASS' : 'FAIL'}] ${n.kind}: ${n.description} (flags: ${n.falseFlagCount})`
    );
  }
  return lines.join('\n');
}
