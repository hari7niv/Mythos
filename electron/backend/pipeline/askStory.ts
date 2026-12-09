import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type {
  LoreCitation,
  LoreQAEntry,
  LoreQueryScope,
  RoleAssignment,
} from '../../../src/types/studio';
import type { LLMProvider } from '../providers/types';
import { computePromptTokenBudget, estimateTokens } from './contextPack';
import { cosineSimilarity, decodeVector } from './embeddings';

export const NO_MANUSCRIPT_ANSWER = "I couldn't find that in your manuscript.";

export interface RetrievedPassage {
  paragraphId: string;
  sceneId: string;
  sceneTitle: string;
  chapterNumber: number;
  paragraphIndex: number;
  storyTime: number;
  text: string;
  score: number;
  ftsScore: number;
  embeddingScore: number;
  factScore: number;
  matchedFacts: string[];
}

export interface AskStoryRetrievalResult {
  passages: RetrievedPassage[];
  directFacts: Array<{
    paragraphId: string;
    entityName: string;
    attribute: string;
    value: string;
    certainty: string;
    evidence: string;
    chapterNumber: number;
    paragraphIndex: number;
  }>;
  chapterSummaries: Array<{
    chapterNumber: number;
    summary: string;
  }>;
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'what',
  'when',
  'where',
  'which',
  'who',
  'whom',
  'how',
  'does',
  'did',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'into',
  'about',
  'yet',
  'your',
]);

function extractQueryTokens(query: string): string[] {
  const words = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(words));
}

