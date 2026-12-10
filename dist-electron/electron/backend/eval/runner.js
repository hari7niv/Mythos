"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runEvaluationHarness = runEvaluationHarness;
exports.formatEvalReportTable = formatEvalReportTable;
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const db_1 = require("../db");
const extractParagraph_1 = require("../pipeline/extractParagraph");
const verifyContradiction_1 = require("../pipeline/verifyContradiction");
const corpus_1 = require("./corpus");
function norm(s) {
    return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
}
function issueMatchesCase(iss, c) {
    const entA = norm(iss.entityName || '');
    const entB = norm(c.entityName || '');
    const entMatch = entA === entB ||
        entA.includes(entB.split('_')[0]) ||
        entB.includes(entA.split('_')[0]);
    if (!entMatch)
        return false;
    const attrA = norm(iss.attribute || '');
    const attrB = norm(c.attribute || '');
    const attrMatch = attrA === attrB ||
        (attrB === 'eye_color' && attrA.includes('eye')) ||
        (attrB === 'hair_color' && attrA.includes('hair')) ||
        (attrB === 'status' &&
            (attrA.includes('status') ||
                iss.ruleTriggered === 'terminal_presence')) ||
        (attrB === 'location' && attrA.includes('location'));
    if (!attrMatch)
        return false;
    if (iss.sceneId && iss.sceneId === c.sceneId)
        return true;
    if (iss.chapterNumber === c.chapterNumber) {
        // Disambiguate flashback / dream / present scenes inside same chapter
        if (c.sceneId.includes('flashback') || c.sceneId.includes('dream')) {
            return iss.sceneId === c.sceneId;
        }
        return true;
    }
    return false;
}
async function runEvaluationHarness(params) {
    const start = Date.now();
    const fixture = (0, corpus_1.buildPublicDomainEvalFixture)();
    const tmpDir = fs_1.default.mkdtempSync(path_1.default.join(os_1.default.tmpdir(), 'mythos-eval-'));
    const repo = new db_1.SqliteBookRepository(tmpDir);
    try {
        const created = repo.createBook({
            title: fixture.title,
            author: fixture.author,
        });
        const chaptersMap = new Map();
        const scenesObj = {};
        fixture.scenes.forEach((sc, idx) => {
            if (!chaptersMap.has(sc.chapterNumber)) {
                chaptersMap.set(sc.chapterNumber, {
                    title: sc.chapterTitle,
                    sceneIds: [],
                });
            }
            chaptersMap.get(sc.chapterNumber).sceneIds.push(sc.sceneId);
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
        const binderChapters = Array.from(chaptersMap.entries()).map(([chNum, chData]) => ({
            id: `ch_${chNum}`,
            title: chData.title,
            type: 'chapter',
            chapterNumber: chNum,
            children: chData.sceneIds.map((sid) => ({
                id: `b-${sid}`,
                title: scenesObj[sid].title,
                type: 'scene',
                chapterNumber: chNum,
                sceneId: sid,
            })),
        }));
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
        const db = (0, db_1.openBookDatabase)(repo.bookFilePath(created.id));
        let paragraphsProcessed = 0;
        let issues = [];
        try {
            // Seed canonical confirmed entities with their flags (e.g. Darcy impossibleLocationJumps)
            db.prepare(`DELETE FROM entities`).run();
            const insertEnt = db.prepare(`INSERT INTO entities (id, name, category, role, color, initials, status, data_json)
         VALUES (?, ?, ?, 'Cast', '#444', ?, 'confirmed', ?)`);
            for (const eh of fixture.entityHints) {
                const initials = eh.name
                    .split(/\s+/)
                    .map((w) => w[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase();
                insertEnt.run(eh.id, eh.name, eh.category, initials, JSON.stringify(eh.impossibleLocationJumps ? { impossibleLocationJumps: true } : {}));
            }
            const registry = repo.getAttributeRegistry();
            const paraStmt = db.prepare(`SELECT id, idx, text_hash FROM paragraphs WHERE scene_id = ? ORDER BY idx ASC`);
            for (const sc of fixture.scenes) {
                (0, db_1.diffAndSyncSceneParagraphs)(db, sc.sceneId, sc.paragraphs);
                const rows = paraStmt.all(sc.sceneId);
                for (const row of rows) {
                    await (0, extractParagraph_1.extractAndPersistParagraph)({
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
            const pipelineRes = await (0, verifyContradiction_1.runContradictionDetectionPipeline)({
                db,
                verificationProvider: params.verificationProvider ?? params.extractionProvider,
                verificationModel: params.verificationModel ?? params.extractionModel,
                confidenceThreshold: 0.8,
                registry,
            });
            issues = pipelineRes.issues;
        }
        finally {
            db.close();
        }
        const openIssues = issues.filter((i) => (i.dbStatus ? i.dbStatus === 'open' : i.status === 'contradiction') && !i.isMaybe);
        const matchedIssueIds = new Set();
        const positiveCases = fixture.cases.filter((c) => c.expectedFlag);
        const negativeFixtures = fixture.cases.filter((c) => !c.expectedFlag);
        const matchedCases = [];
        const attrBuckets = new Map();
        const ensureBucket = (attr) => {
            if (!attrBuckets.has(attr)) {
                attrBuckets.set(attr, { tp: 0, fp: 0, fn: 0 });
            }
            return attrBuckets.get(attr);
        };
        for (const c of positiveCases) {
            const hit = openIssues.find((iss) => issueMatchesCase(iss, c));
            const b = ensureBucket(c.attribute);
            if (hit) {
                matchedIssueIds.add(hit.id);
                b.tp += 1;
            }
            else {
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
        const negativeCases = [];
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
        const unmatchedOpenIssues = [];
        for (const iss of openIssues) {
            if (matchedIssueIds.has(iss.id))
                continue;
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
        const perAttribute = Array.from(attrBuckets.entries()).map(([attribute, counts]) => {
            const precision = counts.tp + counts.fp > 0
                ? Number((counts.tp / (counts.tp + counts.fp)).toFixed(3))
                : 1;
            const recall = counts.tp + counts.fn > 0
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
        const report = {
            timestamp: new Date().toISOString(),
            modelName: params.extractionModel,
            verificationModelName: params.verificationModel ?? params.extractionModel,
            providerName: params.extractionProvider.name,
            durationMs: Date.now() - start,
            paragraphsProcessed,
            totalIssuesFlagged: openIssues.length,
            overallPrecision: totalTp + totalFp > 0
                ? Number((totalTp / (totalTp + totalFp)).toFixed(3))
                : 1,
            overallRecall: totalTp + totalFn > 0
                ? Number((totalTp / (totalTp + totalFn)).toFixed(3))
                : 1,
            perAttribute,
            negativeCases,
            matchedCases,
            unmatchedOpenIssues,
        };
        if (params.outPath) {
            fs_1.default.mkdirSync(path_1.default.dirname(path_1.default.resolve(params.outPath)), {
                recursive: true,
            });
            fs_1.default.writeFileSync(params.outPath, JSON.stringify(report, null, 2), 'utf-8');
        }
        return report;
    }
    finally {
        await repo.flushPendingBackups().catch(() => { });
        fs_1.default.rmSync(tmpDir, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 50,
        });
    }
}
function formatEvalReportTable(report) {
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
        lines.push(`  ${a.attribute.padEnd(14)}  ${String(a.truePositives).padStart(2)}   ${String(a.falsePositives).padStart(2)}   ${String(a.falseNegatives).padStart(2)}   ${(a.precision * 100).toFixed(1).padStart(7)}%   ${(a.recall * 100).toFixed(1).padStart(6)}%`);
    }
    lines.push('', 'Negative Cases (must NOT flag):');
    for (const n of report.negativeCases) {
        lines.push(`  [${n.passed ? 'PASS' : 'FAIL'}] ${n.kind}: ${n.description} (flags: ${n.falseFlagCount})`);
    }
    return lines.join('\n');
}
