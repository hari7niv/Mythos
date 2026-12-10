import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_IPC_BYTES,
  IpcSecurityError,
  LARGE_MAX_IPC_BYTES,
  buildAllowedProviderOrigins,
  buildCspPolicy,
  isAllowedNavigationTarget,
  isAuthorizedIpcSender,
  isKnownIpcChannel,
  measurePayloadBytes,
  shouldAllowSessionRequest,
  validateIpcInvocation,
} from '../index';

describe('Phase 4: Electron Security Hardening & Network Guard', () => {
  it('blocks outbound requests in Local-only mode except app files, devtools in dev, and configured provider hosts while blocking renderer xhr/fetch/ws', () => {
    const appRootDir = path.resolve('C:/MythosApp');
    const prodConfig = {
      isDev: false,
      appRootDir,
      localOnly: true,
      allowedProviderOrigins: buildAllowedProviderOrigins(
        ['http://127.0.0.1:11434', 'http://192.168.1.40:1234/v1'],
        ['studio-nas.local']
      ),
    };

    // Allowed: bundled app files, data/blob images, and configured provider hosts (non-renderer network)
    expect(
      shouldAllowSessionRequest(
        { url: 'file:///C:/MythosApp/dist/index.html', resourceType: 'mainFrame' },
        prodConfig
      ).allowed
    ).toBe(true);
    expect(
      shouldAllowSessionRequest(
        { url: 'data:image/png;base64,AAAA', resourceType: 'image' },
        prodConfig
      ).allowed
    ).toBe(true);
    expect(
      shouldAllowSessionRequest(
        { url: 'http://127.0.0.1:11434/api/tags', resourceType: 'other' },
        prodConfig
      ).allowed
    ).toBe(true);
    expect(
      shouldAllowSessionRequest(
        { url: 'http://studio-nas.local:11434/api/tags', resourceType: 'other' },
        prodConfig
      ).allowed
    ).toBe(true);

    // Blocked: devtools in production
    expect(
      shouldAllowSessionRequest(
        { url: 'devtools://devtools/bundled/inspector.html' },
        prodConfig
      ).allowed
    ).toBe(false);

    // Blocked: file:// traversal outside app root
    expect(
      shouldAllowSessionRequest(
        { url: 'file:///C:/Users/Someone/secret.txt', resourceType: 'subFrame' },
        prodConfig
      ).allowed
    ).toBe(false);

    // Blocked: any renderer fetch/xhr/websocket even to a configured host
    expect(
      shouldAllowSessionRequest(
        { url: 'http://127.0.0.1:11434/api/chat', resourceType: 'fetch' },
        prodConfig
      ).allowed
    ).toBe(false);
    expect(
      shouldAllowSessionRequest(
        { url: 'https://api.openai.com/v1/chat/completions', resourceType: 'xhr' },
        prodConfig
      ).allowed
    ).toBe(false);

    // Blocked: arbitrary external script/image/stylesheet when Local-only is on
    expect(
      shouldAllowSessionRequest(
        { url: 'https://cdn.example.com/tracker.js', resourceType: 'script' },
        prodConfig
      ).allowed
    ).toBe(false);

    // Allowed in dev: devtools and Vite dev server
    const devConfig = {
      ...prodConfig,
      isDev: true,
      devServerUrl: 'http://localhost:5173',
    };
    expect(
      shouldAllowSessionRequest(
        { url: 'devtools://devtools/bundled/inspector.html' },
        devConfig
      ).allowed
    ).toBe(true);
    expect(
      shouldAllowSessionRequest(
        { url: 'ws://localhost:5173/', resourceType: 'webSocket' },
        devConfig
      ).allowed
    ).toBe(true);
    expect(
      shouldAllowSessionRequest(
        { url: 'https://evil.example.org/x.js', resourceType: 'script' },
        devConfig
      ).allowed
    ).toBe(false);
  });

  it('builds strict production CSP without unsafe-eval and with connect-src none', () => {
    const prod = buildCspPolicy({ isDev: false, includeFrameAncestors: true });
    expect(prod).toContain("default-src 'self'");
    expect(prod).toContain("script-src 'self'");
    expect(prod).toContain("style-src 'self' 'unsafe-inline'");
    expect(prod).toContain("img-src 'self' data:");
    expect(prod).toContain("font-src 'self'");
    expect(prod).toContain("connect-src 'none'");
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).not.toContain('unsafe-eval');

    const dev = buildCspPolicy({
      isDev: true,
      devServerUrl: 'http://localhost:5173',
    });
    expect(dev).not.toContain('unsafe-eval');
    expect(dev).toContain('http://localhost:5173');
    expect(dev).toContain('ws://localhost:5173');

    // Source index.html must never contain unsafe-eval
    const indexHtml = fs.readFileSync(
      path.resolve(process.cwd(), 'index.html'),
      'utf-8'
    );
    expect(indexHtml).not.toContain('unsafe-eval');
  });

  it('prevents navigation to untrusted external URLs or arbitrary file paths', () => {
    const prodHtmlPath = path.resolve('C:/MythosApp/dist/index.html');
    expect(
      isAllowedNavigationTarget('file:///C:/MythosApp/dist/index.html', {
        isDev: false,
        appHtmlPath: prodHtmlPath,
      })
    ).toBe(true);

    expect(
      isAllowedNavigationTarget('https://example.com/phishing', {
        isDev: false,
        appHtmlPath: prodHtmlPath,
      })
    ).toBe(false);

    expect(
      isAllowedNavigationTarget('file:///C:/Windows/System32/drivers/etc/hosts', {
        isDev: false,
        appHtmlPath: prodHtmlPath,
      })
    ).toBe(false);

    expect(
      isAllowedNavigationTarget('http://localhost:5173/index.html', {
        isDev: true,
        devServerUrl: 'http://localhost:5173',
      })
    ).toBe(true);
  });

  it('validates IPC senders (mainFrame + expected URL) and rejects unknown channels, bad schemas, and oversized payloads without leaking manuscript text', () => {
    const fakeMainFrame = {
      url: 'file:///C:/MythosApp/dist/index.html',
    };
    const fakeWebContents = {
      mainFrame: fakeMainFrame,
    };
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: fakeWebContents,
    } as any;

    expect(
      isAuthorizedIpcSender(
        { sender: fakeWebContents as any, senderFrame: fakeMainFrame as any },
        fakeWindow,
        {
          isDev: false,
          appHtmlPath: path.resolve('C:/MythosApp/dist/index.html'),
        }
      )
    ).toBe(true);

    // Reject iframe / non-mainFrame
    expect(
      isAuthorizedIpcSender(
        {
          sender: fakeWebContents as any,
          senderFrame: { url: 'file:///C:/MythosApp/dist/index.html' } as any,
        },
        fakeWindow,
        {
          isDev: false,
          appHtmlPath: path.resolve('C:/MythosApp/dist/index.html'),
        }
      )
    ).toBe(false);

    // Reject unknown origin
    expect(
      isAuthorizedIpcSender(
        {
          sender: fakeWebContents as any,
          senderFrame: { url: 'https://attacker.invalid/' } as any,
        },
        fakeWindow,
        {
          isDev: false,
          appHtmlPath: path.resolve('C:/MythosApp/dist/index.html'),
        }
      )
    ).toBe(false);

    // Reject unknown channels
    expect(isKnownIpcChannel('evil:exec')).toBe(false);
    expect(() => validateIpcInvocation('evil:exec', [], true)).toThrowError(
      IpcSecurityError
    );

    // Reject unauthorized sender before parsing
    try {
      validateIpcInvocation('library:listBooks', [], false);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(IpcSecurityError);
      expect((err as IpcSecurityError).code).toBe('UNAUTHORIZED_SENDER');
    }

    // Reject oversized payload on normal control channel (> DEFAULT_MAX_IPC_BYTES)
    const oversizedString = 'X'.repeat(DEFAULT_MAX_IPC_BYTES + 2048);
    expect(() =>
      validateIpcInvocation('library:loadBook', [oversizedString], true)
    ).toThrowError(/exceeded limit/i);

    // Ensure measured payload size works cleanly and accepts large books under LARGE_MAX_IPC_BYTES
    expect(measurePayloadBytes({ hello: 'world' })).toBeGreaterThan(10);
    expect(LARGE_MAX_IPC_BYTES).toBeGreaterThan(DEFAULT_MAX_IPC_BYTES);

    // Reject invalid Zod schema WITHOUT echoing manuscript secret string
    const secretProse = 'SECRET_MANUSCRIPT_PROSE_NEVER_LOGGED';
    try {
      validateIpcInvocation('models:setLocalOnly', [secretProse], true);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(IpcSecurityError);
      expect((err as IpcSecurityError).code).toBe('INVALID_PAYLOAD');
      expect((err as Error).message).not.toContain(secretProse);
    }

    // Valid call passes cleanly
    const validArgs = validateIpcInvocation(
      'models:setTrustedLanHosts',
      [['192.168.1.50:11434']],
      true
    );
    expect(validArgs).toEqual([['192.168.1.50:11434']]);
  });
});
