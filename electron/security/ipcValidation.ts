import path from 'path';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';

export const DEFAULT_MAX_IPC_BYTES = 512 * 1024; // 512 KiB for control/query calls
export const LARGE_MAX_IPC_BYTES = 32 * 1024 * 1024; // 32 MiB for full-book saves/imports

const LARGE_PAYLOAD_CHANNELS = new Set<string>([
  'library:saveBook',
  'library:parseManuscriptText',
  'library:commitImportedBook',
  'project:saveScene',
  'jobs:syncParagraphs',
]);

export type IpcSecurityErrorCode =
  | 'UNKNOWN_CHANNEL'
  | 'UNAUTHORIZED_SENDER'
  | 'OVERSIZED_PAYLOAD'
  | 'INVALID_PAYLOAD';

export class IpcSecurityError extends Error {
  readonly code: IpcSecurityErrorCode;

  constructor(code: IpcSecurityErrorCode, message: string) {
    super(message);
    this.name = 'IpcSecurityError';
    this.code = code;
  }
}

export function maxBytesForChannel(channel: string): number {
  return LARGE_PAYLOAD_CHANNELS.has(channel)
    ? LARGE_MAX_IPC_BYTES
    : DEFAULT_MAX_IPC_BYTES;
}

export function measurePayloadBytes(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0
): number {
  if (depth > 64) {
    throw new IpcSecurityError(
      'OVERSIZED_PAYLOAD',
      'IPC payload exceeded maximum nesting depth.'
    );
  }
  if (value === null || value === undefined) return 4;
  const t = typeof value;
  if (t === 'boolean') return 4;
  if (t === 'number') return 8;
  if (t === 'string') return Buffer.byteLength(value as string, 'utf8') + 2;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return value.byteLength;
  }
  if (ArrayBuffer.isView(value)) {
    return value.byteLength;
  }
  if (value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  if (t === 'object') {
    const obj = value as object;
    if (seen.has(obj)) {
      throw new IpcSecurityError(
        'INVALID_PAYLOAD',
        'Circular reference in IPC payload.'
      );
    }
    seen.add(obj);
    let total = 2;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        total += measurePayloadBytes(item, seen, depth + 1) + 1;
        if (total > LARGE_MAX_IPC_BYTES + 1024) return total;
      }
      return total;
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      total += Buffer.byteLength(k, 'utf8') + 4;
      total += measurePayloadBytes(v, seen, depth + 1);
      if (total > LARGE_MAX_IPC_BYTES + 1024) return total;
    }
    return total;
  }
  return 0;
}

const IdSchema = z.string().trim().min(1).max(200);
const ShortStringSchema = z.string().trim().min(1).max(500);
const OptionalShortStringSchema = z.string().max(500).optional();
const CoverVariantSchema = z.enum(['slate', 'stone', 'sage', 'ink', 'umber']);
const ExportFormatSchema = z.enum(['markdown', 'json', 'docx', 'mythos']);
const ModelRoleSchema = z.enum([
  'extraction',
  'verification',
  'askStory',
  'embeddings',
]);
const SceneTimeModeSchema = z.enum([
  'present',
  'flashback',
  'flashforward',
  'dream',
  'vision',
]);
const AttributeKindSchema = z.enum(['trait', 'state', 'mutable']);
const AttributeCardinalitySchema = z.enum(['single', 'multi']);

const SceneItemSchema = z.object({
  id: IdSchema,
  parentId: z.string().max(200),
  type: z.literal('scene'),
  title: z.string().max(400),
  chapterNumber: z.number().int().min(0).max(10000),
  sequenceIndex: z.number().int().min(0).max(50000),
  storyTime: z.number().finite().optional(),
  timeMode: SceneTimeModeSchema.optional(),
  povCharacterId: z.string().max(200),
  dateline: z.string().max(400),
  epigraph: z.string().max(4000).optional(),
  beatSummary: z.string().max(4000),
  locationId: z.string().max(200),
  castIds: z.array(z.string().max(200)).max(2000),
  contentHtml: z.string(),
  wordCount: z.number().int().min(0).max(5_000_000),
  spellingIssues: z.array(z.record(z.string(), z.unknown())).max(10000),
});

