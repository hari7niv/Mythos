"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getHunspellSpeller = getHunspellSpeller;
exports.addWordToBookDictionary = addWordToBookDictionary;
exports.removeWordFromBookDictionary = removeWordFromBookDictionary;
exports.listBookDictionary = listBookDictionary;
exports.buildBookExclusionSet = buildBookExclusionSet;
exports.checkParagraphSpelling = checkParagraphSpelling;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const nspell_1 = __importDefault(require("nspell"));
const spellerCache = new Map();
function resolveDictionaryDir(locale) {
    const pkgName = locale === 'en-GB' ? 'dictionary-en-gb' : 'dictionary-en';
    try {
        const entryPath = require.resolve(pkgName);
        return path_1.default.dirname(entryPath);
    }
    catch {
        let dir = __dirname;
        for (let i = 0; i < 8; i++) {
            const candidate = path_1.default.join(dir, 'node_modules', pkgName);
            if (fs_1.default.existsSync(path_1.default.join(candidate, 'index.dic'))) {
                return candidate;
            }
            const parent = path_1.default.dirname(dir);
            if (parent === dir)
                break;
            dir = parent;
        }
        throw new Error(`Could not locate bundled dictionary package: ${pkgName}`);
    }
}
/**
 * Loads and caches the bundled Hunspell dictionary (`en-US` or `en-GB`) offline.
 */
function getHunspellSpeller(locale = 'en-US') {
    const cached = spellerCache.get(locale);
    if (cached)
        return cached;
    const dir = resolveDictionaryDir(locale);
    const aff = fs_1.default.readFileSync(path_1.default.join(dir, 'index.aff'));
    const dic = fs_1.default.readFileSync(path_1.default.join(dir, 'index.dic'));
    const instance = (0, nspell_1.default)(aff, dic);
    spellerCache.set(locale, instance);
    return instance;
}
function addWordToBookDictionary(db, word, kind = 'custom') {
    const clean = word.trim();
    if (!clean)
        return;
    const lower = clean.toLowerCase();
    db.prepare(`INSERT INTO book_dictionary (word_lower, word, kind, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(word_lower) DO UPDATE SET
       word = excluded.word,
       kind = excluded.kind,
       created_at = excluded.created_at`).run(lower, clean, kind, new Date().toISOString());
}
function removeWordFromBookDictionary(db, word) {
    const lower = word.trim().toLowerCase();
    if (!lower)
        return;
    db.prepare(`DELETE FROM book_dictionary WHERE word_lower = ?`).run(lower);
}
function listBookDictionary(db) {
    return db
        .prepare(`SELECT word, kind, created_at AS createdAt
       FROM book_dictionary
       ORDER BY created_at DESC`)
        .all();
}
function addTokenVariantsToSet(rawPhrase, target) {
    const trimmed = rawPhrase.trim();
    if (!trimmed)
        return;
    target.add(trimmed.toLowerCase());
    const parts = trimmed.split(/[\s/—–-]+/);
    for (const part of parts) {
        const cleaned = part.replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ0-9]+|[^A-Za-zÀ-ÖØ-öø-ÿ0-9]+$/g, '');
        if (cleaned.length >= 2) {
            target.add(cleaned.toLowerCase());
        }
    }
}
/**
 * Collects all entity names, aliases, and per-book custom/ignored dictionary entries
 * so character names, places, and custom lore terms are excluded from spellcheck flags.
 */
function buildBookExclusionSet(db) {
    const excludedLower = new Set();
    const ignoredRules = new Set();
    const entityRows = db
        .prepare(`SELECT name FROM entities WHERE status != 'ignored'`)
        .all();
    for (const r of entityRows) {
        addTokenVariantsToSet(r.name, excludedLower);
    }
    const aliasRows = db
        .prepare(`SELECT alias FROM aliases`)
        .all();
    for (const r of aliasRows) {
        addTokenVariantsToSet(r.alias, excludedLower);
    }
    const dictRows = db
        .prepare(`SELECT word_lower, word, kind FROM book_dictionary`)
        .all();
    for (const r of dictRows) {
        if (r.kind === 'custom') {
            addTokenVariantsToSet(r.word, excludedLower);
        }
        else {
            excludedLower.add(r.word_lower);
            ignoredRules.add(r.word_lower);
        }
    }
    return { excludedLower, ignoredRules };
}
function isTokenCorrect(token, speller, excludedLower) {
    const lower = token.toLowerCase();
    if (excludedLower.has(lower))
        return true;
    // Strip possessive suffixes ('s, ’s, s', s’)
    const possMatch = token.match(/^(.+?)(?:['’]s|(?<=s)['’])$/i);
    if (possMatch && possMatch[1]) {
        const base = possMatch[1];
        if (excludedLower.has(base.toLowerCase()) || speller.correct(base)) {
            return true;
        }
    }
    if (speller.correct(token))
        return true;
    // Hyphenated compound: check full word first, then each component
    if (token.includes('-')) {
        const parts = token.split('-').filter(Boolean);
        if (parts.length > 1 &&
            parts.every((p) => p.length <= 1 ||
                excludedLower.has(p.toLowerCase()) ||
                speller.correct(p))) {
            return true;
        }
    }
    return false;
}
function checkParagraphSpelling(params) {
    const { db, paragraphId, paragraphIndex, text } = params;
    const locale = params.locale === 'en-GB' ? 'en-GB' : 'en-US';
    if (!text || !text.trim())
        return [];
    const speller = getHunspellSpeller(locale);
    const { excludedLower } = buildBookExclusionSet(db);
    // Mask URLs and emails so we never flag URL path segments
    const maskedSpans = [];
    const urlRe = /\b(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w-]+\.[\w.-]+/gi;
    let um;
    while ((um = urlRe.exec(text)) !== null) {
        maskedSpans.push({ start: um.index, end: um.index + um[0].length });
    }
    const wordRe = /\b[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’\-][A-Za-zÀ-ÖØ-öø-ÿ]+)*['’]?\b/g;
    const issues = [];
    let match;
    while ((match = wordRe.exec(text)) !== null) {
        const word = match[0];
        const offset = match.index;
        const length = word.length;
        if (length <= 1)
            continue;
        if (maskedSpans.some((s) => offset >= s.start && offset < s.end))
            continue;
        // Skip short all-caps acronyms / Roman numerals (e.g. HMS, NASA, IV)
        if (length <= 5 && /^[A-Z]+$/.test(word))
            continue;
        // Skip words with @mention prefix right before them (entity tag)
        if (offset > 0 && text[offset - 1] === '@')
            continue;
        if (isTokenCorrect(word, speller, excludedLower))
            continue;
        const possMatch = word.match(/^(.+?)(['’]s)$/i);
        const lookupWord = possMatch ? possMatch[1] : word;
        const suffix = possMatch ? possMatch[2] : '';
        const suggestions = speller
            .suggest(lookupWord)
            .slice(0, 5)
            .map((s) => `${s}${suffix}`);
        const primary = suggestions[0] || '';
        issues.push({
            id: `sp_${paragraphId}_${offset}_${word.toLowerCase()}`,
            paragraphId,
            paragraphIndex,
            word,
            offset,
            length,
            suggestion: primary,
            suggestions,
            rule: `Spelling (${locale})`,
            message: primary
                ? `Possible typo "${word}". Suggestion: ${primary}.`
                : `Unknown word "${word}".`,
            type: 'spelling',
        });
    }
    return issues;
}
