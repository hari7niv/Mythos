import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBookRepository, openBookDatabase } from '../../db';
import type { LLMProvider } from '../../providers/types';
import { JobQueue } from '../../queue/jobQueue';
import { NO_MANUSCRIPT_ANSWER, answerAskStory, retrieveAskStoryContext } from '../askStory';
import { buildExtractionContextPack } from '../contextPack';
import { embedChangedParagraphs } from '../embeddings';
import { generateChapterAndBookSummaries } from '../summaries';

function hashText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function makeSemanticVector(text: string): number[] {
  const lower = text.toLowerCase();
  const compassScore =
    (lower.includes('compass') ? 1.0 : 0) +
    (lower.includes('silver') ? 0.8 : 0) +
    (lower.includes('drawer') ? 0.6 : 0) +
    (lower.includes('brass') ? 0.4 : 0);
  const traitorScore =
    (lower.includes('traitor') ? 1.0 : 0) +
    (lower.includes('cassian') ? 0.9 : 0) +
    (lower.includes('cipher') ? 0.8 : 0) +
    (lower.includes('crypt') ? 0.5 : 0);
  const weatherScore =
    (lower.includes('rain') ? 1.0 : 0) +
    (lower.includes('harbor') ? 0.8 : 0) +
    (lower.includes('fog') ? 0.6 : 0);
  return [compassScore + 0.05, traitorScore + 0.05, weatherScore + 0.05];
}

function makeMockHierarchicalProvider(options?: {
  chatResponder?: (prompt: string) => string;
  onGenerateJson?: (systemPrompt: string, userPrompt: string) => void;
  onEmbedBatch?: (texts: string[]) => void;
}): LLMProvider {
  return {
    id: 'mock-step9',
    name: 'Mock Step 9 Provider',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    listModels: async () => [{ id: 'mock-model', name: 'mock-model' }],
    generateJSON: async (schema, messages) => {
      const sys = messages.find((m) => m.role === 'system')?.content || '';
      const usr = messages.map((m) => m.content).join('\n');
      options?.onGenerateJson?.(sys, usr);

      if (sys.includes('Summarize the fiction scene')) {
        const isV2 = usr.includes('red lantern');
        const payload = {
          summary: isV2
            ? 'Elena hung the red lantern in the observatory.'
            : 'Elena locked the silver compass inside the desk drawer.',
          evidence_quotes: [
            isV2
              ? 'Elena hung the red lantern'
              : 'Elena locked the silver compass',
          ],
        };
        const parsed = schema.safeParse(payload);
        return parsed.success ? parsed.data : null;
      }

      if (sys.includes('Summarize this chapter')) {
        const isCh1 = usr.includes('CHAPTER 1');
        const isV2 = usr.includes('red lantern');
        const payload = isCh1
          ? {
              summary: isV2
                ? 'Elena signals from the observatory with the red lantern.'
                : 'Elena secures the silver compass in the observatory.',
              end_state: {
                who_is_alive: [{ entity: 'Elena', status: 'alive' }],
                locations: [{ entity: 'Elena', location: 'Observatory' }],
                secrets_known: isV2
                  ? [{ holder: 'Elena', secret: 'Red lantern signal is active' }]
                  : [{ holder: 'Elena', secret: 'Silver compass is hidden in desk' }],
                open_threads: ['Reach the northern crypt'],
              },
              evidence_quotes: [],
            }
          : {
              summary: 'Cassian confesses in the crypt that he stole the cipher.',
              end_state: {
                who_is_alive: [{ entity: 'Cassian', status: 'alive' }],
                locations: [{ entity: 'Cassian', location: 'Northern Crypt' }],
                secrets_known: [{ holder: 'Elena', secret: 'Cassian is the traitor' }],
                open_threads: ['Recover the cipher'],
              },
              evidence_quotes: [],
            };
        const parsed = schema.safeParse(payload);
        return parsed.success ? parsed.data : null;
      }

      if (sys.includes('Synthesize a concise book-level synopsis')) {
        const isV2 = usr.includes('red lantern');
        const payload = {
          synopsis: isV2
            ? 'Elena lights the red lantern signal while uncovering treachery in the north.'
            : 'Elena hides the silver compass and pursues the cipher thief north.',
        };
        const parsed = schema.safeParse(payload);
        return parsed.success ? parsed.data : null;
      }

      return null;
    },
    chat: async (messages, _opts, onToken) => {
      const prompt = messages.map((m) => m.content).join('\n');
      const reply = options?.chatResponder
        ? options.chatResponder(prompt)
        : "I couldn't find that in your manuscript.";
      if (onToken) {
        for (const chunk of reply.split(/(\s+)/)) {
          if (chunk) onToken(chunk);
        }
      }
      return reply;
    },
    embed: async (texts) => {
      options?.onEmbedBatch?.(texts);
      return texts.map((t) => makeSemanticVector(t));
    },
    health: async () => ({
      ok: true,
      latencyMs: 1,
      checkedAt: new Date().toISOString(),
    }),
  };
}