function sanitizeFtsQuery(tokens: string[]): string {
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

/**
 * Hybrid retrieval combining:
 *  1. SQLite FTS5 BM25 lexical matches
 *  2. Embedding cosine similarity (brute-force over stored BLOB vectors)
 *  3. Direct SQLite fact & entity alias lookups
 * Strictly spoiler-scoped to scenes with `chapter_number <= scope.maxChapter`.
 */
export async function retrieveAskStoryContext(params: {
  db: Database.Database;
  query: string;
  scope: LoreQueryScope;
  embeddingsProvider?: LLMProvider | null;
  embeddingsModel?: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<AskStoryRetrievalResult> {
  const { db, query, scope } = params;
  const maxChapter = Math.max(0, scope.maxChapter);
  const limit = params.limit ?? 8;
  const tokens = extractQueryTokens(query);

  // Scoped base paragraphs map (enforces chapter <= maxChapter strictly)
  const scopedRows = db
    .prepare(
      `SELECT p.id AS paragraphId, p.scene_id AS sceneId, p.idx AS paragraphIndex,
              p.text, s.title AS sceneTitle, s.chapter_number AS chapterNumber,
              s.story_time AS storyTime, s.pov_entity_id AS povId, s.cast_ids_json AS castJson
       FROM paragraphs p
       JOIN scenes s ON s.id = p.scene_id
       WHERE s.chapter_number <= ?`
    )
    .all(maxChapter) as Array<{
    paragraphId: string;
    sceneId: string;
    paragraphIndex: number;
    text: string;
    sceneTitle: string;
    chapterNumber: number;
    storyTime: number;
    povId: string | null;
    castJson: string;
  }>;

  if (scopedRows.length === 0) {
    return { passages: [], directFacts: [], chapterSummaries: [] };
  }

  const passageById = new Map<string, RetrievedPassage>();
  for (const r of scopedRows) {
    passageById.set(r.paragraphId, {
      paragraphId: r.paragraphId,
      sceneId: r.sceneId,
      sceneTitle: r.sceneTitle,
      chapterNumber: r.chapterNumber,
      paragraphIndex: r.paragraphIndex,
      storyTime: r.storyTime,
      text: r.text,
      score: 0,
      ftsScore: 0,
      embeddingScore: 0,
      factScore: 0,
      matchedFacts: [],
    });
  }

  // 1. SQLite FTS5 channel
  const ftsQuery = sanitizeFtsQuery(tokens);
  if (ftsQuery) {
    try {
      const ftsHits = db
        .prepare(
          `SELECT p.id AS paragraphId, bm25(paragraphs_fts) AS rank
           FROM paragraphs_fts f
           JOIN paragraphs p ON p.rowid = f.rowid
           JOIN scenes s ON s.id = p.scene_id
           WHERE paragraphs_fts MATCH ? AND s.chapter_number <= ?
           ORDER BY rank ASC
           LIMIT 25`
        )
        .all(ftsQuery, maxChapter) as Array<{
        paragraphId: string;
        rank: number;
      }>;

      ftsHits.forEach((hit, idx) => {
        const entry = passageById.get(hit.paragraphId);
        if (!entry) return;
        const normalized = 1 / (1 + idx * 0.25);
        entry.ftsScore = Math.max(entry.ftsScore, normalized);
      });
    } catch {
      // Fallback substring token score if FTS query cannot execute
      for (const entry of passageById.values()) {
        const low = entry.text.toLowerCase();
        const hits = tokens.filter((t) => low.includes(t)).length;
        if (hits > 0) {
          entry.ftsScore = Math.min(1, hits / Math.max(1, tokens.length));
        }
      }
    }
  }

  // 2. Embedding cosine similarity channel
  if (params.embeddingsProvider) {
    try {
      const qVecs = await params.embeddingsProvider.embed([query], {
        model: params.embeddingsModel,
        signal: params.signal,
      });
      const qVec = qVecs?.[0];
      if (qVec && qVec.length > 0) {
        const embRows = (
          params.embeddingsModel
            ? db
                .prepare(
                  `SELECT e.paragraph_id, e.vector
                   FROM embeddings e
                   JOIN paragraphs p ON p.id = e.paragraph_id
                   JOIN scenes s ON s.id = p.scene_id
                   WHERE e.model = ? AND s.chapter_number <= ?`
                )
                .all(params.embeddingsModel, maxChapter)
            : db
                .prepare(
                  `SELECT e.paragraph_id, e.vector
                   FROM embeddings e
                   JOIN paragraphs p ON p.id = e.paragraph_id
                   JOIN scenes s ON s.id = p.scene_id
                   WHERE s.chapter_number <= ?`
                )
                .all(maxChapter)
        ) as Array<{ paragraph_id: string; vector: Buffer }>;

        for (const row of embRows) {
          const entry = passageById.get(row.paragraph_id);
          if (!entry) continue;
          const vec = decodeVector(row.vector);
          const sim = cosineSimilarity(qVec, vec);
          if (sim > 0) {
            entry.embeddingScore = Math.max(entry.embeddingScore, sim);
          }
        }
      }
    } catch {
      // Embedding provider unavailable -> rely cleanly on FTS5 + fact lookups
    }
  }

  // 3. Direct fact lookups (spoiler-scoped to chapterNumber <= maxChapter)
  const factRows = db
    .prepare(
      `SELECT f.entity_id, e.name AS entityName, f.attribute, f.value, f.value_norm,
              f.certainty, f.evidence, f.paragraph_id AS paragraphId,
              p.idx AS paragraphIndex, s.chapter_number AS chapterNumber
       FROM facts f
       JOIN entities e ON e.id = f.entity_id
       JOIN paragraphs p ON p.id = f.paragraph_id
       JOIN scenes s ON s.id = p.scene_id
       WHERE s.chapter_number <= ? AND e.status != 'ignored'`
    )
    .all(maxChapter) as Array<{
    entity_id: string;
    entityName: string;
    attribute: string;
    value: string;
    value_norm: string;
    certainty: string;
    evidence: string;
    paragraphId: string;
    paragraphIndex: number;
    chapterNumber: number;
  }>;

  const directFacts: AskStoryRetrievalResult['directFacts'] = [];
  for (const fr of factRows) {
    const factHaystack = `${fr.entityName} ${fr.attribute.replace(/[_/]/g, ' ')} ${fr.value} ${fr.evidence}`.toLowerCase();
    let tokenMatches = tokens.filter((t) => factHaystack.includes(t)).length;
    if (scope.characterId && fr.entity_id === scope.characterId) {
      tokenMatches += 1;
    }
    if (tokenMatches > 0) {
      const fScore = Math.min(1, tokenMatches / Math.max(1, tokens.length));
      const entry = passageById.get(fr.paragraphId);
      if (entry) {
        entry.factScore = Math.max(entry.factScore, fScore);
        entry.matchedFacts.push(
          `${fr.entityName} ${fr.attribute}=${fr.value} (${fr.certainty})`
        );
      }
      directFacts.push({
        paragraphId: fr.paragraphId,
        entityName: fr.entityName,
        attribute: fr.attribute,
        value: fr.value,
        certainty: fr.certainty,
        evidence: fr.evidence,
        chapterNumber: fr.chapterNumber,
        paragraphIndex: fr.paragraphIndex,
      });
    }
  }

  // Compute combined relevance score
  for (const p of passageById.values()) {
    const combined =
      p.ftsScore * 1.0 + p.embeddingScore * 1.6 + p.factScore * 1.4;
    if (combined === 0) continue;

    let boost = 0;
    if (scope.characterId) {
      const low = p.text.toLowerCase();
      if (low.includes(scope.characterId.toLowerCase())) boost += 0.15;
    }
    p.score = combined + boost;
  }

  const ranked = Array.from(passageById.values())
    .filter((p) => p.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.chapterNumber - b.chapterNumber ||
        a.paragraphIndex - b.paragraphIndex
    )
    .slice(0, limit);

  const chapterSummaries = db
    .prepare(
      `SELECT chapter_number AS chapterNumber, summary
       FROM chapter_summaries
       WHERE chapter_number <= ? AND summary != ''
       ORDER BY max_story_time ASC, chapter_number ASC`
    )
    .all(maxChapter) as Array<{ chapterNumber: number; summary: string }>;

  return {
    passages: ranked,
    directFacts: directFacts.slice(0, 10),
    chapterSummaries,
  };
}

export function extractCitedParagraphIds(text: string): string[] {
  const ids: string[] = [];
  const bracketRe = /\[pid:([^\s\],;]+)(?:[^\]]*)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(text)) !== null) {
    if (m[1]) ids.push(m[1].trim());
  }
  const looseRe = /\bpid:([a-zA-Z0-9_:-]+)/gi;
  while ((m = looseRe.exec(text)) !== null) {
    if (m[1] && !ids.includes(m[1].trim())) {
      ids.push(m[1].trim());
    }
  }
  return Array.from(new Set(ids));
}

