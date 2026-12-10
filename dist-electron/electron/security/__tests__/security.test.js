"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const vitest_1 = require("vitest");
const index_1 = require("../index");
(0, vitest_1.describe)('Phase 4: Electron Security Hardening & Network Guard', () => {
    (0, vitest_1.it)('blocks outbound requests in Local-only mode except app files, devtools in dev, and configured provider hosts while blocking renderer xhr/fetch/ws', () => {
        const appRootDir = path_1.default.resolve('C:/MythosApp');
        const prodConfig = {
            isDev: false,
            appRootDir,
            localOnly: true,
            allowedProviderOrigins: (0, index_1.buildAllowedProviderOrigins)(['http://127.0.0.1:11434', 'http://192.168.1.40:1234/v1'], ['studio-nas.local']),
        };
        // Allowed: bundled app files, data/blob images, and configured provider hosts (non-renderer network)
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'file:///C:/MythosApp/dist/index.html', resourceType: 'mainFrame' }, prodConfig).allowed).toBe(true);
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'data:image/png;base64,AAAA', resourceType: 'image' }, prodConfig).allowed).toBe(true);
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'http://127.0.0.1:11434/api/tags', resourceType: 'other' }, prodConfig).allowed).toBe(true);
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'http://studio-nas.local:11434/api/tags', resourceType: 'other' }, prodConfig).allowed).toBe(true);
        // Blocked: devtools in production
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'devtools://devtools/bundled/inspector.html' }, prodConfig).allowed).toBe(false);
        // Blocked: file:// traversal outside app root
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'file:///C:/Users/Someone/secret.txt', resourceType: 'subFrame' }, prodConfig).allowed).toBe(false);
        // Blocked: any renderer fetch/xhr/websocket even to a configured host
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'http://127.0.0.1:11434/api/chat', resourceType: 'fetch' }, prodConfig).allowed).toBe(false);
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'https://api.openai.com/v1/chat/completions', resourceType: 'xhr' }, prodConfig).allowed).toBe(false);
        // Blocked: arbitrary external script/image/stylesheet when Local-only is on
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'https://cdn.example.com/tracker.js', resourceType: 'script' }, prodConfig).allowed).toBe(false);
        // Allowed in dev: devtools and Vite dev server
        const devConfig = {
            ...prodConfig,
            isDev: true,
            devServerUrl: 'http://localhost:5173',
        };
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'devtools://devtools/bundled/inspector.html' }, devConfig).allowed).toBe(true);
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'ws://localhost:5173/', resourceType: 'webSocket' }, devConfig).allowed).toBe(true);
        (0, vitest_1.expect)((0, index_1.shouldAllowSessionRequest)({ url: 'https://evil.example.org/x.js', resourceType: 'script' }, devConfig).allowed).toBe(false);
    });
    (0, vitest_1.it)('builds strict production CSP without unsafe-eval and with connect-src none', () => {
        const prod = (0, index_1.buildCspPolicy)({ isDev: false, includeFrameAncestors: true });
        (0, vitest_1.expect)(prod).toContain("default-src 'self'");
        (0, vitest_1.expect)(prod).toContain("script-src 'self'");
        (0, vitest_1.expect)(prod).toContain("style-src 'self' 'unsafe-inline'");
        (0, vitest_1.expect)(prod).toContain("img-src 'self' data:");
        (0, vitest_1.expect)(prod).toContain("font-src 'self'");
        (0, vitest_1.expect)(prod).toContain("connect-src 'none'");
        (0, vitest_1.expect)(prod).toContain("frame-ancestors 'none'");
        (0, vitest_1.expect)(prod).not.toContain('unsafe-eval');
        const dev = (0, index_1.buildCspPolicy)({
            isDev: true,
            devServerUrl: 'http://localhost:5173',
        });
        (0, vitest_1.expect)(dev).not.toContain('unsafe-eval');
        (0, vitest_1.expect)(dev).toContain('http://localhost:5173');
        (0, vitest_1.expect)(dev).toContain('ws://localhost:5173');
        // Source index.html must never contain unsafe-eval
        const indexHtml = fs_1.default.readFileSync(path_1.default.resolve(process.cwd(), 'index.html'), 'utf-8');
        (0, vitest_1.expect)(indexHtml).not.toContain('unsafe-eval');
    });
    (0, vitest_1.it)('prevents navigation to untrusted external URLs or arbitrary file paths', () => {
        const prodHtmlPath = path_1.default.resolve('C:/MythosApp/dist/index.html');
        (0, vitest_1.expect)((0, index_1.isAllowedNavigationTarget)('file:///C:/MythosApp/dist/index.html', {
            isDev: false,
            appHtmlPath: prodHtmlPath,
        })).toBe(true);
        (0, vitest_1.expect)((0, index_1.isAllowedNavigationTarget)('https://example.com/phishing', {
            isDev: false,
            appHtmlPath: prodHtmlPath,
        })).toBe(false);
        (0, vitest_1.expect)((0, index_1.isAllowedNavigationTarget)('file:///C:/Windows/System32/drivers/etc/hosts', {
            isDev: false,
            appHtmlPath: prodHtmlPath,
        })).toBe(false);
        (0, vitest_1.expect)((0, index_1.isAllowedNavigationTarget)('http://localhost:5173/index.html', {
            isDev: true,
            devServerUrl: 'http://localhost:5173',
        })).toBe(true);
    });
    (0, vitest_1.it)('validates IPC senders (mainFrame + expected URL) and rejects unknown channels, bad schemas, and oversized payloads without leaking manuscript text', () => {
        const fakeMainFrame = {
            url: 'file:///C:/MythosApp/dist/index.html',
        };
        const fakeWebContents = {
            mainFrame: fakeMainFrame,
        };
        const fakeWindow = {
            isDestroyed: () => false,
            webContents: fakeWebContents,
        };
        (0, vitest_1.expect)((0, index_1.isAuthorizedIpcSender)({ sender: fakeWebContents, senderFrame: fakeMainFrame }, fakeWindow, {
            isDev: false,
            appHtmlPath: path_1.default.resolve('C:/MythosApp/dist/index.html'),
        })).toBe(true);
        // Reject iframe / non-mainFrame
        (0, vitest_1.expect)((0, index_1.isAuthorizedIpcSender)({
            sender: fakeWebContents,
            senderFrame: { url: 'file:///C:/MythosApp/dist/index.html' },
        }, fakeWindow, {
            isDev: false,
            appHtmlPath: path_1.default.resolve('C:/MythosApp/dist/index.html'),
        })).toBe(false);
        // Reject unknown origin
        (0, vitest_1.expect)((0, index_1.isAuthorizedIpcSender)({
            sender: fakeWebContents,
            senderFrame: { url: 'https://attacker.invalid/' },
        }, fakeWindow, {
            isDev: false,
            appHtmlPath: path_1.default.resolve('C:/MythosApp/dist/index.html'),
        })).toBe(false);
        // Reject unknown channels
        (0, vitest_1.expect)((0, index_1.isKnownIpcChannel)('evil:exec')).toBe(false);
        (0, vitest_1.expect)(() => (0, index_1.validateIpcInvocation)('evil:exec', [], true)).toThrowError(index_1.IpcSecurityError);
        // Reject unauthorized sender before parsing
        try {
            (0, index_1.validateIpcInvocation)('library:listBooks', [], false);
            vitest_1.expect.unreachable();
        }
        catch (err) {
            (0, vitest_1.expect)(err).toBeInstanceOf(index_1.IpcSecurityError);
            (0, vitest_1.expect)(err.code).toBe('UNAUTHORIZED_SENDER');
        }
        // Reject oversized payload on normal control channel (> DEFAULT_MAX_IPC_BYTES)
        const oversizedString = 'X'.repeat(index_1.DEFAULT_MAX_IPC_BYTES + 2048);
        (0, vitest_1.expect)(() => (0, index_1.validateIpcInvocation)('library:loadBook', [oversizedString], true)).toThrowError(/exceeded limit/i);
        // Ensure measured payload size works cleanly and accepts large books under LARGE_MAX_IPC_BYTES
        (0, vitest_1.expect)((0, index_1.measurePayloadBytes)({ hello: 'world' })).toBeGreaterThan(10);
        (0, vitest_1.expect)(index_1.LARGE_MAX_IPC_BYTES).toBeGreaterThan(index_1.DEFAULT_MAX_IPC_BYTES);
        // Reject invalid Zod schema WITHOUT echoing manuscript secret string
        const secretProse = 'SECRET_MANUSCRIPT_PROSE_NEVER_LOGGED';
        try {
            (0, index_1.validateIpcInvocation)('models:setLocalOnly', [secretProse], true);
            vitest_1.expect.unreachable();
        }
        catch (err) {
            (0, vitest_1.expect)(err).toBeInstanceOf(index_1.IpcSecurityError);
            (0, vitest_1.expect)(err.code).toBe('INVALID_PAYLOAD');
            (0, vitest_1.expect)(err.message).not.toContain(secretProse);
        }
        // Valid call passes cleanly
        const validArgs = (0, index_1.validateIpcInvocation)('models:setTrustedLanHosts', [['192.168.1.50:11434']], true);
        (0, vitest_1.expect)(validArgs).toEqual([['192.168.1.50:11434']]);
    });
});