function seedFixtureManuscript(repo: SqliteBookRepository): {
  bookId: string;
  ch1Id: string;
  ch2Id: string;
  p1Id: string;
  p2Id: string;
  p3Id: string;
} {
  const created = repo.createBook({
    title: 'The Compass Cipher',
    author: 'Test Author',
  });
  const bookId = created.id;
  const db = openBookDatabase(repo.bookFilePath(bookId));
  try {
    const ch1 = db
      .prepare(
        `SELECT id, part_id, chapter_number FROM chapters ORDER BY chapter_number ASC LIMIT 1`
      )
      .get() as { id: string; part_id: string; chapter_number: number };
    const ch1Id = ch1.id;
    const sc1 = db
      .prepare(`SELECT id FROM scenes WHERE chapter_id = ? LIMIT 1`)
      .get(ch1Id) as { id: string };

    const ch2Id = 'ch-fixture-2';
    const sc2Id = 'sc-fixture-2';

    db.prepare(
      `INSERT INTO chapters (id, part_id, title, chapter_number, sort_order) VALUES (?, ?, 'Chapter 2: The Crypt', 2, 1)`
    ).run(ch2Id, ch1.part_id);
    db.prepare(
      `INSERT INTO scenes (id, chapter_id, parent_id, title, chapter_number, sequence_index, story_time, time_mode, pov_entity_id, location_entity_id, cast_ids_json, content_html, word_count)
       VALUES (?, ?, ?, 'The Northern Crypt', 2, 0, 2000, 'present', 'ent-elena', 'loc-crypt', '["ent-elena","ent-cassian"]', '', 24)`
    ).run(sc2Id, ch2Id, ch2Id);

    db.prepare(
      `UPDATE scenes SET title = 'The Observatory', story_time = 1000 WHERE id = ?`
    ).run(sc1.id);

    // Seed paragraphs across Chapter 1 and Chapter 2
    db.prepare(`DELETE FROM paragraphs`).run();

    const p1Id = 'par-ch1-compass';
    const p1Text =
      'Elena locked the silver compass inside the oak desk drawer at dawn.';
    const p2Id = 'par-ch1-rain';
    const p2Text = 'Cold rain rattled against the harbor glass all afternoon.';
    const p3Id = 'par-ch2-traitor';
    const p3Text =
      'Inside the northern crypt, Cassian confessed he was the traitor who stole the cipher.';

    const insertPar = db.prepare(
      `INSERT INTO paragraphs (id, scene_id, idx, text, text_hash, status)
       VALUES (?, ?, ?, ?, ?, 'done')`
    );
    insertPar.run(p1Id, sc1.id, 1, p1Text, hashText(p1Text));
    insertPar.run(p2Id, sc1.id, 2, p2Text, hashText(p2Text));
    insertPar.run(p3Id, sc2Id, 1, p3Text, hashText(p3Text));

    // Seed entities and verified direct facts
    db.prepare(
      `INSERT OR IGNORE INTO entities (id, name, category)
       VALUES ('ent-elena', 'Elena', 'character'),
              ('ent-cassian', 'Cassian', 'character')`
    ).run();

    db.prepare(
      `INSERT INTO facts (id, entity_id, attribute, value, value_norm, certainty, paragraph_id, source_hash, story_time, scope, evidence, status)
       VALUES ('fact-1', 'ent-elena', 'possession', 'silver compass in desk drawer', 'silver compass in desk drawer', 'stated', ?, ?, 1001, 'current', 'silver compass inside the oak desk drawer', 'active'),
              ('fact-2', 'ent-cassian', 'allegiance', 'traitor who stole the cipher', 'traitor who stole the cipher', 'stated', ?, ?, 2001, 'current', 'Cassian confessed he was the traitor', 'active')`
    ).run(p1Id, hashText(p1Text), p3Id, hashText(p3Text));

    return { bookId, ch1Id, ch2Id, p1Id, p2Id, p3Id };
  } finally {
    db.close();
  }
}