function cleanCitationMarkup(rawAnswer: string): string {
  return rawAnswer
    .replace(/\s*\[pid:([^\]]+)\]/gi, '')
    .replace(/\s*\(pid:([^)]+)\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const ASK_STORY_SYSTEM_PROMPT = [
  'You are a forensic manuscript continuity assistant.',
  'Answer the question ONLY from the retrieved passages and facts provided below.',
  'Rules:',
  '1. NEVER invent, extrapolate, or use outside knowledge.',
  '2. Every factual statement MUST include an inline citation using the exact paragraph id tag format [pid:PARAGRAPH_ID].',
  '3. If the retrieved passages do NOT explicitly answer the question, reply strictly with:',
  `   ${NO_MANUSCRIPT_ANSWER}`,
].join('\n');

export async function answerAskStory(params: {
  db: Database.Database;
  query: string;
  scope: LoreQueryScope;
  chatProvider: LLMProvider;
  chatModel?: string;
  roleConfig?: Partial<RoleAssignment>;
  embeddingsProvider?: LLMProvider | null;
  embeddingsModel?: string;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}): Promise<LoreQAEntry> {
  const { db, query, scope } = params;
  const maxChapter = Math.max(0, scope.maxChapter);
  const scopeLabel = scope.characterId
    ? `Character Scope · Ch. 1–${maxChapter}`
    : `Scope: Ch. 1–${maxChapter}`;

  const retrieved = await retrieveAskStoryContext({
    db,
    query,
    scope,
    embeddingsProvider: params.embeddingsProvider,
    embeddingsModel: params.embeddingsModel,
    signal: params.signal,
  });

  if (retrieved.passages.length === 0) {
    return {
      id: `qa_${crypto.randomUUID().slice(0, 10)}`,
      query,
      scopeLabel,
      characterScopeId: scope.characterId,
      timestamp: new Date().toISOString(),
      answer: NO_MANUSCRIPT_ANSWER,
      citations: [],
    };
  }

  const contextLines: string[] = [];
  if (retrieved.chapterSummaries.length > 0) {
    contextLines.push(
      `SCOPED CHAPTER SUMMARIES (Ch. <= ${maxChapter}):\n` +
        retrieved.chapterSummaries
          .map((cs) => `- Ch. ${cs.chapterNumber}: ${cs.summary}`)
          .join('\n')
    );
  }
  if (retrieved.directFacts.length > 0) {
    contextLines.push(
      `RETRIEVED DIRECT FACTS:\n` +
        retrieved.directFacts
          .map(
            (f) =>
              `- [pid:${f.paragraphId} | Ch. ${f.chapterNumber}, ¶${f.paragraphIndex}] ${f.entityName} ${f.attribute}=${f.value} (${f.certainty}) — "${f.evidence}"`
          )
          .join('\n')
    );
  }
  contextLines.push(
    `RETRIEVED PASSAGES:\n` +
      retrieved.passages
        .map(
          (p) =>
            `[pid:${p.paragraphId} | Ch. ${p.chapterNumber} "${p.sceneTitle}", ¶${p.paragraphIndex}] ${p.text}`
        )
        .join('\n\n')
  );

  const tokenBudget = computePromptTokenBudget({
    contextLength: params.roleConfig?.contextLength ?? 8192,
    maxOutputTokens: params.roleConfig?.maxOutputTokens ?? 1500,
    schemaTokens: 250,
  });

  const maxContextChars = Math.floor(tokenBudget * 3.5);
  let userContent = `QUESTION: ${query}\n\n${contextLines.join('\n\n')}`;
  if (estimateTokens(userContent) > tokenBudget) {
    userContent = userContent.slice(0, maxContextChars);
  }

  const rawAnswer = await params.chatProvider.chat(
    [
      { role: 'system', content: ASK_STORY_SYSTEM_PROMPT },
      {
        role: 'user',
        content: userContent,
      },
    ],
    {
      model: params.chatModel,
      temperature: params.roleConfig?.temperature ?? 0.1,
      maxTokens: params.roleConfig?.maxOutputTokens ?? 1500,
      contextLength: params.roleConfig?.contextLength ?? 8192,
      timeoutMs: params.roleConfig?.requestTimeoutMs,
      keepAlive: params.roleConfig?.keepAlive,
      signal: params.signal,
    },
    params.onToken
  );

  // Validate cited paragraph IDs against SQLite (must exist AND satisfy chapter_number <= maxChapter)
  const citedIds = extractCitedParagraphIds(rawAnswer);
  const validateStmt = db.prepare(
    `SELECT p.id, p.scene_id AS sceneId, p.idx AS paragraphIndex, p.text,
            s.chapter_number AS chapterNumber
     FROM paragraphs p
     JOIN scenes s ON s.id = p.scene_id
     WHERE p.id = ? AND s.chapter_number <= ?`
  );

  const validCitations: LoreCitation[] = [];
  const seenIds = new Set<string>();
  for (const pid of citedIds) {
    if (seenIds.has(pid)) continue;
    const row = validateStmt.get(pid, maxChapter) as
      | {
          id: string;
          sceneId: string;
          paragraphIndex: number;
          text: string;
          chapterNumber: number;
        }
      | undefined;
    if (!row) continue;
    seenIds.add(pid);
    validCitations.push({
      chapterNumber: row.chapterNumber,
      paragraphIndex: row.paragraphIndex,
      sceneId: row.sceneId,
      label: `Ch. ${row.chapterNumber}, ¶${row.paragraphIndex}`,
      excerpt: row.text.slice(0, 140),
    });
  }

  // Drop answers with zero valid in-scope citations
  if (
    validCitations.length === 0 ||
    rawAnswer.trim().toLowerCase().includes("couldn't find that in your manuscript")
  ) {
    return {
      id: `qa_${crypto.randomUUID().slice(0, 10)}`,
      query,
      scopeLabel,
      characterScopeId: scope.characterId,
      timestamp: new Date().toISOString(),
      answer: NO_MANUSCRIPT_ANSWER,
      citations: [],
    };
  }

  return {
    id: `qa_${crypto.randomUUID().slice(0, 10)}`,
    query,
    scopeLabel,
    characterScopeId: scope.characterId,
    timestamp: new Date().toISOString(),
    answer: cleanCitationMarkup(rawAnswer) || NO_MANUSCRIPT_ANSWER,
    citations: validCitations,
  };
}
