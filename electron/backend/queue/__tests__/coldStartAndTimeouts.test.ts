import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SqliteBookRepository, openBookDatabase } from '../../db';
import {
  ExtractionWarmupManager,
  ModelsConfigStore,
  OllamaProvider,
  OpenAICompatibleProvider,
  classifySpeedVerdict,
  computeAdaptiveTimeoutMs,
  isLikelyThinkingModelName,
  runSampleExtractionTest,
} from '../../providers';
import type { LLMProvider } from '../../providers/types';
import { JobQueue } from '../jobQueue';

function startFakeServer(
  handler: (
    req: http.IncomingMessage,
    body: string,
    res: http.ServerResponse
  ) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        handler(req, Buffer.concat(chunks).toString('utf-8'), res);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

describe('Cold-start warm-up, adaptive timeouts, queue retries, and Activity metadata', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('survives a 90s cold-start warm-up delay then switches to fast adaptive timeouts', async () => {
    vi.useFakeTimers();

    const warmupEvents: string[] = [];
    const seenTimeouts: number[] = [];
    let callCount = 0;

    const coldStartProvider: LLMProvider = {
      id: 'cold-ol',
      name: 'Cold Ollama',
      type: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      listModels: async () => [{ id: 'llama3.1:8b', name: 'llama3.1:8b', type: 'llm' }],
      warmupModel: async (_model, opts) => {
        seenTimeouts.push(opts?.timeoutMs ?? 0);
        // Simulate 90s cold start load cleanly inside 180s default cold-start timeout
        await new Promise((resolve) => setTimeout(resolve, 90_000));
        return { ok: true, latencyMs: 90_000, tokensPerSec: 25 };
      },
      generateJSON: async (schema, _msgs, opts) => {
        callCount += 1;
        seenTimeouts.push(opts?.timeoutMs ?? 0);
        await new Promise((resolve) => setTimeout(resolve, 120));
        return schema.parse({
          entities_mentioned: [],
          facts: [],
          events: [],
          relationships: [],
          state_changes: [],
        });
      },
      chat: async () => 'OK',
      embed: async () => [],
      health: async () => ({
        ok: true,
        latencyMs: 5,
        checkedAt: new Date().toISOString(),
      }),
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-coldstart-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const repo = new SqliteBookRepository(tmpDir);
    const book = repo.createBook({ title: 'Cold Start Test', author: 'Tester' });
    const sceneId = Object.keys(book.scenes)[0];

    const warmupManager = new ExtractionWarmupManager({
      onStatusChanged: (st) => warmupEvents.push(`${st.status}:${st.message}`),
    });

    const queue = new JobQueue({
      repo,
      warmupManager,
      retryBackoffBaseMs: 10,
      getExtractionProvider: () => ({
        provider: coldStartProvider,
        model: 'llama3.1:8b',
        roleConfig: {
          providerId: 'cold-ol',
          model: 'llama3.1:8b',
          contextLength: 8192,
          maxOutputTokens: 800,
        },
      }),
    });
    cleanups.push(() => queue.dispose());

    queue.syncParagraphs({
      bookId: book.id,
      sceneId,
      paragraphs: [
        { pid: 'p_cold_1', idx: 1, text: 'Clara walked through the misty harbor at dawn.' },
      ],
    });

    // Advance 90s for cold-start warm-up + processing
    await vi.advanceTimersByTimeAsync(90_500);
    await queue.waitUntilIdle(book.id);

    expect(warmupEvents).toContain('loading:Loading model...');
    expect(warmupEvents.some((e) => e.startsWith('ready:'))).toBe(true);
    // Warm-up received the generous 180s cold-start timeout (> 90s)
    expect(seenTimeouts[0]).toBe(180_000);
    // Subsequent adaptive timeout reflects ~25 tok/s -> clamped between [15s floor, 180s ceiling]
    expect(seenTimeouts[1]).toBeGreaterThanOrEqual(15_000);
    expect(seenTimeouts[1]).toBeLessThan(180_000);
    // Extraction + opening-scene classifySceneTime run once warm-up finishes
    expect(callCount).toBe(2);

    const db = openBookDatabase(repo.bookFilePath(book.id));
    try {
      const row = db
        .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
        .get('p_cold_1') as { analyzed_hash: string | null; status: string };
      expect(row.analyzed_hash).toBeTruthy();
      expect(row.status).toBe('analyzed');
    } finally {
      db.close();
    }
  });

  it('checks LM Studio /api/v0/models loaded state, blocks until loaded or bypassed, and handles mid-stream stalls', async () => {
    let lmLoaded = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const srv = await startFakeServer((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'local-gemma' }] }));
        return;
      }
      if (req.url === '/api/v0/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'local-gemma',
                type: 'llm',
                state: lmLoaded ? 'loaded' : 'not-loaded',
                max_context_length: 16384,
                loaded_context_length: 8192,
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/v1/chat/completions') {
        if (lmLoaded) {
          // Stall mid-stream on SSE chat
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"Part 1 "}}]}\n\n');
          timers.push(
            setTimeout(() => {
              if (!res.writableEnded) res.end();
            }, 2000)
          );
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model is not loaded' } }));
        return;
      }
      res.writeHead(404).end();
    });
    cleanups.push(async () => {
      timers.forEach(clearTimeout);
      await srv.close();
    });

    const provider = new OpenAICompatibleProvider({
      id: 'lm-test',
      name: 'LM Studio',
      baseUrl: `${srv.url}/v1`,
      localOnly: true,
    });

    const warmup = new ExtractionWarmupManager();
    const notLoadedStatus = await warmup.ensureWarm({
      provider,
      model: 'local-gemma',
    });
    expect(notLoadedStatus.status).toBe('not-loaded');
    expect(notLoadedStatus.message).toBe('Model not loaded - load it in LM Studio');
    expect(warmup.isGateOpen('lm-test', 'local-gemma')).toBe(false);

    // User clicks "Continue anyway"
    const bypassed = warmup.bypass('lm-test', 'local-gemma');
    expect(bypassed.status).toBe('bypassed');
    expect(warmup.isGateOpen('lm-test', 'local-gemma')).toBe(true);

    // Mid-stream stall with 100ms idle timeout rejects cleanly even after chunk 1 arrived
    lmLoaded = true;
    const tokens: string[] = [];
    await expect(
      provider.chat(
        [{ role: 'user', content: 'Stream test' }],
        { model: 'local-gemma', timeoutMs: 100 },
        (t) => tokens.push(t)
      )
    ).rejects.toMatchObject({ kind: 'timeout' });
    expect(tokens).toEqual(['Part 1 ']);
  });

  it('detects reasoning models/output, handles reasoning text before JSON, and preserves valid JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-think-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const store = new ModelsConfigStore(tmpDir);

    const srv = await startFakeServer((req, body, res) => {
      if (req.url === '/api/chat') {
        const parsed = JSON.parse(body);
        if (parsed.think === false) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unknown option "think"' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message: {
              reasoning: 'Thinking step {invalid: [',
              content:
                '<think>Consider entities {not json}</think>\n{"entity":"Rowan","value":"blue"}',
            },
            eval_count: 30,
            eval_duration: 1_500_000_000, // 20 tok/s
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    cleanups.push(srv.close);

    let recordedTokPerSec = 0;
    const ollama = new OllamaProvider({
      id: 'ol-think',
      name: 'Ollama Think',
      baseUrl: srv.url,
      localOnly: true,
      onReasoningDetected: (pid, model) => store.recordReasoningDetected(pid, model),
      onTokensPerSec: (_pid, _model, tps) => {
        recordedTokPerSec = tps;
      },
    });

    const parsed = await ollama.generateJSON(
      z.object({ entity: z.string(), value: z.string() }),
      [{ role: 'user', content: 'Extract eye color' }],
      { model: 'qwen3:8b', keepAlive: '45m' }
    );

    expect(parsed).toEqual({ entity: 'Rowan', value: 'blue' });
    expect(recordedTokPerSec).toBe(20);
    expect(isLikelyThinkingModelName('qwen3:8b')).toBe(true);
    expect(isLikelyThinkingModelName('deepseek-r1:7b')).toBe(true);
    expect(store.readConfig().reasoningWarnings?.['ol-think::qwen3:8b']).toBe(true);
  });

  it('retries timeouts up to 3x with backoff + smaller context, pauses after 3 consecutive timeouts, and never marks analyzed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-retry-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const repo = new SqliteBookRepository(tmpDir);
    const book = repo.createBook({ title: 'Timeout Book', author: 'Author' });
    const sceneId = Object.keys(book.scenes)[0];

    const observedCtxLengths: number[] = [];
    let shouldTimeout = true;

    const timeoutProvider: LLMProvider = {
      id: 'slow-prov',
      name: 'Slow Mock',
      type: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      listModels: async () => [{ id: 'slow-8b', name: 'slow-8b', type: 'llm' }],
      warmupModel: async () => ({ ok: true, latencyMs: 10, tokensPerSec: 5 }),
      generateJSON: async (schema, _msgs, opts) => {
        observedCtxLengths.push(opts?.contextLength ?? 0);
        if (shouldTimeout) {
          throw new DOMException('Request timed out after 15000ms of inactivity', 'TimeoutError');
        }
        return schema.parse({
          entities_mentioned: [],
          facts: [],
          events: [],
          relationships: [],
          state_changes: [],
        });
      },
      chat: async () => 'OK',
      embed: async () => [],
      health: async () => ({
        ok: true,
        latencyMs: 5,
        checkedAt: new Date().toISOString(),
      }),
    };

    const queue = new JobQueue({
      repo,
      retryBackoffBaseMs: 15,
      getExtractionProvider: () => ({
        provider: timeoutProvider,
        model: 'slow-8b',
        roleConfig: {
          providerId: 'slow-prov',
          model: 'slow-8b',
          contextLength: 8000,
          maxOutputTokens: 800,
        },
      }),
    });
    cleanups.push(() => queue.dispose());

    queue.syncParagraphs({
      bookId: book.id,
      sceneId,
      paragraphs: [
        {
          pid: 'p_t1',
          idx: 1,
          text: 'One two three four five six seven eight nine words.',
        },
      ],
    });
    await queue.waitUntilIdle(book.id);

    // 3 consecutive timeouts on the 3 retry attempts pause the queue with 'too-slow'
    const pausedSnap = queue.getStatusSnapshot(book.id);
    expect(pausedSnap.pausedReason).toBe('too-slow');
    expect(pausedSnap.pausedMessage).toBe('The model is too slow or not responding');
    expect(pausedSnap.consecutiveTimeouts).toBe(3);
    // Paragraph must still be pending (attempts=3, NOT failed and NOT analyzed)
    expect(pausedSnap.pendingCount).toBe(1);
    expect(pausedSnap.failedCount).toBe(0);
    expect(pausedSnap.jobs[0].chapterNumber).toBe(1);
    expect(pausedSnap.jobs[0].textPreview).toBe('One two three four five six…');
    expect(pausedSnap.jobs[0].errorReason).toBe('Timed out');

    // Context length progressively shrank on retries: 8000 -> 4800 -> 2800
    expect(observedCtxLengths).toEqual([8000, 4800, 2800]);

    // DB check: NEVER marked analyzed when model never responded
    const db1 = openBookDatabase(repo.bookFilePath(book.id));
    try {
      const pRow = db1
        .prepare('SELECT analyzed_hash, status FROM paragraphs WHERE id = ?')
        .get('p_t1') as { analyzed_hash: string | null; status: string };
      expect(pRow.analyzed_hash).toBeNull();
      expect(pRow.status).toBe('pending');
    } finally {
      db1.close();
    }

    // Resume once model responds -> 4th attempt uses smaller context (1600) and succeeds
    shouldTimeout = false;
    queue.resumeQueue(book.id);
    await queue.waitUntilIdle(book.id);

    expect(observedCtxLengths[3]).toBe(1600);
    const doneSnap = queue.getStatusSnapshot(book.id);
    expect(doneSnap.pausedReason).toBeNull();
    expect(doneSnap.pendingCount).toBe(0);
    expect(doneSnap.completedCount).toBe(1);

    // Verify Clear completed works cleanly
    const cleared = queue.clearCompleted(book.id);
    expect(cleared.jobs).toHaveLength(0);
  });

  it('computes adaptive timeout formula, speed verdicts, and switches slow test extraction to chapter-save verdict', async () => {
    expect(
      computeAdaptiveTimeoutMs({
        isColdStart: true,
        coldStartTimeoutMs: 180_000,
      })
    ).toBe(180_000);

    // 10 tok/s, 800 output + 800 prompt -> ~80s + 20s = 100s * 3 -> clamped to 180_000ms
    expect(
      computeAdaptiveTimeoutMs({
        isColdStart: false,
        measuredTokensPerSec: 10,
        estimatedPromptTokens: 800,
        estimatedOutputTokens: 800,
        minTimeoutMs: 15_000,
        maxTimeoutMs: 180_000,
      })
    ).toBe(180_000);

    // Fast 100 tok/s -> expected ~8s * 3 = ~24s -> within [15s, 180s]
    const fastAdaptive = computeAdaptiveTimeoutMs({
      isColdStart: false,
      measuredTokensPerSec: 100,
      estimatedPromptTokens: 500,
      estimatedOutputTokens: 800,
      minTimeoutMs: 15_000,
      maxTimeoutMs: 180_000,
    });
    expect(fastAdaptive).toBeGreaterThanOrEqual(15_000);
    expect(fastAdaptive).toBeLessThanOrEqual(40_000);

    expect(classifySpeedVerdict({ tokensPerSec: 22, latencyMs: 3000 })).toEqual({
      verdict: 'fast',
      label: 'Fast enough for live analysis',
      recommendedMode: 'live',
    });
    expect(classifySpeedVerdict({ tokensPerSec: 6, latencyMs: 15000 })).toEqual({
      verdict: 'background',
      label: 'Works, but use background mode',
      recommendedMode: 'live',
    });
    expect(classifySpeedVerdict({ tokensPerSec: 1.5, latencyMs: 35000 })).toEqual({
      verdict: 'too-slow',
      label: 'Too slow - try a smaller model',
      recommendedMode: 'on-chapter-save',
    });

    // Run runSampleExtractionTest with slow mock provider -> returns speedVerdict
    const slowSampleProvider: LLMProvider = {
      id: 'slow-sample',
      name: 'Slow',
      type: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:1234/v1',
      listModels: async () => [],
      generateJSON: async (schema) => {
        await new Promise((r) => setTimeout(r, 60));
        return schema.parse({
          entities_mentioned: [],
          facts: [],
          events: [],
          relationships: [],
          state_changes: [],
        });
      },
      chat: async () => '',
      embed: async () => [],
      health: async () => ({
        ok: true,
        latencyMs: 1,
        checkedAt: new Date().toISOString(),
      }),
    };
    const res = await runSampleExtractionTest({
      provider: slowSampleProvider,
      model: 'deepseek-r1-7b',
    });
    expect(res.ok).toBe(true);
    expect(res.isReasoningModel).toBe(true);
    expect(res.reasoningWarning).toBe(
      'This looks like a reasoning model; it will be slow for extraction'
    );
    expect(res.speedMessage).toBeTruthy();
  });
});
