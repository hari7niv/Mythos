"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.zodToCleanJsonSchema = zodToCleanJsonSchema;
exports.repairAndParseJson = repairAndParseJson;
exports.generateValidatedJSON = generateValidatedJSON;
const zod_1 = require("zod");
function zodToCleanJsonSchema(schema) {
    const raw = zod_1.z.toJSONSchema(schema);
    const { $schema: _ignored, ...rest } = raw;
    return rest;
}
function extractBalancedJson(text) {
    const startObj = text.indexOf('{');
    const startArr = text.indexOf('[');
    let start = -1;
    let openChar = '{';
    let closeChar = '}';
    if (startObj !== -1 && (startArr === -1 || startObj < startArr)) {
        start = startObj;
        openChar = '{';
        closeChar = '}';
    }
    else if (startArr !== -1) {
        start = startArr;
        openChar = '[';
        closeChar = ']';
    }
    if (start === -1)
        return null;
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (escapeNext) {
            escapeNext = false;
            continue;
        }
        if (ch === '\\' && inString) {
            escapeNext = true;
            continue;
        }
        if (ch === '"') {
            inString = !inString;
            continue;
        }
        if (inString)
            continue;
        if (ch === openChar)
            depth += 1;
        else if (ch === closeChar) {
            depth -= 1;
            if (depth === 0) {
                return text.slice(start, i + 1);
            }
        }
    }
    return text.slice(start);
}
function repairAndParseJson(raw) {
    if (typeof raw !== 'string')
        return raw;
    let cleaned = raw.trim();
    // Strip markdown code fences
    cleaned = cleaned
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
    try {
        return JSON.parse(cleaned);
    }
    catch {
        // Attempt balanced extraction and trailing-comma repair
    }
    const extracted = extractBalancedJson(cleaned) || cleaned;
    const repaired = extracted
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2018\u2019]/g, "'");
    return JSON.parse(repaired);
}
/**
 * Wraps structured LLM calls with schema generation, JSON repair, Zod validation,
 * one automatic retry on invalid output, timeout, and abort support.
 * If output remains invalid after retry, discards it and returns null.
 */
async function generateValidatedJSON(schema, messages, rawCall, opts) {
    const jsonSchema = zodToCleanJsonSchema(schema);
    let attemptMessages = [...messages];
    for (let attempt = 0; attempt < 2; attempt++) {
        if (opts?.signal?.aborted) {
            throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
        }
        let rawOutput;
        try {
            rawOutput = await rawCall(attemptMessages, jsonSchema, opts);
        }
        catch (err) {
            if (opts?.signal?.aborted ||
                (err instanceof Error &&
                    (err.name === 'AbortError' || err.name === 'LocalOnlyBlockedError'))) {
                throw err;
            }
            if (attempt === 1)
                return null;
            attemptMessages = [
                ...messages,
                {
                    role: 'user',
                    content: 'Your previous response failed. Return ONLY valid JSON matching the required schema.',
                },
            ];
            continue;
        }
        try {
            const parsed = repairAndParseJson(rawOutput);
            const checked = schema.safeParse(parsed);
            if (checked.success) {
                return checked.data;
            }
            if (attempt === 1) {
                return null;
            }
            const issues = checked.error.issues
                .slice(0, 4)
                .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
                .join('; ');
            attemptMessages = [
                ...messages,
                {
                    role: 'assistant',
                    content: typeof rawOutput === 'string'
                        ? rawOutput
                        : JSON.stringify(rawOutput ?? {}),
                },
                {
                    role: 'user',
                    content: `Your JSON did not match the schema (${issues}). Return ONLY corrected valid JSON matching the schema.`,
                },
            ];
        }
        catch (parseErr) {
            if (attempt === 1) {
                return null;
            }
            const msg = parseErr instanceof Error ? parseErr.message : 'Invalid JSON';
            attemptMessages = [
                ...messages,
                {
                    role: 'assistant',
                    content: typeof rawOutput === 'string'
                        ? rawOutput
                        : JSON.stringify(rawOutput ?? ''),
                },
                {
                    role: 'user',
                    content: `Invalid JSON (${msg}). Return ONLY valid JSON with no markdown or commentary.`,
                },
            ];
        }
    }
    return null;
}
