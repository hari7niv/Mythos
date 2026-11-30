import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SqliteBookRepository,
  confirmSuggestedEntityInDb,
  getSuggestedEntitiesFromDb,
  ignoreSuggestedEntityInDb,
  mergeSuggestedEntityInDb,
  openBookDatabase,
} from '../../db';
import type { LLMProvider } from '../../providers/types';
import { JobQueue } from '../../queue/jobQueue';
import { buildExtractionContextPack } from '../contextPack';
import {
  extractAndPersistParagraph,
  type ExtractionOutput,
} from '../extractParagraph';

function makeMockExtractionProvider(
  responder: (promptText: string) => ExtractionOutput
): LLMProvider {
  return {
    id: 'mock-ext',
    name: 'Mock Extraction',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    listModels: async () => [{ id: 'mock-model', name: 'mock-model' }],
    generateJSON: async (schema, messages) => {
      const userPrompt = messages.map((m) => m.content).join('\n');
      const raw = responder(userPrompt);
      const parsed = schema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
    chat: async () => '',
    embed: async () => [],
    health: async () => ({
      ok: true,
      latencyMs: 1,
      checkedAt: new Date().toISOString(),
    }),
  };
}

describe('Extraction Pipeline, Grounding, Entity Resolution & Re-analysis', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;
  let bookId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-extract-test-'));
    repo = new SqliteBookRepository(tmpDir);
    repo.listBooks();
    bookId = 'book-glass-meridian';
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('builds a bounded (<2,500 token) context pack with metadata, previous 3 paragraphs, aliases, facts, and summary', () => {
    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const ch1Row = db
        .prepare('SELECT chapter_id FROM scenes WHERE id = ?')
        .get('scene-1') as { chapter_id: string };
      db.prepare(
        `INSERT INTO chapter_summaries (chapter_id, summary, end_state_json, updated_at)
         VALUES (?, 'Elena inspected the observatory prism at dawn.', '{}', ?)`
      ).run(ch1Row.chapter_id, new Date().toISOString());

      const pack = buildExtractionContextPack(
        db,
        'scene-1',
        4,
        'Marcus set the silver key beside her inkwell.'
      );

      expect(pack.estimatedTokens).toBeLessThanOrEqual(2500);
      expect(pack.sceneMeta.povName).toBe('Elena Vance');
      expect(pack.previousParagraphs.length).toBe(3);
      expect(pack.chapterSummary).toContain('observatory prism');
      expect(pack.entityRoster.some((e) => e.aliases.includes('Elena'))).toBe(
        true
      );
      expect(pack.knownFactsSnapshot.length).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('rejects ungrounded facts/relationships and logs dropped count while persisting grounded ones', async () => {
    const logs: string[] = [];
    const queue = new JobQueue({ repo });

    const paragraphText =
      'Captain Lyra was tall and scarred, standing beside Elena at the harbor wall.';
    queue.syncParagraphs({
      bookId,
      sceneId: 'scene-1',
      paragraphs: [{ pid: 'p_ground_1', idx: 5, text: paragraphText }],
    });
    await queue.waitUntilIdle(bookId);

    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const pRow = db
        .prepare('SELECT text_hash FROM paragraphs WHERE id = ?')
        .get('p_ground_1') as { text_hash: string };

      const provider = makeMockExtractionProvider(() => ({
        entities_mentioned: [
          {
            surface: 'Captain Lyra',
            resolved_entity_id: null,
            category: 'character',
          },
          {
            surface: 'Elena',
            resolved_entity_id: 'elena',
            category: 'character',
          },
        ],
        facts: [
          {
            entity: 'Captain Lyra',
            attribute: 'Build',
            value: 'Tall and scarred',
            scope: 'permanent',
            certainty: 'stated',
            claimed_by: null,
            evidence: 'tall   and   scarred', // Valid after whitespace normalization
          },
          {
            entity: 'Captain Lyra',
            attribute: 'Weapon',
            value: 'Golden sword',
            scope: 'current',
            certainty: 'stated',
            claimed_by: null,
            evidence: 'carried a golden sword', // Ungrounded hallucination -> MUST drop
          },
        ],
        events: [
          {
            title: 'Harbor Watch',
            summary: 'Lyra and Elena stood at the harbor wall.',
            participants: ['Captain Lyra', 'Elena'],
            location: null,
          },
        ],
        relationships: [
          {
            a: 'Captain Lyra',
            b: 'Elena',
            type: 'Allies',
            directed: false,
            evidence: 'standing beside Elena', // Grounded
          },
          {
            a: 'Captain Lyra',
            b: 'Marcus',
            type: 'Rivals',
            directed: true,
            evidence: 'sworn enemies since winter', // Ungrounded -> MUST drop
          },
        ],
        state_changes: [],
      }));

      const res = await extractAndPersistParagraph({
        db,
        provider,
        sceneId: 'scene-1',
        paragraphId: 'p_ground_1',
        paragraphIdx: 5,
        textHash: pRow.text_hash,
        logger: (m) => logs.push(m),
      });

      expect(res.extracted).toBe(true);
      expect(res.droppedUngroundedCount).toBe(2);
      expect(res.factsWritten).toBe(1);
      expect(res.relationshipsWritten).toBe(1);
      expect(res.suggestedCreated).toBe(1);
      expect(logs[0]).toContain('Dropped 2 ungrounded');

      // Suggested entity created cleanly
      const suggested = getSuggestedEntitiesFromDb(db);
      expect(suggested.some((s) => s.name === 'Captain Lyra')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('resolves aliases and fuzzy matches, and supports Confirm / Merge into / Ignore on suggested entities', async () => {
    const queue = new JobQueue({ repo });
    queue.syncParagraphs({
      bookId,
      sceneId: 'scene-1',
      paragraphs: [
        {
          pid: 'p_alias_1',
          idx: 5,
          text: 'Ellena handed a brass key to Quartermaster Renn.',
        },
      ],
    });
    await queue.waitUntilIdle(bookId);

    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const pRow = db
        .prepare('SELECT text_hash FROM paragraphs WHERE id = ?')
        .get('p_alias_1') as { text_hash: string };

      const provider = makeMockExtractionProvider(() => ({
        entities_mentioned: [
          { surface: 'Ellena', resolved_entity_id: null, category: 'character' },
          {
            surface: 'Quartermaster Renn',
            resolved_entity_id: null,
            category: 'character',
          },
        ],
        facts: [
          {
            entity: 'Ellena', // Fuzzy matches Elena Vance
            attribute: 'Item',
            value: 'Brass key',
            scope: 'current',
            certainty: 'stated',
            claimed_by: null,
            evidence: 'handed a brass key',
          },
          {
            entity: 'Quartermaster Renn', // Unknown -> creates suggested entity
            attribute: 'Rank',
            value: 'Quartermaster',
            scope: 'permanent',
            certainty: 'stated',
            claimed_by: null,
            evidence: 'Quartermaster Renn',
          },
        ],
        events: [],
        relationships: [],
        state_changes: [],
      }));

      await extractAndPersistParagraph({
        db,
        provider,
        sceneId: 'scene-1',
        paragraphId: 'p_alias_1',
        paragraphIdx: 5,
        textHash: pRow.text_hash,
      });

      const elenaFacts = db
        .prepare("SELECT value FROM facts WHERE entity_id = 'elena' AND paragraph_id = 'p_alias_1'")
        .all() as Array<{ value: string }>;
      expect(elenaFacts.map((f) => f.value)).toContain('Brass key');

      const suggested = getSuggestedEntitiesFromDb(db);
      expect(suggested).toHaveLength(1);
      expect(suggested[0].name).toBe('Quartermaster Renn');

      // Merge Quartermaster Renn into Marcus Thorne -> moves fact and adds alias
      const afterMerge = mergeSuggestedEntityInDb(db, suggested[0].id, 'marcus');
      expect(afterMerge).toHaveLength(0);

      const marcusAliases = db
        .prepare("SELECT alias FROM aliases WHERE entity_id = 'marcus'")
        .all() as Array<{ alias: string }>;
      expect(marcusAliases.map((a) => a.alias)).toContain('Quartermaster Renn');

      const marcusFacts = db
        .prepare("SELECT attribute, value FROM facts WHERE entity_id = 'marcus' AND paragraph_id = 'p_alias_1'")
        .all() as Array<{ attribute: string; value: string }>;
      expect(marcusFacts).toEqual([{ attribute: 'Rank', value: 'Quartermaster' }]);

      // Also verify confirm & ignore paths
      db.prepare(
        `INSERT INTO entities (id, name, category, status) VALUES ('sug_confirm', 'Herald', 'character', 'suggested')`
      ).run();
      db.prepare(
        `INSERT INTO entities (id, name, category, status) VALUES ('sug_ignore', 'NoiseWord', 'character', 'suggested')`
      ).run();

      confirmSuggestedEntityInDb(db, 'sug_confirm');
      ignoreSuggestedEntityInDb(db, 'sug_ignore');
      expect(getSuggestedEntitiesFromDb(db)).toHaveLength(0);
      expect(
        (db.prepare("SELECT status FROM entities WHERE id = 'sug_confirm'").get() as any)
          .status
      ).toBe('confirmed');
      expect(
        (db.prepare("SELECT status FROM entities WHERE id = 'sug_ignore'").get() as any)
          .status
      ).toBe('ignored');
    } finally {
      db.close();
    }
  });

  it('replaces previous derived rows on re-analysis and preserves dialogue claims vs narrator facts', async () => {
    let pass = 1;
    const queue = new JobQueue({
      repo,
      getExtractionProvider: () => ({
        model: 'mock-model',
        provider: makeMockExtractionProvider(() => {
          if (pass === 1) {
            return {
              entities_mentioned: [],
              facts: [
                {
                  entity: 'Elena',
                  attribute: 'Coat',
                  value: 'Red wool',
                  scope: 'current',
                  certainty: 'stated',
                  claimed_by: null,
                  evidence: 'wore a red wool coat',
                },
              ],
              events: [
                {
                  title: 'Old Event',
                  summary: 'Old summary',
                  participants: ['Elena'],
                  location: null,
                },
              ],
              relationships: [],
              state_changes: [],
            };
          }
          return {
            entities_mentioned: [],
            facts: [
              {
                entity: 'Elena',
                attribute: 'Coat',
                value: 'Dark wool',
                scope: 'current',
                certainty: 'stated',
                claimed_by: null,
                evidence: 'coat was dark wool',
              },
              {
                entity: 'Elena',
                attribute: 'Hair',
                value: 'Silver',
                scope: 'permanent',
                certainty: 'claim',
                claimed_by: 'Marcus',
                evidence: 'her hair was silver',
              },
            ],
            events: [
              {
                title: 'Updated Event',
                summary: 'Updated summary',
                participants: ['Elena', 'Marcus'],
                location: null,
              },
            ],
            relationships: [],
            state_changes: [],
          };
        }),
      }),
    });

    queue.syncParagraphs({
      bookId,
      sceneId: 'scene-1',
      paragraphs: [
        { pid: 'p_reanalyze', idx: 5, text: 'Elena wore a red wool coat.' },
      ],
    });
    await queue.waitUntilIdle(bookId);

    // Edit paragraph and re-run extraction (pass 2)
    pass = 2;
    queue.syncParagraphs({
      bookId,
      sceneId: 'scene-1',
      paragraphs: [
        {
          pid: 'p_reanalyze',
          idx: 5,
          text: 'Elena’s coat was dark wool, though Marcus swore her hair was silver.',
        },
      ],
    });
    await queue.waitUntilIdle(bookId);

    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const facts = db
        .prepare(
          'SELECT attribute, value, certainty, claimed_by FROM facts WHERE paragraph_id = ? ORDER BY attribute ASC'
        )
        .all('p_reanalyze') as Array<{
        attribute: string;
        value: string;
        certainty: string;
        claimed_by: string | null;
      }>;

      // Old "Red wool" fact was deleted; only the 2 new facts exist
      expect(facts).toEqual([
        {
          attribute: 'Coat',
          value: 'Dark wool',
          certainty: 'stated',
          claimed_by: null,
        },
        {
          attribute: 'Hair',
          value: 'Silver',
          certainty: 'claim',
          claimed_by: 'marcus',
        },
      ]);

      const events = db
        .prepare('SELECT title FROM events WHERE paragraph_id = ?')
        .all('p_reanalyze') as Array<{ title: string }>;
      expect(events).toEqual([{ title: 'Updated Event' }]);
    } finally {
      db.close();
    }
  });
});