const TypographySettingsSchema = z.object({
  fontFamily: z.enum([
    'newsreader',
    'literata',
    'lora',
    'merriweather',
    'source-serif',
    'inter',
    'jetbrains-mono',
    'system',
  ]),
  fontSize: z.number().finite().min(10).max(48),
  lineHeight: z.number().finite().min(1).max(3),
  paragraphSpacing: z.number().finite().min(0).max(5),
  textAlign: z.enum(['left', 'justify']),
  firstLineIndent: z.boolean(),
  editorWidth: z.enum(['narrow', 'medium', 'wide']),
});

const GlobalSettingsSchema = z.object({
  theme: z.enum(['paper', 'matte', 'sepia']),
  typography: TypographySettingsSchema,
  contradictionThreshold: z.number().finite().min(0).max(1).optional(),
  spellGrammar: z
    .object({
      dictionaryLocale: z.enum(['en-US', 'en-GB']),
      languageToolEnabled: z.boolean(),
      allowFragmentsInFiction: z.boolean(),
      languageToolJarPath: z.string().max(1024).optional(),
    })
    .optional(),
  analysisMode: z.enum(['live', 'on-chapter-save']).optional(),
});

const BookRecordSchema = z
  .object({
    id: IdSchema,
    bookTitle: z.string().max(400),
    authorName: z.string().max(400),
    totalChapters: z.number().int().min(0).max(10000),
    binder: z.array(z.unknown()),
    scenes: z.record(z.string(), SceneItemSchema),
  })
  .passthrough();

