"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.zodToCleanJsonSchema = zodToCleanJsonSchema;
exports.stripThinkingBlocks = stripThinkingBlocks;
exports.createStreamThinkFilter = createStreamThinkFilter;
exports.repairAndParseJson = repairAndParseJson;
exports.generateValidatedJSON = generateValidatedJSON;
const zod_1 = require("zod");
const errors_1 = require("./errors");
function zodToCleanJsonSchema(schema) {
    const raw = zod_1.z.toJSONSchema(schema);
    const { $schema: _ignored, ...rest } = raw;
    return rest;
}
/**
 * Strips `<think>...</think>` and `<thought>...</thought>` blocks (including
 * unclosed leading/trailing thinking tags) so reasoning traces never pollute
 * JSON parsing or streamed chat answers.
 */
function stripThinkingBlocks(raw) {
    let out = raw
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<thought>[\s\S]*?<\/thought>/gi, '');
    // Handle unclosed `<think>` or `<thought>` tag
    const openTagMatch = out.match(/<(?:think|thought)>/i);
    if (openTagMatch && openTagMatch.index !== undefined) {
        const idx = openTagMatch.index;
        const before = out.slice(0, idx).trim();
        const after = out.slice(idx + openTagMatch[0].length);
        // If valid JSON precedes `<think>`, keep `before`; otherwise drop only the tag wrapper
        // and let candidate JSON extraction skip braces inside any reasoning prose.
        if (before && (before.startsWith('{') || before.startsWith('['))) {
            out = before;
        }
        else {
            // Remove any leading prose before the first JSON brace if an unclosed <think> appeared
            out = `${before}\n${after}`;
        }
    }
    return out.trim();
}
/**
 * Stateful filter for streaming chat chunks so `<think>...</think>` spans are
 * not emitted to UI token listeners.
 */
function createStreamThinkFilter() {
    let inThink = false;
    let buffer = '';
    const processBuffer = (final) => {
        let emitted = '';
        while (buffer.length > 0) {
            if (inThink) {
                const closeMatch = buffer.match(/<\/(?:think|thought)>/i);
                if (closeMatch && closeMatch.index !== undefined) {
                    buffer = buffer.slice(closeMatch.index + closeMatch[0].length);
                    inThink = false;
                    continue;
                }
                // Keep a small tail in case closing tag spans chunk boundaries
                if (!final && buffer.length > 16) {
                    buffer = buffer.slice(-16);
                }
                else if (final) {
                    buffer = '';
                }
                break;
            }
            else {
                const openMatch = buffer.match(/<(?:think|thought)>/i);
                if (openMatch && openMatch.index !== undefined) {
                    emitted += buffer.slice(0, openMatch.index);
                    buffer = buffer.slice(openMatch.index + openMatch[0].length);
                    inThink = true;
                    continue;
                }
                // Hold up to 10 trailing chars if '<' appears near the end (partial tag)
                const ltIdx = buffer.lastIndexOf('<');
                if (!final && ltIdx !== -1 && buffer.length - ltIdx < 10) {
                    emitted += buffer.slice(0, ltIdx);
                    buffer = buffer.slice(ltIdx);
                }
                else {
                    emitted += buffer;
                    buffer = '';
                }
                break;
            }
        }
        return emitted;
    };
    return {
        push: (token) => {
            buffer += token;
            return processBuffer(false);
        },
        flush: () => processBuffer(true),
    };
}
/**
 * Extracts all balanced top-level `{...}` or `[...]` blocks in `text`,
 * ignoring unbalanced or prose braces when possible.
 */
function extractAllBalancedJsonCandidates(text) {
    const candidates = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch !== '{' && ch !== '[') {
            i += 1;
            continue;
        }
        const openChar = ch;
        const closeChar = ch === '{' ? '}' : ']';
        let depth = 0;
        let inString = false;
        let escapeNext = false;
        let foundEnd = -1;
        for (let j = i; j < text.length; j++) {
            const c = text[j];
            if (escapeNext) {
                escapeNext = false;
                continue;
            }
            if (c === '\\' && inString) {
                escapeNext = true;
                continue;
            }
            if (c === '"') {
                inString = !inString;
                continue;
            }
            if (inString)
                continue;
            if (c === openChar)
                depth += 1;
            else if (c === closeChar) {
                depth -= 1;
                if (depth === 0) {
                    foundEnd = j;
                    break;
                }
            }
        }
        if (foundEnd !== -1) {
            candidates.push(text.slice(i, foundEnd + 1));
            i = foundEnd + 1;
        }
        else {
            i += 1;
        }
    }
    return candidates;
}
function repairCandidateString(raw) {
    return raw
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2018\u2019]/g, "'");
}
function repairAndParseJson(raw) {
    if (typeof raw !== 'string')
        return raw;
    let cleaned = stripThinkingBlocks(raw);
    // Strip markdown code fences
    cleaned = cleaned
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
    try {
        return JSON.parse(cleaned);
    }
    catch {
        // Attempt balanced extraction and trailing-comma repair across candidates
    }
    // Also strip fenced code blocks embedded in prose
    const unfenced = cleaned.replace(/```(?:json)?\s*([\s\S]*?)\s*```/gi, '$1');
    const candidates = extractAllBalancedJsonCandidates(unfenced);
    let lastParseErr;
    for (const cand of candidates) {
        try {
            return JSON.parse(cand);
        }
        catch {
            try {
                return JSON.parse(repairCandidateString(cand));
            }
            catch (err) {
                lastParseErr = err;
            }
        }
    }
    if (lastParseErr) {
        throw lastParseErr;
    }
    return JSON.parse(repairCandidateString(cleaned));
}
/**
 * Wraps structured LLM calls with schema generation, JSON repair, Zod validation,
 * one automatic retry on invalid output, timeout, and abort support.
 * Classified transport/model errors propagate so the caller can classify/pause/recover.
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
                err instanceof errors_1.ProviderClassifiedError ||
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
