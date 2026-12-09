import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { SecretsStore, type SecretCipher } from '../../secrets';
import {
  LocalOnlyBlockedError,
  ModelsConfigStore,
  OllamaProvider,
  OpenAICompatibleProvider,
  SAMPLE_ONBOARDING_PARAGRAPH,
  assertEndpointAllowed,
  detectLocalProviders,
  recommendEmbeddingModel,
  recommendExtractionModel,
  runSampleExtractionTest,
  testRoleAssignment,
} from '../index';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('Phase C: Onboarding, Role Tests, Trusted LAN, Keychain', () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('starts with unassigned roles and no hard-coded model names', () => {
    const dir = createTempDir('mythos-cfg-');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const store = new ModelsConfigStore(dir);
    const cfg = store.readConfig();
    const pub = store.toPublicState(cfg, {}, true);

    expect(pub.providers).toEqual([]);
    expect(pub.onboardingCompleted).toBe(false);
    expect(pub.trustedLanHosts).toEqual([]);
    expect(pub.localOnly).toBe(true);
    expect(pub.keychainAvailable).toBe(true);

    expect(pub.roles.extraction.providerId).toBe('');
    expect(pub.roles.extraction.model).toBe('');
    expect(pub.roles.verification.model).toBe('');
    expect(pub.roles.askStory.model).toBe('');
    expect(pub.roles.embeddings.model).toBe('');

    const noKeychainPub = store.toPublicState(cfg, {}, false);
    expect(noKeychainPub.keychainAvailable).toBe(false);
  });

  it('detects local Ollama and LM Studio loopback servers and recommends models', async () => {
    const ollamaServer = await startTestServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') {
        res.end(
          JSON.stringify({
            models: [
              { name: 'nomic-embed-text:latest' },
              { name: 'qwen2.5:7b-instruct' },
            ],
          })
        );
        return;
      }
      if (req.url === '/api/ps') {
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'qwen2.5:7b-instruct',
                context_length: 8192,
              },
            ],
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    cleanups.push(ollamaServer.close);

    const lmServer = await startTestServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') {
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'llama-3.1-8b-instruct',
                type: 'llm',
                state: 'loaded',
                max_context_length: 16384,
                loaded_context_length: 8192,
              },
            ],
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    cleanups.push(lmServer.close);

    const detected = await detectLocalProviders({
      ollamaBaseUrl: ollamaServer.url,
      lmStudioBaseUrl: `${lmServer.url}/v1`,
      timeoutMs: 2000,
    });

    expect(detected).toHaveLength(2);
    const ollama = detected.find((d) => d.kind === 'ollama')!;
    expect(ollama.recommendedExtractionModel).toBe('qwen2.5:7b-instruct');
    expect(ollama.recommendedEmbeddingsModel).toBe('nomic-embed-text:latest');

    const lm = detected.find((d) => d.kind === 'lmstudio')!;
    expect(lm.recommendedExtractionModel).toBe('llama-3.1-8b-instruct');
    expect(lm.recommendedEmbeddingsModel).toBeNull();

    // Non-loopback host passed to detectLocalProviders is never probed
    const remoteIgnored = await detectLocalProviders({
      ollamaBaseUrl: 'http://192.168.1.88:11434',
      lmStudioBaseUrl: 'https://api.example.com/v1',
      timeoutMs: 500,
    });
    expect(remoteIgnored).toEqual([]);

    expect(
      recommendExtractionModel([
        { id: 'bge-small', name: 'bge-small', type: 'embeddings' },
        { id: 'mistral:7b', name: 'mistral:7b', type: 'llm' },
      ])
    ).toBe('mistral:7b');
    expect(
      recommendEmbeddingModel([
        { id: 'mistral:7b', name: 'mistral:7b', type: 'llm' },
        { id: 'mxbai-embed-large', name: 'mxbai-embed-large', type: 'embeddings' },
      ])
    ).toBe('mxbai-embed-large');
  });

  it('runs built-in sample extraction test, filters grounded facts, and reports latency + tok/s', async () => {
    const server = await startTestServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/chat') {
        res.end(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                entities_mentioned: [
                  { surface: 'Mara', resolved_entity_id: null, category: 'character' },
                  { surface: 'Ashwood Archive', resolved_entity_id: null, category: 'location' },
                ],
                facts: [
                  {
                    entity: 'Mara',
                    attribute: 'eye_color',
                    value: 'green',
                    scope: 'permanent',
                    certainty: 'stated',
                    claimed_by: null,
                    evidence: 'her green eyes scanning the cracked slate floor',
                  },
                  {
                    entity: 'Mara',
                    attribute: 'weapon',
                    value: 'silver sword',
                    scope: 'current',
                    certainty: 'stated',
                    claimed_by: null,
                    evidence: 'not actually in the sample paragraph at all',
                  },
                ],
                events: [],
                relationships: [],
                state_changes: [],
              }),
            },
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    cleanups.push(server.close);

    const provider = new OllamaProvider({
      id: 'ollama-test',
      name: 'Ollama',
      baseUrl: server.url,
      localOnly: true,
    });

    const result = await runSampleExtractionTest({
      provider,
      model: 'qwen2.5:7b-instruct',
    });

    expect(result.ok).toBe(true);
    expect(result.sampleParagraph).toBe(SAMPLE_ONBOARDING_PARAGRAPH);
    expect(result.latencyMs).toBeGreaterThan(0);
    expect(result.tokensPerSec).toBeGreaterThan(0);
    expect(result.entities).toHaveLength(2);
    // Ungrounded fact must be filtered out
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({
      entity: 'Mara',
      attribute: 'eye_color',
      value: 'green',
    });
  });

  it('tests assigned roles (extraction, embeddings, missing model, unassigned)', async () => {
    const server = await startTestServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models' || req.url === '/api/v0/models') {
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'local-chat',
                type: 'llm',
                state: 'loaded',
                loaded_context_length: 8192,
                max_context_length: 32768,
              },
              {
                id: 'local-embed',
                type: 'embeddings',
                state: 'loaded',
                max_context_length: 2048,
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
          })
        );
        return;
      }
      if (req.url === '/v1/embeddings') {
        res.end(
          JSON.stringify({
            data: [{ embedding: [0.1, 0.2, 0.3] }],
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    cleanups.push(server.close);

    const provider = new OpenAICompatibleProvider({
      id: 'lm-test',
      name: 'LM Studio',
      baseUrl: `${server.url}/v1`,
      localOnly: true,
    });

    const unassigned = await testRoleAssignment({
      role: 'extraction',
      provider: null,
      model: '',
    });
    expect(unassigned.ok).toBe(false);

    const extOk = await testRoleAssignment({
      role: 'extraction',
      provider,
      model: 'local-chat',
      roleConfig: { contextLength: 8192, structuredOutputMode: 'auto' },
    });
    expect(extOk.ok).toBe(true);
    expect(extOk.loadedContextLength).toBe(8192);
    expect(extOk.structuredOutputEnforced).toBe(true);

    const embOk = await testRoleAssignment({
      role: 'embeddings',
      provider,
      model: 'local-embed',
    });
    expect(embOk.ok).toBe(true);
    expect(embOk.message).toContain('3d embeddings');

    const missingModel = await testRoleAssignment({
      role: 'extraction',
      provider,
      model: 'does-not-exist',
    });
    expect(missingModel.ok).toBe(false);
    expect(missingModel.errorInfo?.kind).toBe('model-not-found');
  });

  it('enforces Local-only mode while allowing explicit Trusted LAN hosts', () => {
    const dir = createTempDir('mythos-lan-');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const store = new ModelsConfigStore(dir);
    store.setTrustedLanHosts(['http://192.168.1.50:11434/', 'STUDIO-MAC.local']);
    const cfg = store.readConfig();
    expect(cfg.trustedLanHosts).toEqual(['192.168.1.50:11434', 'studio-mac.local']);

    expect(() =>
      assertEndpointAllowed('http://192.168.1.50:11434/api/tags', true, [])
    ).toThrow(LocalOnlyBlockedError);

    expect(() =>
      assertEndpointAllowed(
        'http://192.168.1.50:11434/api/tags',
        true,
        cfg.trustedLanHosts
      )
    ).not.toThrow();

    expect(() =>
      assertEndpointAllowed(
        'http://studio-mac.local:1234/v1/models',
        true,
        cfg.trustedLanHosts
      )
    ).not.toThrow();

    expect(() =>
      assertEndpointAllowed('https://api.openai.com/v1/chat/completions', true, cfg.trustedLanHosts)
    ).toThrow(LocalOnlyBlockedError);
  });

  it('refuses to store API keys when OS keychain is unavailable and never writes plaintext', () => {
    const dir = createTempDir('mythos-keychain-');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const unavailableCipher: SecretCipher = {
      isAvailable: () => false,
      encrypt: () => {
        throw new Error('Should not be called');
      },
      decrypt: () => {
        throw new Error('Should not be called');
      },
    };

    const store = new SecretsStore(dir, unavailableCipher);
    expect(() => store.setSecret('prov-cloud', 'sk-secret-value')).toThrow(
      /keychain encryption/i
    );
    expect(fs.existsSync(path.join(dir, 'mythos-secrets.json'))).toBe(false);
  });
});