const ProviderConfigInputSchema = z.object({
  id: z.string().max(200).optional(),
  name: z.string().trim().min(1).max(200),
  type: z.enum(['ollama', 'openai-compatible', 'anthropic']),
  baseUrl: z.string().trim().url().max(1000),
  apiKey: z.string().max(4096).optional(),
  clearApiKey: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const RoleAssignmentSchema = z.object({
  providerId: z.string().max(200),
  model: z.string().max(300),
  contextLength: z.number().int().min(512).max(2_000_000).optional(),
  maxOutputTokens: z.number().int().min(64).max(128_000).optional(),
  temperature: z.number().finite().min(0).max(2).optional(),
  requestTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
  coldStartTimeoutMs: z.number().int().min(5000).max(900_000).optional(),
  minTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
  maxTimeoutMs: z.number().int().min(2000).max(900_000).optional(),
  structuredOutputMode: z
    .enum(['auto', 'strict-schema', 'prompt-only'])
    .optional(),
  keepAlive: z.string().max(64).optional(),
});

const AttributeDefinitionSchema = z.object({
  key: IdSchema,
  label: z.string().trim().min(1).max(200),
  kind: AttributeKindSchema,
  cardinality: AttributeCardinalitySchema,
  terminalValues: z.array(z.string().max(120)).max(50).optional(),
  synonyms: z.record(z.string(), z.string().max(200)),
  aliases: z.array(z.string().max(200)).max(100).optional(),
});

const AttributeRegistryConfigSchema = z.object({
  version: z.number().int().min(1).max(1000),
  attributes: z.array(AttributeDefinitionSchema).max(500),
});

export const IPC_CHANNEL_SCHEMAS = {
  'window:minimize': z.tuple([]),
  'window:maximize': z.tuple([]),
  'window:close': z.tuple([]),
  'window:isMaximized': z.tuple([]),
  'window:getPlatform': z.tuple([]),

  'library:listBooks': z.tuple([]),
  'library:createBook': z.tuple([
    z.object({
      title: z.string().trim().min(1).max(300),
      author: z.string().trim().max(300),
      genre: z.string().max(200).optional(),
      coverVariant: CoverVariantSchema.optional(),
    }),
  ]),
  'library:loadBook': z.tuple([IdSchema]),
  'library:saveBook': z.tuple([BookRecordSchema]),
  'library:deleteBook': z.tuple([IdSchema]),
  'library:duplicateBook': z.tuple([IdSchema]),
  'library:seedSampleBook': z.tuple([]),
  'library:getSettings': z.tuple([]),
  'library:saveSettings': z.tuple([GlobalSettingsSchema]),
  'library:exportBook': z.tuple([IdSchema, ExportFormatSchema]),
  'library:checkBookIntegrity': z.tuple([IdSchema]),
  'library:listBackups': z.tuple([IdSchema]),
  'library:createBackup': z.tuple([IdSchema]),
  'library:restoreBackup': z.tuple([IdSchema, z.string().trim().min(1).max(300)]),
  'library:pickAndImportBookPackage': z.tuple([]),
  'library:pickAndParseManuscript': z.union([
    z.tuple([]),
    z.tuple([z.object({ jobId: z.string().max(120).optional() }).optional()]),
  ]),
  'library:parseManuscriptText': z.tuple([
    z.object({
      kind: z.enum(['md', 'txt', 'paste']),
      title: z.string().max(300).optional(),
      text: z.string().min(1),
      jobId: z.string().max(120).optional(),
    }),
  ]),
  'library:commitImportedBook': z.union([
    z.tuple([
      z.object({
        title: z.string().trim().min(1).max(300),
        author: z.string().trim().max(300),
        genre: z.string().max(200).optional(),
        coverVariant: CoverVariantSchema.optional(),
        chapters: z
          .array(
            z.object({
              title: z.string().max(300),
              chapterNumber: z.number().int().min(1),
              scenes: z
                .array(
                  z.object({
                    title: z.string().max(300),
                    contentHtml: z.string(),
                  })
                )
                .min(1),
            })
          )
          .min(1),
      }),
    ]),
    z.tuple([
      z.object({
        title: z.string().trim().min(1).max(300),
        author: z.string().trim().max(300),
        genre: z.string().max(200).optional(),
        coverVariant: CoverVariantSchema.optional(),
        chapters: z
          .array(
            z.object({
              title: z.string().max(300),
              chapterNumber: z.number().int().min(1),
              scenes: z
                .array(
                  z.object({
                    title: z.string().max(300),
                    contentHtml: z.string(),
                  })
                )
                .min(1),
            })
          )
          .min(1),
      }),
      z.string().max(120).optional(),
    ]),
  ]),

  'project:load': z.tuple([]),
  'project:saveScene': z.tuple([SceneItemSchema]),

  'models:getSettings': z.tuple([]),
  'models:saveProvider': z.tuple([ProviderConfigInputSchema]),
  'models:deleteProvider': z.tuple([IdSchema]),
  'models:setLocalOnly': z.tuple([z.boolean()]),
  'models:setBlockAllNetwork': z.tuple([z.boolean()]),
  'models:getPrivacyReport': z.tuple([]),
  'models:setTrustedLanHosts': z.tuple([
    z.array(z.string().trim().min(1).max(255)).max(100),
  ]),
  'models:setOnboardingCompleted': z.tuple([z.boolean()]),
  'models:assignRole': z.tuple([ModelRoleSchema, RoleAssignmentSchema]),
  'models:listModels': z.tuple([IdSchema]),
  'models:testConnection': z.tuple([IdSchema]),
  'models:testRole': z.tuple([ModelRoleSchema]),
  'models:detectLocalProviders': z.tuple([]),
  'models:testSampleExtraction': z.tuple([IdSchema, ShortStringSchema]),
  'models:checkActiveHealth': z.tuple([]),
  'models:pullOllamaModel': z.tuple([IdSchema, ShortStringSchema]),
  'models:warmupExtraction': z.union([
    z.tuple([]),
    z.tuple([z.object({ force: z.boolean().optional() }).optional()]),
  ]),
  'models:bypassWarmup': z.tuple([]),
  'models:getWarmupStatus': z.tuple([]),

  'jobs:syncParagraphs': z.tuple([
    z.object({
      bookId: IdSchema,
      sceneId: IdSchema,
      activePid: z.string().max(200).nullable().optional(),
      paragraphs: z
        .array(
          z.object({
            pid: IdSchema,
            idx: z.number().int().min(0).max(500_000),
            text: z.string(),
          })
        )
        .max(50_000),
    }),
  ]),
  'jobs:rescanChapter': z.tuple([IdSchema, z.number().int().min(0).max(10000)]),
  'jobs:rescanBook': z.tuple([IdSchema]),
  'jobs:retryJob': z.tuple([IdSchema, IdSchema]),
  'jobs:retryAllFailed': z.tuple([IdSchema]),
  'jobs:pauseQueue': z.tuple([IdSchema]),
  'jobs:resumeQueue': z.tuple([IdSchema]),
  'jobs:clearCompleted': z.tuple([IdSchema]),
  'jobs:reduceContextAndResume': z.tuple([IdSchema]),
  'jobs:rebuildAnalysis': z.tuple([IdSchema]),
  'jobs:cancelRebuildAnalysis': z.tuple([IdSchema]),
  'jobs:resumeRebuildAnalysis': z.tuple([IdSchema]),
  'jobs:getRebuildProgress': z.tuple([IdSchema]),
  'jobs:getBookScanEstimate': z.tuple([IdSchema]),
  'jobs:startBookScan': z.union([
    z.tuple([IdSchema, z.enum(['quick', 'full'])]),
    z.tuple([
      IdSchema,
      z.enum(['quick', 'full']),
      z
        .object({
          reviewEntitiesBeforeChecks: z.boolean().optional(),
        })
        .optional(),
    ]),
  ]),
  'jobs:pauseBookScan': z.tuple([IdSchema]),
  'jobs:resumeBookScan': z.tuple([IdSchema]),
  'jobs:cancelBookScan': z.tuple([IdSchema]),
  'jobs:getBookScanProgress': z.tuple([IdSchema]),
  'jobs:finishEntityReview': z.tuple([IdSchema]),
  'jobs:getStatus': z.tuple([IdSchema]),
  'jobs:flushChapterSummary': z.tuple([
    IdSchema,
    z.number().int().min(0).max(10000),
  ]),

  'storyTime:placeScene': z.union([
    z.tuple([IdSchema, IdSchema, SceneTimeModeSchema]),
    z.tuple([
      IdSchema,
      IdSchema,
      SceneTimeModeSchema,
      z
        .object({
          position: z.enum(['before', 'after']),
          anchorSceneId: IdSchema,
        })
        .optional(),
    ]),
  ]),
  'storyTime:getOrder': z.tuple([IdSchema]),
  'storyTime:getStateAt': z.tuple([IdSchema, IdSchema, z.number().finite()]),

  'entities:getSuggested': z.tuple([IdSchema]),
  'entities:getReviewBundle': z.tuple([IdSchema]),
  'entities:bulkResolveSuggested': z.tuple([
    IdSchema,
    z.object({
      confirmIds: z.array(IdSchema).max(5000).optional(),
      mergePairs: z
        .array(
          z.object({
            suggestedId: IdSchema,
            targetEntityId: IdSchema,
          })
        )
        .max(5000)
        .optional(),
      ignoreIds: z.array(IdSchema).max(5000).optional(),
    }),
  ]),
  'entities:confirmSuggested': z.tuple([IdSchema, IdSchema]),
  'entities:mergeSuggested': z.tuple([IdSchema, IdSchema, IdSchema]),
  'entities:ignoreSuggested': z.tuple([IdSchema, IdSchema]),

  'facts:getRegistry': z.tuple([]),
  'facts:saveRegistry': z.tuple([AttributeRegistryConfigSchema]),
  'facts:resetRegistry': z.tuple([]),
  'facts:getStateAt': z.tuple([IdSchema, IdSchema, z.number().finite()]),
  'facts:getEntityDossier': z.tuple([IdSchema, IdSchema, z.number().finite()]),
  'facts:upsertFact': z.tuple([
    IdSchema,
    z.object({
      entityId: IdSchema,
      attribute: ShortStringSchema,
      value: ShortStringSchema,
      certainty: z.enum(['stated', 'implied', 'claim', 'belief']).optional(),
      claimedBy: z.string().max(200).nullable().optional(),
      storyTime: z.number().finite(),
      scope: z.enum(['permanent', 'current', 'past']).optional(),
      evidence: z.string().max(2000),
      paragraphId: z.string().max(200).nullable().optional(),
    }),
  ]),

  'canon:getIssues': z.tuple([IdSchema]),
  'canon:getPrecisionFeedback': z.tuple([IdSchema]),
  'canon:updateState': z.tuple([
    z.object({
      bookId: IdSchema.optional(),
      entityId: IdSchema,
      attribute: ShortStringSchema,
      newValue: ShortStringSchema,
      fromChapter: z.number().int().min(0).max(10000),
      sceneId: IdSchema,
      paragraphIndex: z.number().int().min(0).max(500_000),
    }),
  ]),
  'canon:resolveConflict': z.tuple([
    z.object({
      bookId: IdSchema.optional(),
      conflictId: IdSchema,
      resolution: z.enum([
        'update-canon',
        'fix-text',
        'disguise',
        'flashback',
        'unreliable_narrator',
        'ignore',
        'dismiss-maybe',
      ]),
    }),
  ]),
  'series:list': z.tuple([]),
  'series:create': z.tuple([
    z.object({
      name: z.string().trim().min(1).max(200),
      description: z.string().max(2000).optional(),
      bookIds: z.array(IdSchema).max(500).optional(),
    }),
  ]),
  'series:update': z.tuple([
    IdSchema,
    z.object({
      name: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).optional(),
      bookIds: z.array(IdSchema).max(500).optional(),
    }),
  ]),
  'series:delete': z.tuple([IdSchema]),
  'series:assignBook': z.union([
    z.tuple([IdSchema, z.union([IdSchema, z.null()])]),
    z.tuple([
      IdSchema,
      z.union([IdSchema, z.null()]),
      z.number().int().min(1).max(500).optional(),
    ]),
  ]),
  'series:getSharedCanon': z.tuple([IdSchema]),

  'timeline:queryEvents': z.tuple([
    IdSchema,
    z.object({
      characterIds: z.array(IdSchema).max(500).optional(),
      matchMode: z.enum(['any', 'all']).optional(),
      chapterFrom: z.number().int().min(0).max(10000).optional(),
      chapterTo: z.number().int().min(0).max(10000).optional(),
      locationId: z.string().max(200).optional(),
      povOnly: z.boolean().optional(),
      hideNonMatching: z.boolean().optional(),
      orderMode: z.enum(['story', 'reading']).optional(),
    }),
  ]),
  'timeline:addManualEvent': z.tuple([
    IdSchema,
    z.object({
      chapterNumber: z.number().int().min(0).max(10000),
      title: ShortStringSchema,
      summary: z.string().max(4000),
      track: z.string().max(200).optional(),
      sceneId: z.string().max(200).optional(),
      locationId: z.string().max(200).nullable().optional(),
      participantIds: z.array(IdSchema).max(200).optional(),
    }),
  ]),
  'timeline:updateEvent': z.tuple([
    IdSchema,
    IdSchema,
    z.object({
      chapterNumber: z.number().int().min(0).max(10000).optional(),
      title: z.string().max(500).optional(),
      summary: z.string().max(4000).optional(),
      track: z.string().max(200).optional(),
      sceneId: z.string().max(200).nullable().optional(),
      locationId: z.string().max(200).nullable().optional(),
      participantIds: z.array(IdSchema).max(200).optional(),
    }),
  ]),
  'timeline:reorderEvents': z.union([
    z.tuple([IdSchema, IdSchema, IdSchema]),
    z.tuple([
      IdSchema,
      IdSchema,
      IdSchema,
      z.enum(['story', 'reading']).optional(),
    ]),
  ]),

  'graph:getDerived': z.tuple([IdSchema, z.number().finite()]),

  'ai:askLore': z.tuple([
    z.string().trim().min(1).max(8000),
    z.object({
      bookId: IdSchema.optional(),
      maxChapter: z.number().int().min(0).max(10000),
      activeSceneId: z.string().max(200).optional(),
      castIds: z.array(IdSchema).max(500).optional(),
      characterId: z.string().max(200).optional(),
      queryId: z.string().max(200).optional(),
    }),
  ]),

  'writing:getSceneIssues': z.tuple([IdSchema, IdSchema]),
  'writing:addToDictionary': z.tuple([IdSchema, ShortStringSchema]),
  'writing:ignoreIssue': z.union([
    z.tuple([IdSchema, IdSchema, IdSchema, z.string().max(500)]),
    z.tuple([
      IdSchema,
      IdSchema,
      IdSchema,
      z.string().max(500),
      OptionalShortStringSchema,
    ]),
  ]),
  'writing:recheckScene': z.tuple([IdSchema, IdSchema]),
  'writing:getBookDictionary': z.tuple([IdSchema]),
  'writing:removeFromDictionary': z.tuple([IdSchema, ShortStringSchema]),
  'writing:getLanguageToolStatus': z.tuple([]),
  'diagnostics:getReport': z.union([
    z.tuple([]),
    z.tuple([z.union([IdSchema, z.null()]).optional()]),
  ]),
} as const;

export type KnownIpcChannel = keyof typeof IPC_CHANNEL_SCHEMAS;

export function isKnownIpcChannel(channel: string): channel is KnownIpcChannel {
  return Object.prototype.hasOwnProperty.call(IPC_CHANNEL_SCHEMAS, channel);
}

export function isAuthorizedIpcSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  mainWindow: BrowserWindow | null,
  expected: { isDev: boolean; devServerUrl?: string; appHtmlPath?: string }
): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;

  const frame = event.senderFrame;
  if (!frame || frame !== mainWindow.webContents.mainFrame) {
    return false;
  }

  const frameUrl = frame.url || '';
  if (!frameUrl) return false;

  try {
    const parsed = new URL(frameUrl);
    if (expected.isDev && expected.devServerUrl) {
      const devParsed = new URL(expected.devServerUrl);
      return parsed.origin.toLowerCase() === devParsed.origin.toLowerCase();
    }
    if (parsed.protocol !== 'file:') return false;
    if (expected.appHtmlPath) {
      let decoded = decodeURIComponent(parsed.pathname);
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      return path.resolve(decoded) === path.resolve(expected.appHtmlPath);
    }
    return true;
  } catch {
    return false;
  }
}

