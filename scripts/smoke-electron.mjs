import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { _electron as electron } from 'playwright';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');

function startMockOllamaServer() {
  const requests = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = req.url || '/';
      requests.push(`${req.method} ${url}`);
      if (url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: 'mock-smoke:8b', size: 1000 }],
          })
        );
        return;
      }
      if (url === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            capabilities: ['completion'],
            model_info: { 'llama.context_length': 8192 },
          })
        );
        return;
      }
      if (url === '/api/chat') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString('utf8');
        });
        req.on('end', () => {
          let payloadObj = {};
          try {
            const parsed = JSON.parse(body);
            const promptText = (parsed.messages || [])
              .map((m) => m.content || '')
              .join('\n');

            if (
              promptText.includes('CANDIDATE TYPE:') ||
              promptText.includes('EVIDENCE A')
            ) {
              payloadObj = {
                verdict: 'true_contradiction',
                confidence: 0.95,
                explanation: 'Eye color changed from green to black.',
                suggested_fix: 'Match the established green eye color.',
              };
            } else {
              const userMsg =
                (parsed.messages && parsed.messages[parsed.messages.length - 1]?.content) ||
                promptText;
              const targetParts = userMsg.split('TARGET PARAGRAPH');
              const cur = targetParts[targetParts.length - 1] || userMsg;
              if (cur.includes('black eyes')) {
                payloadObj = {
                  entities_mentioned: [
                    {
                      surface: 'Elena',
                      resolved_entity_id: null,
                      category: 'character',
                    },
                  ],
                  facts: [
                    {
                      entity: 'Elena',
                      attribute: 'eye_color',
                      value: 'black',
                      scope: 'permanent',
                      certainty: 'stated',
                      claimed_by: null,
                      evidence: 'black eyes',
                    },
                  ],
                  events: [],
                  relationships: [],
                  state_changes: [],
                };
              } else if (cur.includes('green eyes')) {
                payloadObj = {
                  entities_mentioned: [
                    {
                      surface: 'Elena',
                      resolved_entity_id: null,
                      category: 'character',
                    },
                  ],
                  facts: [
                    {
                      entity: 'Elena',
                      attribute: 'eye_color',
                      value: 'green',
                      scope: 'permanent',
                      certainty: 'stated',
                      claimed_by: null,
                      evidence: 'green eyes',
                    },
                  ],
                  events: [],
                  relationships: [],
                  state_changes: [],
                };
              } else {
                payloadObj = {
                  entities_mentioned: [],
                  facts: [],
                  events: [],
                  relationships: [],
                  state_changes: [],
                };
              }
            }
          } catch {
            payloadObj = {};
          }

          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.end(
            `${JSON.stringify({
              message: { role: 'assistant', content: JSON.stringify(payloadObj) },
              done: true,
              eval_count: 25,
            })}\n`
          );
        });
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        requests,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

