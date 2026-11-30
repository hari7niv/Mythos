import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SceneTimeSuggestion } from '../../../../src/types/studio';
import { classifySceneTime } from '../../pipeline/classifySceneTime';
import type { LLMProvider } from '../../providers/types';
import { JobQueue } from '../../queue/jobQueue';
import { SqliteBookRepository, openBookDatabase } from '../index';

function makeMockProvider(response: unknown): LLMProvider {
  return {
    id: 'mock',
    name: 'Mock',
    type: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    listModels: async () => [],
    generateJSON: async (schema) => {
      const parsed = schema.safeParse(response);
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

describe('Story Time, Scene Time Modes, Renormalization & Suggestion Chip Flow', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;
  let bookId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-storytime-test-'));
    repo = new SqliteBookRepository(tmpDir);
    repo.listBooks(); // Imports sample book: book-glass-meridian
    bookId = 'book-glass-meridian';
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('uses default chapter*1000 + sequenceIndex story_time and places scenes before/after/between + updates getStateAt', () => {
    const initialOrder = repo.getStoryTimeOrder(bookId);
    const sc1 = initialOrder.find((s) => s.sceneId === 'scene-1')!;
    const sc4 = initialOrder.find((s) => s.sceneId === 'scene-4')!;
    const sc12 = initialOrder.find((s) => s.sceneId === 'scene-12')!;

    expect(sc1.storyTime).toBe(1 * 1000 + sc1.sequenceIndex);
    expect(sc12.storyTime).toBe(12 * 1000 + sc12.sequenceIndex);

    // Place scene-12 as a flashback before scene-4 (between scene-2 and scene-4)
    const afterPlace = repo.placeScene(bookId, 'scene-12', 'flashback', {
      before: 'scene-4',
    });
    const idx12 = afterPlace.findIndex((s) => s.sceneId === 'scene-12');
    const idx4 = afterPlace.findIndex((s) => s.sceneId === 'scene-4');
    const idx2 = afterPlace.findIndex((s) => s.sceneId === 'scene-2');

    expect(idx12).toBeGreaterThan(idx2);
    expect(idx12).toBeLessThan(idx4);
    expect(afterPlace[idx12].timeMode).toBe('flashback');

    // Verify facts linked to scene-12 updated their story_time and getStateAt respects story_time
    const stateBeforeScene12 = repo.getStateAt(
      bookId,
      'elena',
      afterPlace[idx2].storyTime
    );
    expect(stateBeforeScene12.attributes['Eye Color']?.value).toBe('Blue');

    const stateAtScene12 = repo.getStateAt(
      bookId,
      'elena',
      afterPlace[idx12].storyTime
    );
    expect(stateAtScene12.attributes['Eye Color']?.value).toBe('Red');

    // Place between two explicit scenes
    const betweenOrder = repo.placeScene(bookId, 'scene-14', 'flashforward', {
      between: ['scene-1', 'scene-4'],
    });
    const idx14 = betweenOrder.findIndex((s) => s.sceneId === 'scene-14');
    expect(betweenOrder[idx14].timeMode).toBe('flashforward');
    expect(betweenOrder[idx14].storyTime).toBeGreaterThan(sc1.storyTime);
    expect(betweenOrder[idx14].storyTime).toBeLessThan(sc4.storyTime);

    // Reset back to "Now" (present) restores chapter*1000 + sequenceIndex
    const resetOrder = repo.placeScene(bookId, 'scene-12', 'present');
    const sc12Reset = resetOrder.find((s) => s.sceneId === 'scene-12')!;
    expect(sc12Reset.timeMode).toBe('present');
    expect(sc12Reset.storyTime).toBe(12 * 1000 + sc12Reset.sequenceIndex);
  });

  it('renormalizes story_time when midpoint gaps become smaller than 1e-4', () => {
    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      // Compress scene-1 and scene-2 to an ultra-tiny gap (< 1e-4)
      db.prepare('UPDATE scenes SET story_time = 1000 WHERE id = ?').run('scene-1');
      db.prepare('UPDATE scenes SET story_time = 1000.00001 WHERE id = ?').run('scene-2');
    } finally {
      db.close();
    }

    const ordered = repo.placeScene(bookId, 'scene-9', 'flashback', {
      between: ['scene-1', 'scene-2'],
    });

    const s1 = ordered.find((s) => s.sceneId === 'scene-1')!;
    const s9 = ordered.find((s) => s.sceneId === 'scene-9')!;
    const s2 = ordered.find((s) => s.sceneId === 'scene-2')!;

    expect(s1.storyTime).toBeLessThan(s9.storyTime);
    expect(s9.storyTime).toBeLessThan(s2.storyTime);
    // After renormalization, neighbor gap should be generous (~1000)
    expect(s2.storyTime - s1.storyTime).toBeGreaterThan(100);
  });

  it('classify_scene_time verifies evidence substring, rejects <0.8 confidence, and emits chip suggestion without auto-applying', async () => {
    const paragraphText =
      'Seven winters ago, Elena stood on the frozen dock watching the belltower burn.';

    // 1. Hallucinated evidence not in paragraph -> discarded
    const hallucinated = await classifySceneTime({
      provider: makeMockProvider({
        mode: 'flashback',
        confidence: 0.95,
        evidence: 'Ten years earlier in Paris',
        relative_hint: 'before Ch. 1',
      }),
      bookId,
      sceneId: 'scene-12',
      paragraphText,
    });
    expect(hallucinated).toBeNull();

    // 2. Low confidence (< 0.8) -> never auto-applies or suggests
    const lowConfidence = await classifySceneTime({
      provider: makeMockProvider({
        mode: 'flashback',
        confidence: 0.65,
        evidence: 'Seven winters ago',
        relative_hint: 'before Ch. 1',
      }),
      bookId,
      sceneId: 'scene-12',
      paragraphText,
    });
    expect(lowConfidence).toBeNull();

    // 3. End-to-end JobQueue suggestion chip flow (>= 0.8 confidence, valid substring)
    const suggestions: SceneTimeSuggestion[] = [];
    const queue = new JobQueue({
      repo,
      onSceneTimeSuggestion: (s) => suggestions.push(s),
      getExtractionProvider: () => ({
        model: 'mock-model',
        provider: makeMockProvider({
          mode: 'flashback',
          confidence: 0.91,
          evidence: 'Seven winters ago',
          relative_hint: 'before Chapter 1',
        }),
      }),
    });

    queue.syncParagraphs({
      bookId,
      sceneId: 'scene-12',
      activePid: 'p_flash_1',
      paragraphs: [{ pid: 'p_flash_1', idx: 1, text: paragraphText }],
    });

    await queue.waitUntilIdle(bookId);

    // Chip suggestion was emitted
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].mode).toBe('flashback');
    expect(suggestions[0].evidence).toBe('Seven winters ago');

    // Scene time_mode MUST NOT have been auto-applied
    const orderBeforeAccept = repo.getStoryTimeOrder(bookId);
    expect(
      orderBeforeAccept.find((s) => s.sceneId === 'scene-12')?.timeMode
    ).toBe('present');

    // Author accepts suggestion -> places scene before scene-1 (between prologue and scene-1)
    const orderAfterAccept = repo.placeScene(bookId, 'scene-12', 'flashback', {
      before: 'scene-1',
    });
    const idxPrologue = orderAfterAccept.findIndex((s) => s.sceneId === 'scene-prologue');
    const idx12 = orderAfterAccept.findIndex((s) => s.sceneId === 'scene-12');
    const idx1 = orderAfterAccept.findIndex((s) => s.sceneId === 'scene-1');
    expect(idx12).toBeGreaterThan(idxPrologue);
    expect(idx12).toBeLessThan(idx1);
    expect(orderAfterAccept[idx12].timeMode).toBe('flashback');
  });
});