describe('Step 9: Hierarchical Memory Layers & Ask-Story', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-step9-test-'));
    repo = new SqliteBookRepository(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('generates scene summaries, chapter end_state_json, and book synopsis, and regenerates only on paragraph edits', async () => {
    const fixture = seedFixtureManuscript(repo);
    let jsonCallCount = 0;
    const provider = makeMockHierarchicalProvider({
      onGenerateJson: () => {
        jsonCallCount += 1;
      },
    });

    const db = openBookDatabase(repo.bookFilePath(fixture.bookId));
    try {
      const first = await generateChapterAndBookSummaries({
        db,
        provider,
        model: 'mock-model',
        chapterId: fixture.ch1Id,
      });

      expect(first?.updated).toBe(true);
      expect(first?.scenesUpdated).toBe(1);
      expect(first?.synopsisUpdated).toBe(true);
      expect(first?.endState.locations[0].location).toBe('Observatory');
      expect(first?.endState.secrets_known[0].secret).toContain('Silver compass');

      const sceneRow = db
        .prepare(`SELECT summary FROM scene_summaries LIMIT 1`)
        .get() as { summary: string } | undefined;
      expect(sceneRow?.summary).toContain('silver compass');

      const metaRow = db
        .prepare(`SELECT synopsis FROM books_meta WHERE id = ?`)
        .get(fixture.bookId) as { synopsis: string } | undefined;
      expect(metaRow?.synopsis).toContain('silver compass');

      // Re-running with unchanged hashes should skip LLM calls
      const beforeSecondCalls = jsonCallCount;
      const second = await generateChapterAndBookSummaries({
        db,
        provider,
        model: 'mock-model',
        chapterId: fixture.ch1Id,
      });
      expect(second?.updated).toBe(false);
      expect(jsonCallCount).toBe(beforeSecondCalls);

      // Edit Chapter 1 paragraph -> should regenerate scene, chapter, and book synopsis
      const editedText =
        'Elena hung the red lantern in the observatory window at midnight.';
      db.prepare(
        `UPDATE paragraphs SET text = ?, text_hash = ? WHERE id = ?`
      ).run(editedText, hashText(editedText), fixture.p1Id);

      const third = await generateChapterAndBookSummaries({
        db,
        provider,
        model: 'mock-model',
        chapterId: fixture.ch1Id,
      });
      expect(third?.updated).toBe(true);
      expect(third?.synopsisUpdated).toBe(true);
      expect(third?.summary).toContain('red lantern');

      const updatedMeta = db
        .prepare(`SELECT synopsis FROM books_meta WHERE id = ?`)
        .get(fixture.bookId) as { synopsis: string };
      expect(updatedMeta.synopsis).toContain('red lantern');
    } finally {
      db.close();
    }
  });

  it('triggers chapter summary via flushChapterSummary and idle timer, and injects previous end_state_json in story_time order into contextPack', async () => {
    const fixture = seedFixtureManuscript(repo);
    const provider = makeMockHierarchicalProvider();
    const queue = new JobQueue({
      repo,
      chapterIdleDelayMs: 60,
      getExtractionProvider: () => ({ provider, model: 'mock-model' }),
    });

    try {
      // Flush immediately (simulates leaving chapter)
      await queue.flushChapterSummary(fixture.bookId, 1);
      const dbCheck = openBookDatabase(repo.bookFilePath(fixture.bookId));
      try {
        const ch1Sum = dbCheck
          .prepare(`SELECT summary FROM chapter_summaries WHERE chapter_id = ?`)
          .get(fixture.ch1Id) as { summary: string } | undefined;
        expect(ch1Sum?.summary).toContain('silver compass');
      } finally {
        dbCheck.close();
      }

      // Verify contextPack for Chapter 2 receives Chapter 1's end_state_json in story order without Ch 1 prose
      const db = openBookDatabase(repo.bookFilePath(fixture.bookId));
      try {
        const pack = buildExtractionContextPack(
          db,
          'sc-fixture-2',
          1,
          'Inside the northern crypt, Cassian confessed.'
        );
        expect(pack.previousChapterEndStates.length).toBeGreaterThan(0);
        expect(pack.promptText).toContain('PREVIOUS CHAPTERS END STATES (STORY ORDER)');
        expect(pack.promptText).toContain('Silver compass is hidden in desk');
        expect(pack.promptText).not.toContain('Cold rain rattled against the harbor glass');
        expect(pack.estimatedTokens).toBeLessThanOrEqual(2500);
      } finally {
        db.close();
      }

      // Test automatic idle timer firing after edits to Chapter 2
      queue.scheduleChapterSummary(fixture.bookId, fixture.ch2Id);
      await new Promise((r) => setTimeout(r, 180));

      const db2 = openBookDatabase(repo.bookFilePath(fixture.bookId));
      try {
        const ch2Sum = db2
          .prepare(`SELECT summary, end_state_json FROM chapter_summaries WHERE chapter_id = ?`)
          .get(fixture.ch2Id) as { summary: string; end_state_json: string } | undefined;
        expect(ch2Sum?.summary).toContain('Cassian confesses');
        expect(ch2Sum?.end_state_json).toContain('Cassian is the traitor');
      } finally {
        db2.close();
      }
    } finally {
      queue.dispose();
    }
  });

  it('embeds only new or modified paragraphs and skips unchanged ones', async () => {
    const fixture = seedFixtureManuscript(repo);
    const embeddedBatches: string[][] = [];
    const provider = makeMockHierarchicalProvider({
      onEmbedBatch: (texts) => embeddedBatches.push(texts),
    });

    const db = openBookDatabase(repo.bookFilePath(fixture.bookId));
    try {
      const run1 = await embedChangedParagraphs({
        db,
        provider,
        model: 'nomic-embed-text',
      });
      expect(run1.embeddedCount).toBe(3);
      expect(run1.skippedUnchangedCount).toBe(0);

      // Second run with no changes skips all 3
      const run2 = await embedChangedParagraphs({
        db,
        provider,
        model: 'nomic-embed-text',
      });
      expect(run2.embeddedCount).toBe(0);
      expect(run2.skippedUnchangedCount).toBe(3);

      // Modify 1 paragraph -> only that 1 paragraph is embedded
      const newText = 'Elena hid the brass astrolabe behind the bookshelf.';
      db.prepare(`UPDATE paragraphs SET text = ?, text_hash = ? WHERE id = ?`).run(
        newText,
        hashText(newText),
        fixture.p1Id
      );

      embeddedBatches.length = 0;
      const run3 = await embedChangedParagraphs({
        db,
        provider,
        model: 'nomic-embed-text',
      });
      expect(run3.embeddedCount).toBe(1);
      expect(run3.skippedUnchangedCount).toBe(2);
      expect(embeddedBatches[0]).toEqual([newText]);
    } finally {
      db.close();
    }
  });

  it('ranks hybrid retrieval accurately and strictly enforces maxChapter spoiler scoping', async () => {
    const fixture = seedFixtureManuscript(repo);
    const provider = makeMockHierarchicalProvider();

    const db = openBookDatabase(repo.bookFilePath(fixture.bookId));
    try {
      await embedChangedParagraphs({ db, provider, model: 'nomic-embed-text' });

      // Query Chapter 1 question -> ranks compass paragraph #1
      const compassRetrieval = await retrieveAskStoryContext({
        db,
        query: 'Where did Elena hide the silver compass?',
        scope: { maxChapter: 1 },
        embeddingsProvider: provider,
        embeddingsModel: 'nomic-embed-text',
      });
      expect(compassRetrieval.passages.length).toBeGreaterThan(0);
      expect(compassRetrieval.passages[0].paragraphId).toBe(fixture.p1Id);
      expect(
        compassRetrieval.passages.every((p) => p.chapterNumber <= 1)
      ).toBe(true);

      // Query Chapter 2 spoiler while maxChapter=1 -> Chapter 2 paragraph & fact must NOT appear
      const scopedOut = await retrieveAskStoryContext({
        db,
        query: 'Who is the traitor who stole the cipher?',
        scope: { maxChapter: 1 },
        embeddingsProvider: provider,
        embeddingsModel: 'nomic-embed-text',
      });
      expect(
        scopedOut.passages.some((p) => p.paragraphId === fixture.p3Id)
      ).toBe(false);
      expect(
        scopedOut.directFacts.some((f) => f.paragraphId === fixture.p3Id)
      ).toBe(false);

      // Query with maxChapter=2 -> finds and ranks Chapter 2 confession paragraph first
      const scopedIn = await retrieveAskStoryContext({
        db,
        query: 'Who is the traitor who stole the cipher?',
        scope: { maxChapter: 2 },
        embeddingsProvider: provider,
        embeddingsModel: 'nomic-embed-text',
      });
      expect(scopedIn.passages[0]?.paragraphId).toBe(fixture.p3Id);
    } finally {
      db.close();
    }
  });

  it('streams Ask-story tokens, validates cited paragraph IDs in SQLite, and drops ungrounded answers', async () => {
    const fixture = seedFixtureManuscript(repo);
    const db = openBookDatabase(repo.bookFilePath(fixture.bookId));
    try {
      const validProvider = makeMockHierarchicalProvider({
        chatResponder: () =>
          `Elena locked the silver compass in the oak desk drawer [pid:${fixture.p1Id}].`,
      });
      await embedChangedParagraphs({
        db,
        provider: validProvider,
        model: 'nomic-embed-text',
      });

      const tokens: string[] = [];
      const goodAnswer = await answerAskStory({
        db,
        query: 'Where is the silver compass?',
        scope: { maxChapter: 1 },
        chatProvider: validProvider,
        chatModel: 'mock-model',
        embeddingsProvider: validProvider,
        embeddingsModel: 'nomic-embed-text',
        onToken: (tok) => tokens.push(tok),
      });

      expect(tokens.join('')).toContain('silver compass');
      expect(goodAnswer.answer).toContain('oak desk drawer');
      expect(goodAnswer.answer).not.toContain('[pid:');
      expect(goodAnswer.citations).toHaveLength(1);
      expect(goodAnswer.citations[0].paragraphIndex).toBe(1);
      expect(goodAnswer.citations[0].chapterNumber).toBe(1);

      // Hallucinated or out-of-scope citation IDs must be rejected -> fallback NO_MANUSCRIPT_ANSWER
      const hallucinatingProvider = makeMockHierarchicalProvider({
        chatResponder: () =>
          `Cassian stole the cipher [pid:${fixture.p3Id}] [pid:nonexistent-pid].`,
      });

      const rejected = await answerAskStory({
        db,
        query: 'Who stole the cipher?',
        scope: { maxChapter: 1 },
        chatProvider: hallucinatingProvider,
        chatModel: 'mock-model',
      });

      expect(rejected.answer).toBe(NO_MANUSCRIPT_ANSWER);
      expect(rejected.citations).toEqual([]);
    } finally {
      db.close();
    }
  });
});
