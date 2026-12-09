import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkerStatusEvent } from '../../../src/types/studio';
import { BackendClient } from '../client';

function writeMockWorkerScript(dir: string, behavior: 'crash-once' | 'crash-always' | 'hang-ping'): string {
  const stateFile = path.join(dir, 'worker-state.json');
  const scriptPath = path.join(dir, 'mock-worker.cjs');
  const code = `
    const fs = require('fs');
    const { parentPort } = require('worker_threads');
    const stateFile = ${JSON.stringify(stateFile)};
    const behavior = ${JSON.stringify(behavior)};

    function readState() {
      try {
        return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      } catch {
        return { spawns: 0, secretsCount: 0, resumedBooks: [] };
      }
    }
    function writeState(s) {
      fs.writeFileSync(stateFile, JSON.stringify(s), 'utf8');
    }

    const st = readState();
    st.spawns += 1;
    writeState(st);

    if (behavior === 'crash-always') {
      setTimeout(() => process.exit(1), 15);
    }

    parentPort.on('message', (req) => {
      if (req.method === 'setSecrets') {
        const s = readState();
        s.secretsCount += 1;
        s.lastSecrets = req.args[0] || {};
        writeState(s);
        parentPort.postMessage({ id: req.id, ok: true, result: { ok: true } });
        return;
      }
      if (req.method === 'jobsResumeBooks') {
        const s = readState();
        s.resumedBooks = req.args[0] || [];
        writeState(s);
        parentPort.postMessage({ id: req.id, ok: true, result: { ok: true } });
        return;
      }
      if (req.method === 'openBook') {
        parentPort.postMessage({ id: req.id, ok: true, result: { id: req.args[0] } });
        return;
      }
      if (req.method === 'listBooks') {
        if (behavior === 'hang-ping') {
          // Intentionally never reply so client callTimeoutMs fires
          return;
        }
        const cur = readState();
        if (behavior === 'crash-once' && cur.spawns === 1) {
          // Crash mid-request on first spawn
          process.exit(1);
        }
        parentPort.postMessage({
          id: req.id,
          ok: true,
          result: { books: [], lastOpenedBookId: null },
        });
        return;
      }
      if (req.method === 'shutdown') {
        parentPort.postMessage({ id: req.id, ok: true, result: { ok: true } });
        return;
      }
      parentPort.postMessage({ id: req.id, ok: true, result: null });
    });
  `;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('Phase A: Worker Supervision & Per-Call Timeouts', () => {
  const tmpDirs: string[] = [];
  const clients: BackendClient[] = [];

  afterEach(async () => {
    while (clients.length > 0) {
      await clients.pop()!.dispose().catch(() => {});
    }
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('rejects pending calls on crash, restarts worker with backoff, resends secrets, resumes books, and notifies UI', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-sup-test-'));
    tmpDirs.push(dir);
    const script = writeMockWorkerScript(dir, 'crash-once');
    const client = new BackendClient(dir, script, {
      callTimeoutMs: 2000,
      maxRestarts: 5,
      restartBaseDelayMs: 30,
    });
    clients.push(client);

    const statuses: WorkerStatusEvent[] = [];
    client.onWorkerStatus((s) => statuses.push(s));

    await client.setSecrets({ prov1: 'sk-test-secret' });
    await client.openBook('book-abc');

    // Trigger crash inside listBooks on spawn #1
    await expect(client.listBooks()).rejects.toThrow(/exited unexpectedly/i);

    // Wait for automatic restart + recovery
    await waitFor(
      () =>
        statuses.some(
          (s) => s.state === 'restarted' && s.message === 'Background engine restarted'
        ),
      5000
    );

    expect(statuses.some((s) => s.state === 'restarting')).toBe(true);
    expect(
      statuses.some(
        (s) => s.state === 'restarted' && s.message === 'Background engine restarted'
      )
    ).toBe(true);

    // Subsequent call works on restarted worker
    const res = await client.listBooks();
    expect(res.books).toEqual([]);

    const state = JSON.parse(
      fs.readFileSync(path.join(dir, 'worker-state.json'), 'utf8')
    ) as { spawns: number; secretsCount: number; lastSecrets: Record<string, string>; resumedBooks: string[] };
    expect(state.spawns).toBe(2);
    expect(state.secretsCount).toBe(2);
    expect(state.lastSecrets).toEqual({ prov1: 'sk-test-secret' });
    expect(state.resumedBooks).toEqual(['book-abc']);
  });

  it('emits non-dismissible fatal failure after maxRestarts consecutive crashes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-sup-fatal-'));
    tmpDirs.push(dir);
    const script = writeMockWorkerScript(dir, 'crash-always');
    const client = new BackendClient(dir, script, {
      callTimeoutMs: 1000,
      maxRestarts: 2,
      restartBaseDelayMs: 20,
    });
    clients.push(client);

    const statuses: WorkerStatusEvent[] = [];
    client.onWorkerStatus((s) => statuses.push(s));

    await waitFor(() => statuses.some((s) => s.state === 'failed'), 5000);

    const fatalEvent = statuses.find((s) => s.state === 'failed');
    expect(fatalEvent).toBeDefined();
    expect(fatalEvent?.fatal).toBe(true);
  });

  it('rejects hung non-streaming worker calls after callTimeoutMs', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-sup-timeout-'));
    tmpDirs.push(dir);
    const script = writeMockWorkerScript(dir, 'hang-ping');
    const client = new BackendClient(dir, script, {
      callTimeoutMs: 60,
      maxRestarts: 2,
      restartBaseDelayMs: 20,
    });
    clients.push(client);

    await expect(client.listBooks()).rejects.toThrow(/timed out/i);
  });
});
