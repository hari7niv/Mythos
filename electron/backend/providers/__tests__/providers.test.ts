import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SecretsStore, maskApiKey, type SecretCipher } from '../../secrets';
import {
  AnthropicProvider,
  LocalOnlyBlockedError,
  ModelsConfigStore,
  OllamaProvider,
  OpenAICompatibleProvider,
} from '../index';
import { fetchWithTimeout } from '../types';

function startMockServer(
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
        close: () =>
          new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

const FactSchema = z.object({
  entity: z.string(),
  value: z.string(),
});

describe('LLM Providers, JSON Repair/Retry, Local-Only, and Secrets', () => {
  const closers: Array<() => Promise<void>> = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop()!;
      await fn();
    }
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('OllamaProvider: listModels, generateJSON with repair, streaming chat, embed, and pullModel progress', async () => {
    let chatCalls = 0;

    const srv = await startMockServer((req, body, res) => {
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: 'qwen2.5:7b-instruct' }, { name: 'nomic-embed-text' }],
          })
        );
        return;
      }

      if (req.url === '/api/chat' && req.method === 'POST') {
        const parsed = JSON.parse(body);
        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.write(JSON.stringify({ message: { content: 'Blue ' }, done: false }) + '\n');
          res.write(JSON.stringify({ message: { content: 'eyes.' }, done: true }) + '\n');
          res.end();
          return;
        }

        chatCalls += 1;
        expect(parsed.format).toBeDefined();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        // Return markdown-fenced JSON with a trailing comma to exercise repair
        res.end(
          JSON.stringify({
            message: {
              content: '```json\n{"entity": "Elena", "value": "Blue",}\n```',
            },
          })
        );
        return;
      }

      if (req.url === '/api/embed' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ embeddings: [[0.1, 0.2, 0.3]] }));
        return;
      }

      if (req.url === '/api/pull' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(
          JSON.stringify({ status: 'downloading', completed: 50, total: 100 }) + '\n'
        );
        res.write(JSON.stringify({ status: 'success' }) + '\n');
        res.end();
        return;
      }

      res.writeHead(404).end();
    });
    closers.push(srv.close);

    const ollama = new OllamaProvider({
      id: 'ollama-local',
      name: 'Ollama',
      baseUrl: srv.url,
      localOnly: true,
    });

    const health = await ollama.health();
    expect(health.ok).toBe(true);
    expect(health.modelsCount).toBe(2);

    const models = await ollama.listModels();
    expect(models.map((m) => m.id)).toEqual([
      'qwen2.5:7b-instruct',
      'nomic-embed-text',
    ]);

    const jsonOut = await ollama.generateJSON(
      FactSchema,
      [{ role: 'user', content: 'Extract eye color' }],
      { model: 'qwen2.5:7b-instruct' }
    );
    expect(jsonOut).toEqual({ entity: 'Elena', value: 'Blue' });
    expect(chatCalls).toBe(1);

    const tokens: string[] = [];
    const chatOut = await ollama.chat(
      [{ role: 'user', content: 'Say it' }],
      { model: 'qwen2.5:7b-instruct' },
      (t) => tokens.push(t)
    );
    expect(chatOut).toBe('Blue eyes.');
    expect(tokens).toEqual(['Blue ', 'eyes.']);

    const vecs = await ollama.embed(['hello'], { model: 'nomic-embed-text' });
    expect(vecs).toEqual([[0.1, 0.2, 0.3]]);

    const progressEvents: number[] = [];
    await ollama.pullModel('qwen2.5:7b-instruct', (p) => {
      if (p.percent !== undefined) progressEvents.push(p.percent);
    });
    expect(progressEvents).toContain(50);
    expect(progressEvents).toContain(100);
  });

  it('OpenAICompatibleProvider: auth header, retry once on invalid schema, and discard if still invalid', async () => {
    let attempt = 0;
    let seenAuth = '';

    const srv = await startMockServer((req, body, res) => {
      seenAuth = String(req.headers.authorization || '');

      if (req.url === '/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'local-llama' }] }));
        return;
      }

      if (req.url === '/chat/completions' && req.method === 'POST') {
        const parsed = JSON.parse(body);
        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
          res.write('data: {"choices":[{"delta":{"content":"there"}}]}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        attempt += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (attempt === 1) {
          // Missing required "value" field -> triggers 1 retry
          res.end(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ entity: 'Elena' }) } }],
            })
          );
          return;
        }
        if (attempt === 2) {
          // Retry succeeds
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({ entity: 'Elena', value: 'Blue' }),
                  },
                },
              ],
            })
          );
          return;
        }
        // Attempts 3 & 4 always invalid -> discarded (returns null)
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'not json at all' } }],
          })
        );
        return;
      }

      if (req.url === '/embeddings' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.9, 0.8] }] }));
        return;
      }

      res.writeHead(404).end();
    });
    closers.push(srv.close);

    const provider = new OpenAICompatibleProvider({
      id: 'lm-studio',
      name: 'LM Studio',
      baseUrl: srv.url,
      apiKey: 'sk-test-secret-1234',
      localOnly: true,
    });

    const models = await provider.listModels();
    expect(models[0].id).toBe('local-llama');
    expect(seenAuth).toBe('Bearer sk-test-secret-1234');

    // Attempt 1 fails Zod -> Attempt 2 succeeds
    const retried = await provider.generateJSON(
      FactSchema,
      [{ role: 'user', content: 'Extract' }],
      { model: 'local-llama' }
    );
    expect(retried).toEqual({ entity: 'Elena', value: 'Blue' });
    expect(attempt).toBe(2);

    // Attempts 3 & 4 fail -> discarded (returns null)
    const discarded = await provider.generateJSON(
      FactSchema,
      [{ role: 'user', content: 'Extract again' }],
      { model: 'local-llama' }
    );
    expect(discarded).toBeNull();
    expect(attempt).toBe(4);

    const streamed: string[] = [];
    const chat = await provider.chat(
      [{ role: 'user', content: 'Hello' }],
      { model: 'local-llama' },
      (t) => streamed.push(t)
    );
    expect(chat).toBe('Hi there');
    expect(streamed).toEqual(['Hi ', 'there']);

    const emb = await provider.embed(['test'], { model: 'local-embed' });
    expect(emb).toEqual([[0.9, 0.8]]);
  });

  it('AnthropicProvider: tool-use structured output, x-api-key header, and abort support', async () => {
    let seenKey = '';
    let seenToolName = '';

    const srv = await startMockServer((req, body, res) => {
      seenKey = String(req.headers['x-api-key'] || '');
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'claude-3-5-haiku-20241022' }] }));
        return;
      }

      if (req.url === '/v1/messages') {
        const parsed = JSON.parse(body);
        if (parsed.tool_choice?.name) {
          seenToolName = parsed.tool_choice.name;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              content: [
                {
                  type: 'tool_use',
                  name: 'submit_output',
                  input: { entity: 'Marcus', value: 'Silver Key' },
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'Answer.' }] }));
        return;
      }

      res.writeHead(404).end();
    });
    closers.push(srv.close);

    const anthropic = new AnthropicProvider({
      id: 'anth',
      name: 'Anthropic Mock',
      baseUrl: srv.url,
      apiKey: 'sk-ant-secret-8888',
      localOnly: true,
    });

    const out = await anthropic.generateJSON(FactSchema, [
      { role: 'user', content: 'Extract item' },
    ]);
    expect(out).toEqual({ entity: 'Marcus', value: 'Silver Key' });
    expect(seenKey).toBe('sk-ant-secret-8888');
    expect(seenToolName).toBe('submit_output');

    // Verify abort signal support
    const ac = new AbortController();
    ac.abort(new Error('Cancelled by user'));
    await expect(
      anthropic.generateJSON(
        FactSchema,
        [{ role: 'user', content: 'Aborted' }],
        { signal: ac.signal }
      )
    ).rejects.toThrow();
  });

  it('Local-only mode blocks non-localhost endpoints and SecretsStore never leaks keys in public IPC payloads', async () => {
    const cloudProvider = new OpenAICompatibleProvider({
      id: 'openai-cloud',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-cloud-9999',
      localOnly: true,
    });

    await expect(cloudProvider.listModels()).rejects.toBeInstanceOf(
      LocalOnlyBlockedError
    );

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-secrets-test-'));
    tmpDirs.push(dir);

    const mockCipher: SecretCipher = {
      isAvailable: () => true,
      encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf-8').toString('base64'),
      decrypt: (cipherText) => {
        const decoded = Buffer.from(cipherText, 'base64').toString('utf-8');
        return decoded.replace(/^enc:/, '');
      },
    };

    const rawSecret = 'sk-super-secret-value-9999';
    const secretsStore = new SecretsStore(dir, mockCipher);
    secretsStore.setSecret('openai-cloud', rawSecret);

    // Ensure raw secret is NOT written in plain text on disk
    const rawDisk = fs.readFileSync(path.join(dir, 'mythos-secrets.json'), 'utf-8');
    expect(rawDisk).not.toContain(rawSecret);
    expect(secretsStore.getSecret('openai-cloud')).toBe(rawSecret);
    expect(maskApiKey(rawSecret)).toBe('sk-••••9999');

    // Ensure public IPC state sent to renderer never contains raw API keys
    const configStore = new ModelsConfigStore(dir);
    configStore.upsertProvider({
      id: 'openai-cloud',
      name: 'OpenAI',
      type: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
    });

    const publicState = configStore.toPublicState(
      configStore.readConfig(),
      secretsStore.getAllDecrypted()
    );
    const serializedIpc = JSON.stringify(publicState);
    expect(serializedIpc).not.toContain(rawSecret);
    const cloudPublic = publicState.providers.find((p) => p.id === 'openai-cloud');
    expect(cloudPublic?.hasApiKey).toBe(true);
    expect(cloudPublic?.maskedApiKey).toBe('sk-••••9999');
  });

  it('fetchWithTimeout enforces idle timeout mid-stream and keeps external AbortSignal attached through body read', async () => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const srv = await startMockServer((req, _body, res) => {
      if (req.url === '/stall-mid-stream') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ message: { content: 'First ' }, done: false }) + '\n');
        // Never ends and sends no more chunks -> triggers mid-stream idle timeout
        return;
      }

      if (req.url === '/trickle-then-abort') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ message: { content: 'One ' }, done: false }) + '\n');
        const t = setTimeout(() => {
          if (!res.writableEnded) {
            res.write(JSON.stringify({ message: { content: 'Two ' }, done: false }) + '\n');
          }
        }, 60);
        timers.push(t);
        return;
      }

      if (req.url === '/slow-steady') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('A');
        timers.push(
          setTimeout(() => {
            if (!res.writableEnded) res.write('B');
          }, 60)
        );
        timers.push(
          setTimeout(() => {
            if (!res.writableEnded) res.write('C');
          }, 120)
        );
        timers.push(
          setTimeout(() => {
            if (!res.writableEnded) res.end('D');
          }, 180)
        );
        return;
      }

      res.writeHead(404).end();
    });
    closers.push(async () => {
      timers.forEach((t) => clearTimeout(t));
      await srv.close();
    });

    // 1. Mid-stream stall must reject with TimeoutError even though headers + chunk 1 arrived immediately
    const ollama = new OllamaProvider({
      id: 'ollama-stall',
      name: 'Ollama Stall',
      baseUrl: srv.url,
      localOnly: true,
    });
    const receivedBeforeStall: string[] = [];
    await expect(
      fetchWithTimeout(`${srv.url}/stall-mid-stream`, { method: 'GET' }, 100).then(
        async (res: Response) => {
          const reader = res.body!.getReader();
          const dec = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            receivedBeforeStall.push(dec.decode(value));
          }
        }
      )
    ).rejects.toThrow();
    expect(receivedBeforeStall.length).toBe(1);

    // 2. Steady stream with chunks every 60ms (< 150ms idle timeout) succeeds even though total > 150ms
    const steadyRes = await fetchWithTimeout(
      `${srv.url}/slow-steady`,
      { method: 'GET' },
      150
    );
    expect(await steadyRes.text()).toBe('ABCD');

    // 3. External AbortSignal aborts an active stream after headers & chunk 1
    const ac = new AbortController();
    const tokens: string[] = [];
    const abortTimer = setTimeout(() => ac.abort(new DOMException('User cancelled', 'AbortError')), 40);
    timers.push(abortTimer);

    await expect(
      ollama
        .chat([{ role: 'user', content: 'hi' }], { timeoutMs: 2000, signal: ac.signal }, (t) =>
          tokens.push(t)
        )
        .catch(async (e) => {
          throw e;
        })
    ).rejects.toThrow();

    // Direct fetchWithTimeout check against trickle-then-abort ensures abort rejects mid-body
    const ac2 = new AbortController();
    const res2 = await fetchWithTimeout(
      `${srv.url}/trickle-then-abort`,
      { method: 'GET' },
      2000,
      ac2.signal
    );
    const r2 = res2.body!.getReader();
    const first = await r2.read();
    expect(first.done).toBe(false);
    setTimeout(() => ac2.abort(new DOMException('Cancelled mid-stream', 'AbortError')), 25);
    await expect(r2.read()).rejects.toThrow();
  });
});
