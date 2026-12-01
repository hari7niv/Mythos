"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LocalLanguageToolManager = void 0;
exports.isOffsetInsideDialogue = isOffsetInsideDialogue;
exports.findLocalLanguageToolJar = findLocalLanguageToolJar;
const child_process_1 = require("child_process");
const fs_1 = __importDefault(require("fs"));
const net_1 = __importDefault(require("net"));
const path_1 = __importDefault(require("path"));
const FRAGMENT_RULE_HINTS = [
    'SENTENCE_FRAGMENT',
    'FRAGMENT',
    'INCOMPLETE_SENTENCE',
    'MISSING_VERB',
    'NO_VERB',
];
const SPELLING_RULE_HINTS = [
    'MORFOLOGIK_RULE',
    'HUNSPELL_RULE',
    'SPELLER_RULE',
];
function isFragmentMatch(match) {
    const ruleId = (match.rule?.id || '').toUpperCase();
    const msg = `${match.message || ''} ${match.shortMessage || ''}`.toLowerCase();
    const issueType = (match.rule?.issueType || '').toLowerCase();
    if (FRAGMENT_RULE_HINTS.some((h) => ruleId.includes(h)))
        return true;
    if (msg.includes('sentence fragment') ||
        msg.includes('incomplete sentence') ||
        msg.includes('missing a verb')) {
        return true;
    }
    if (issueType === 'style' && msg.includes('fragment'))
        return true;
    return false;
}
function isOffsetInsideDialogue(text, offset) {
    const before = text.slice(0, Math.max(0, offset));
    let doubleOpen = false;
    let curlyDoubleOpen = false;
    for (let i = 0; i < before.length; i++) {
        const ch = before[i];
        if (ch === '"') {
            doubleOpen = !doubleOpen;
        }
        else if (ch === '“') {
            curlyDoubleOpen = true;
        }
        else if (ch === '”') {
            curlyDoubleOpen = false;
        }
    }
    return doubleOpen || curlyDoubleOpen;
}
function defaultJavaDetector() {
    return new Promise((resolve) => {
        (0, child_process_1.execFile)('java', ['-version'], { timeout: 3000 }, (err, stdout, stderr) => {
            if (err) {
                resolve({ available: false });
                return;
            }
            const output = `${stderr || ''}\n${stdout || ''}`.trim();
            const firstLine = output.split(/\r?\n/)[0] || '';
            const verMatch = firstLine.match(/"([^"]+)"/);
            resolve({
                available: true,
                version: verMatch ? verMatch[1] : firstLine || 'installed',
            });
        });
    });
}
function getFreeLocalPort() {
    return new Promise((resolve, reject) => {
        const srv = net_1.default.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 8081;
            srv.close(() => resolve(port));
        });
    });
}
async function defaultLtFetcher(url, body) {
    // Strictly allow only localhost loopback HTTP endpoints
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        throw new Error('LanguageTool requests are restricted to localhost only.');
    }
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
        throw new Error(`LanguageTool HTTP ${res.status}`);
    }
    return (await res.json());
}
function findLocalLanguageToolJar(userDataPath, customJarPath) {
    const candidates = [];
    if (customJarPath?.trim()) {
        candidates.push(customJarPath.trim());
    }
    if (process.env.LANGUAGETOOL_JAR?.trim()) {
        candidates.push(process.env.LANGUAGETOOL_JAR.trim());
    }
    const baseDir = path_1.default.join(userDataPath, 'languagetool');
    candidates.push(path_1.default.join(baseDir, 'languagetool-server.jar'));
    if (fs_1.default.existsSync(baseDir)) {
        try {
            for (const entry of fs_1.default.readdirSync(baseDir)) {
                const sub = path_1.default.join(baseDir, entry, 'languagetool-server.jar');
                candidates.push(sub);
            }
        }
        catch {
            // Ignore directory scan failure
        }
    }
    for (const c of candidates) {
        if (c && fs_1.default.existsSync(c) && fs_1.default.statSync(c).isFile()) {
            return c;
        }
    }
    return null;
}
class LocalLanguageToolManager {
    userDataPath;
    detectJava;
    fetcher;
    child = null;
    runningJarPath = null;
    port = null;
    startPromise = null;
    lastStatus = {
        enabled: false,
        state: 'disabled',
        javaAvailable: false,
        jarFound: false,
        message: 'Grammar checking is disabled.',
    };
    constructor(params) {
        this.userDataPath = params.userDataPath;
        this.detectJava = params.javaDetector ?? defaultJavaDetector;
        this.fetcher = params.fetcher ?? defaultLtFetcher;
    }
    getLastStatus() {
        return this.lastStatus;
    }
    async stop() {
        this.startPromise = null;
        this.runningJarPath = null;
        this.port = null;
        if (this.child) {
            const proc = this.child;
            this.child = null;
            try {
                proc.kill('SIGTERM');
            }
            catch {
                // Ignore kill error
            }
        }
        this.lastStatus = {
            enabled: false,
            state: 'disabled',
            javaAvailable: this.lastStatus.javaAvailable,
            javaVersion: this.lastStatus.javaVersion,
            jarFound: this.lastStatus.jarFound,
            jarPath: this.lastStatus.jarPath,
            message: 'Local LanguageTool grammar checking is off.',
        };
    }
    async ensureStatus(settings) {
        if (!settings.languageToolEnabled) {
            if (this.child)
                await this.stop();
            const jarPath = findLocalLanguageToolJar(this.userDataPath, settings.languageToolJarPath);
            this.lastStatus = {
                enabled: false,
                state: 'disabled',
                javaAvailable: this.lastStatus.javaAvailable,
                javaVersion: this.lastStatus.javaVersion,
                jarFound: Boolean(jarPath),
                jarPath: jarPath || undefined,
                message: 'Optional local LanguageTool grammar checking is disabled.',
            };
            return this.lastStatus;
        }
        const jarPath = findLocalLanguageToolJar(this.userDataPath, settings.languageToolJarPath);
        if (this.child &&
            this.child.exitCode === null &&
            this.port &&
            this.runningJarPath === jarPath &&
            this.lastStatus.state === 'ready') {
            return this.lastStatus;
        }
        if (this.startPromise) {
            return this.startPromise;
        }
        this.startPromise = this.detectAndStart(jarPath).finally(() => {
            this.startPromise = null;
        });
        return this.startPromise;
    }
    async detectAndStart(jarPath) {
        const javaInfo = await this.detectJava();
        if (!javaInfo.available) {
            this.lastStatus = {
                enabled: true,
                state: 'missing-java',
                javaAvailable: false,
                jarFound: Boolean(jarPath),
                jarPath: jarPath || undefined,
                message: 'Java 17+ is required to run LanguageTool locally.',
                downloadHint: 'Install a local Java 17+ JRE (e.g. Eclipse Temurin from adoptium.net), then restart or re-enable grammar checking.',
            };
            return this.lastStatus;
        }
        if (!jarPath) {
            this.lastStatus = {
                enabled: true,
                state: 'missing-jar',
                javaAvailable: true,
                javaVersion: javaInfo.version,
                jarFound: false,
                message: 'Local languagetool-server.jar was not found.',
                downloadHint: `Download the LanguageTool desktop/standalone archive from languagetool.org/download, extract languagetool-server.jar into "${path_1.default.join(this.userDataPath, 'languagetool')}", or set its path in Settings.`,
            };
            return this.lastStatus;
        }
        if (this.child && this.runningJarPath !== jarPath) {
            await this.stop();
        }
        const port = await getFreeLocalPort();
        this.lastStatus = {
            enabled: true,
            state: 'starting',
            javaAvailable: true,
            javaVersion: javaInfo.version,
            jarFound: true,
            jarPath,
            port,
            message: 'Starting local LanguageTool server…',
        };
        try {
            const proc = (0, child_process_1.spawn)('java', [
                '-cp',
                jarPath,
                'org.languagetool.server.HTTPServer',
                '--port',
                String(port),
                '--allow-origin',
                'http://127.0.0.1',
            ], {
                stdio: 'ignore',
                windowsHide: true,
            });
            this.child = proc;
            this.runningJarPath = jarPath;
            this.port = port;
            proc.once('exit', () => {
                if (this.child === proc) {
                    this.child = null;
                    this.port = null;
                    this.runningJarPath = null;
                }
            });
            const deadline = Date.now() + 12_000;
            let ready = false;
            while (Date.now() < deadline && proc.exitCode === null) {
                try {
                    const ping = await fetch(`http://127.0.0.1:${port}/v2/languages`, {
                        signal: AbortSignal.timeout(800),
                    });
                    if (ping.ok) {
                        ready = true;
                        break;
                    }
                }
                catch {
                    // Server still warming up
                }
                await new Promise((r) => setTimeout(r, 250));
            }
            if (!ready) {
                await this.stop();
                this.lastStatus = {
                    enabled: true,
                    state: 'error',
                    javaAvailable: true,
                    javaVersion: javaInfo.version,
                    jarFound: true,
                    jarPath,
                    message: 'LanguageTool subprocess did not respond on localhost.',
                    downloadHint: 'Verify that languagetool-server.jar is intact and Java 17+ is runnable from your PATH.',
                };
                return this.lastStatus;
            }
            this.lastStatus = {
                enabled: true,
                state: 'ready',
                javaAvailable: true,
                javaVersion: javaInfo.version,
                jarFound: true,
                jarPath,
                port,
                message: `Local LanguageTool running on 127.0.0.1:${port}`,
            };
            return this.lastStatus;
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.lastStatus = {
                enabled: true,
                state: 'error',
                javaAvailable: true,
                javaVersion: javaInfo.version,
                jarFound: true,
                jarPath,
                message: `Could not start LanguageTool: ${msg}`,
            };
            return this.lastStatus;
        }
    }
    /**
     * Checks a single paragraph against the local LanguageTool subprocess (or an
     * injected local fetcher in tests). Never calls any remote/public server.
     */
    async checkParagraph(params) {
        const { text, paragraphId, paragraphIndex, locale, allowFragmentsInFiction, ignoredWordsOrRules, } = params;
        if (!text.trim())
            return [];
        const targetPort = params.overridePort ?? this.port;
        if (!targetPort)
            return [];
        const url = `http://127.0.0.1:${targetPort}/v2/check`;
        const body = new URLSearchParams({
            text,
            language: locale,
        }).toString();
        try {
            const res = await this.fetcher(url, body);
            const issues = [];
            for (const m of res.matches || []) {
                const ruleId = m.rule?.id || 'GRAMMAR';
                // Spelling is already handled offline by nspell + entity exclusions
                if (SPELLING_RULE_HINTS.some((h) => ruleId.toUpperCase().includes(h))) {
                    continue;
                }
                const matchedText = text.slice(m.offset, m.offset + m.length);
                if (!matchedText)
                    continue;
                if (ignoredWordsOrRules &&
                    (ignoredWordsOrRules.has(matchedText.toLowerCase()) ||
                        ignoredWordsOrRules.has(ruleId.toLowerCase()))) {
                    continue;
                }
                // Skip intentional fiction / dialogue fragments when toggle is on
                if (allowFragmentsInFiction) {
                    if (isFragmentMatch(m))
                        continue;
                    if (isOffsetInsideDialogue(text, m.offset) &&
                        (m.rule?.issueType === 'style' ||
                            ruleId.toUpperCase().includes('WHITESPACE') === false &&
                                matchedText.split(/\s+/).length <= 5 &&
                                (m.message || '').toLowerCase().includes('verb'))) {
                        continue;
                    }
                }
                const suggestions = (m.replacements || [])
                    .map((r) => r.value)
                    .filter(Boolean)
                    .slice(0, 5);
                issues.push({
                    id: `gr_${paragraphId}_${m.offset}_${ruleId}`,
                    paragraphId,
                    paragraphIndex,
                    word: matchedText,
                    offset: m.offset,
                    length: m.length,
                    suggestion: suggestions[0] || '',
                    suggestions,
                    rule: m.rule?.description || m.shortMessage || ruleId,
                    message: m.message || m.shortMessage || 'Grammar suggestion',
                    type: 'grammar',
                });
            }
            return issues;
        }
        catch {
            return [];
        }
    }
}
exports.LocalLanguageToolManager = LocalLanguageToolManager;