export function validateIpcInvocation<C extends string>(
  channel: C,
  args: unknown[],
  senderAuthorized: boolean
): unknown[] {
  if (!isKnownIpcChannel(channel)) {
    throw new IpcSecurityError(
      'UNKNOWN_CHANNEL',
      `Rejected unknown IPC channel "${channel}".`
    );
  }

  if (!senderAuthorized) {
    throw new IpcSecurityError(
      'UNAUTHORIZED_SENDER',
      `Rejected IPC channel "${channel}" from unauthorized sender frame.`
    );
  }

  const limit = maxBytesForChannel(channel);
  const payloadBytes = measurePayloadBytes(args);
  if (payloadBytes > limit) {
    throw new IpcSecurityError(
      'OVERSIZED_PAYLOAD',
      `IPC payload for "${channel}" exceeded limit (${limit} bytes).`
    );
  }

  const schema = IPC_CHANNEL_SCHEMAS[channel];
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const issuePath = firstIssue?.path?.length
      ? firstIssue.path.join('.')
      : 'args';
    // Never include raw input text in error messages (no manuscript leakage)
    throw new IpcSecurityError(
      'INVALID_PAYLOAD',
      `Invalid IPC arguments for "${channel}" at "${issuePath}": ${
        firstIssue?.message || 'validation failed'
      }.`
    );
  }

  return parsed.data as unknown[];
}
