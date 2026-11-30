import { z } from 'zod';
import type { SceneTimeMode, SceneTimeSuggestion } from '../../../src/types/studio';
import type { LLMProvider } from '../providers/types';

export const SceneTimeClassificationSchema = z.object({
  mode: z.enum(['present', 'flashback', 'flashforward', 'dream', 'unknown']),
  confidence: z.number().min(0).max(1),
  evidence: z.string().min(1),
  relative_hint: z.string().nullable().optional(),
});

export type SceneTimeClassificationResult = z.infer<
  typeof SceneTimeClassificationSchema
>;

export const SCENE_TIME_CONFIDENCE_THRESHOLD = 0.8;

export async function classifySceneTime(params: {
  provider: LLMProvider;
  model?: string;
  bookId: string;
  sceneId: string;
  paragraphText: string;
  currentTimeMode?: SceneTimeMode;
  signal?: AbortSignal;
}): Promise<SceneTimeSuggestion | null> {
  const text = params.paragraphText.trim();
  if (!text) return null;

  const result = await params.provider.generateJSON(
    SceneTimeClassificationSchema,
    [
      {
        role: 'system',
        content:
          'You are a read-only narrative timeline analyst. Classify whether the opening passage of a scene takes place in the present narrative flow, a flashback (earlier), a flashforward (later), or a dream/vision. Return JSON with {mode, confidence, evidence, relative_hint}. The evidence MUST be an exact verbatim substring copied from the paragraph.',
      },
      {
        role: 'user',
        content: `Classify the temporal mode of this opening scene paragraph:\n\n${text}`,
      },
    ],
    {
      model: params.model,
      temperature: 0.1,
      signal: params.signal,
    }
  );

  if (!result) return null;

  // Rule: every extracted evidence quote must be verified as a substring of the source paragraph
  const evidenceClean = result.evidence.trim();
  if (!evidenceClean || !text.toLowerCase().includes(evidenceClean.toLowerCase())) {
    return null;
  }

  // Rule: never auto-apply, and only suggest above 0.8 confidence for non-present shifts
  if (
    result.confidence < SCENE_TIME_CONFIDENCE_THRESHOLD ||
    result.mode === 'present' ||
    result.mode === 'unknown' ||
    result.mode === params.currentTimeMode
  ) {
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