async function runSmoke() {
  const { server, requests, baseUrl } = await startMockOllamaServer();
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'mythos-e2e-smoke-')
  );
  const exportFilePath = path.join(userDataDir, 'smoke-export.md');

  // Configure pre-onboarded mock Ollama provider so worker extracts facts deterministically
  fs.writeFileSync(
    path.join(userDataDir, 'mythos-models.json'),
    JSON.stringify(
      {
        localOnly: true,
        blockAllNetwork: false,
        trustedLanHosts: [],
        onboardingCompleted: true,
        providers: [
          {
            id: 'mock-ol',
            name: 'Mock Smoke Ollama',
            type: 'ollama',
            baseUrl,
            enabled: true,
          },
        ],
        roles: {
          extraction: { providerId: 'mock-ol', model: 'mock-smoke:8b' },
          verification: { providerId: 'mock-ol', model: 'mock-smoke:8b' },
          askStory: { providerId: 'mock-ol', model: 'mock-smoke:8b' },
          embeddings: { providerId: '', model: '' },
        },
        structuredOutputWarnings: {},
      },
      null,
      2
    ),
    'utf-8'
  );

  const env = { ...process.env, MYTHOS_USER_DATA_DIR: userDataDir };
  delete env.ELECTRON_RUN_AS_NODE;

  let electronApp = null;
  let page = null;
  const consoleErrors = [];
  try {
    electronApp = await electron.launch({
      executablePath: electronExecutable,
      args: ['.'],
      env,
      timeout: 30000,
    });

    page = await electronApp.firstWindow();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));
    await page.waitForSelector('text=Library', { timeout: 20000 });

    // 1. Create book
    await page.getByRole('button', { name: 'New book' }).click();
    await page.getByPlaceholder('Enter book title').fill('Smoke Test Novel');
    await page.getByPlaceholder('Author name').fill('Playwright Author');
    await page.getByRole('button', { name: 'Create book' }).click();
    await page.waitForSelector('text=Chapters', { timeout: 15000 });

    // 2. Type text in Chapter 1
    const editor = page.locator('.ProseMirror').first();
    await editor.waitFor({ state: 'visible', timeout: 15000 });
    await editor.click();
    await page.keyboard.type('Elena opened her green eyes at dawn.');

    // 3. Add Chapter 2 (clicking "New chapter" triggers blur & paragraph sync on Chapter 1 and activates Chapter 2's scene)
    await page.getByRole('button', { name: 'Add structure item' }).click();
    await page.getByRole('button', { name: 'New chapter' }).click();

    // Wait for Chapter 2 in binder, click its Scene 1 to ensure focus, and type contradicting eye color
    await page.locator('text=Chapter 2').first().waitFor({ timeout: 10000 });
    await page.locator('text=Scene 1').last().click();
    await page.waitForTimeout(150);
    await editor.click();
    await page.keyboard.type('Elena narrowed her black eyes across the hall.');

    // Blur editor to flush paragraph sync immediately
    await page.locator('text=Chapters').click();

    // 4. Wait for Inbox badge to show continuity issue from mocked provider
    const inboxTab = page.locator('nav[aria-label="Primary views"] button', {
      hasText: 'Inbox',
    });
    await page.waitForFunction(
      () => {
        const navBtns = Array.from(
          document.querySelectorAll('nav[aria-label="Primary views"] button')
        );
        const inbox = navBtns.find((b) => b.textContent?.includes('Inbox'));
        return Boolean(inbox && /\d+/.test(inbox.textContent || ''));
      },
      undefined,
      { timeout: 25000 }
    );

    await inboxTab.click();
    await page.waitForSelector('text=Review Inbox', { timeout: 10000 });
    await page.waitForSelector('text=Elena', { timeout: 10000 });
    await page.waitForSelector('text=green', { timeout: 10000 });
    await page.waitForSelector('text=black', { timeout: 10000 });

    // 5. Export book (stub OS Save dialog path via main-process evaluate, exercise real IPC + export pipeline)
    await electronApp.evaluate(({ dialog }, targetPath) => {
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: targetPath,
      });
    }, exportFilePath);

    await page.getByRole('button', { name: 'Workspace menu' }).click();
    await page.getByRole('button', { name: /Export Markdown/i }).click();

    // Wait for file on disk
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !fs.existsSync(exportFilePath)) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert(fs.existsSync(exportFilePath), 'Expected exported markdown file on disk');
    const exportedText = fs.readFileSync(exportFilePath, 'utf-8');
    assert(
      exportedText.includes('Smoke Test Novel'),
      'Exported markdown should contain book title'
    );
    assert(
      exportedText.includes('Elena'),
      'Exported markdown should contain typed prose'
    );

    console.log(
      'Playwright Electron Smoke Test PASSED: create book -> add chapter -> type -> mock extraction -> issue in Inbox -> export markdown'
    );
  } catch (err) {
    console.error('Mock Ollama requests observed:', requests);
    console.error('Page console errors:', consoleErrors);
    try {
      const diag = await page.evaluate(async () => {
        try {
          const rep = await window.electronAPI?.diagnostics?.getReport?.();
          return {
            bodyText: document.body.innerText.slice(0, 600),
            queue: rep?.queue,
            providers: rep?.providers,
            roles: rep?.roles,
            recentErrors: rep?.recentErrors?.slice(0, 5),
          };
        } catch (e) {
          return { evalErr: String(e), bodyText: document.body.innerText.slice(0, 600) };
        }
      });
      console.error('Page diag:', JSON.stringify(diag, null, 2));
      const logPath = path.join(userDataDir, 'logs', 'mythos.log');
      if (fs.existsSync(logPath)) {
        console.error('mythos.log:\n', fs.readFileSync(logPath, 'utf-8').slice(-2500));
      }
      const files = fs.readdirSync(userDataDir, { recursive: true });
      const Database = require('better-sqlite3');
      for (const f of files) {
        const s = String(f);
        if (s.endsWith('.mythos') && !s.includes('backups') && !s.includes('glass-meridian')) {
          const dbPath = path.join(userDataDir, s);
          const db = new Database(dbPath, { readonly: true });
          try {
            console.error('DB', s, {
              scenes: db.prepare('SELECT id, title, chapter_number FROM scenes').all(),
              paragraphs: db.prepare('SELECT id, scene_id, idx, status, text FROM paragraphs').all(),
              jobs: db.prepare('SELECT * FROM jobs').all(),
              issues: db.prepare('SELECT * FROM issues').all(),
            });
          } finally {
            db.close();
          }
        }
      }
    } catch (diagErr) {
      console.error('Diag dump err:', diagErr);
    }
    throw err;
  } finally {
    if (electronApp) {
      await electronApp.close().catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 300));
    await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(userDataDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {}
  }
}

runSmoke().catch((err) => {
  console.error('Playwright Electron Smoke Test FAILED:', err);
  process.exit(1);
});
