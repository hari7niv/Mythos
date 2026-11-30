"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SCENE_TIME_CONFIDENCE_THRESHOLD = exports.SceneTimeClassificationSchema = void 0;
exports.classifySceneTime = classifySceneTime;
const zod_1 = require("zod");
exports.SceneTimeClassificationSchema = zod_1.z.object({
    mode: zod_1.z.enum(['present', 'flashback', 'flashforward', 'dream', 'unknown']),
    confidence: zod_1.z.number().min(0).max(1),
    evidence: zod_1.z.string().min(1),
    relative_hint: zod_1.z.string().nullable().optional(),
});
exports.SCENE_TIME_CONFIDENCE_THRESHOLD = 0.8;
async function classifySceneTime(params) {
    const text = params.paragraphText.trim();
    if (!text)
        return null;
    const result = await params.provider.generateJSON(exports.SceneTimeClassificationSchema, [
        {
            role: 'system',
            content: 'You are a read-only narrative timeline analyst. Classify whether the opening passage of a scene takes place in the present narrative flow, a flashback (earlier), a flashforward (later), or a dream/vision. Return JSON with {mode, confidence, evidence, relative_hint}. The evidence MUST be an exact verbatim substring copied from the paragraph.',
        },
        {
            role: 'user',
            content: `Classify the temporal mode of this opening scene paragraph:\n\n${text}`,
        },
    ], {
        model: params.model,
        temperature: 0.1,
        signal: params.signal,
    });
    if (!result)
        return null;
    // Rule: every extracted evidence quote must be verified as a substring of the source paragraph
    const evidenceClean = result.evidence.trim();
    if (!evidenceClean || !text.toLowerCase().includes(evidenceClean.toLowerCase())) {
        return null;
    }
    // Rule: never auto-apply, and only suggest above 0.8 confidence for non-present shifts
    if (result.confidence < exports.SCENE_TIME_CONFIDENCE_THRESHOLD ||
        result.mode === 'present' ||
        result.mode === 'unknown' ||
        result.mode === params.currentTimeMode) {
        return null;
    }
    return {
        bookId: params.bookId,
        sceneId: params.sceneId,
        mode: result.mode,
        confidence: result.confidence,
        evidence: evidenceClean,
        relativeHint: result.relative_hint ?? null,
    };
}
