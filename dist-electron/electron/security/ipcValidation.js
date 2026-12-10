"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.IPC_CHANNEL_SCHEMAS = exports.IpcSecurityError = exports.LARGE_MAX_IPC_BYTES = exports.DEFAULT_MAX_IPC_BYTES = void 0;
exports.maxBytesForChannel = maxBytesForChannel;
exports.measurePayloadBytes = measurePayloadBytes;
exports.isKnownIpcChannel = isKnownIpcChannel;
exports.isAuthorizedIpcSender = isAuthorizedIpcSender;
exports.validateIpcInvocation = validateIpcInvocation;
const path_1 = __importDefault(require("path"));
const zod_1 = require("zod");
exports.DEFAULT_MAX_IPC_BYTES = 512 * 1024; // 512 KiB for control/query calls
exports.LARGE_MAX_IPC_BYTES = 32 * 1024 * 1024; // 32 MiB for full-book saves/imports
const LARGE_PAYLOAD_CHANNELS = new Set([
    'library:saveBook',
    'library:parseManuscriptText',
    'library:commitImportedBook',
    'project:saveScene',
    'jobs:syncParagraphs',
]);
class IpcSecurityError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'IpcSecurityError';
        this.code = code;
    }
}
exports.IpcSecurityError = IpcSecurityError;
function maxBytesForChannel(channel) {
    return LARGE_PAYLOAD_CHANNELS.has(channel)
        ? exports.LARGE_MAX_IPC_BYTES
        : exports.DEFAULT_MAX_IPC_BYTES;
}
function measurePayloadBytes(value, seen = new WeakSet(), depth = 0) {
    if (depth > 64) {
        throw new IpcSecurityError('OVERSIZED_PAYLOAD', 'IPC payload exceeded maximum nesting depth.');
    }
    if (value === null || value === undefined)
        return 4;
    const t = typeof value;
    if (t === 'boolean')
        return 4;
    if (t === 'number')
        return 8;
    if (t === 'string')
        return Buffer.byteLength(value, 'utf8') + 2;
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
        const obj = value;
        if (seen.has(obj)) {
            throw new IpcSecurityError('INVALID_PAYLOAD', 'Circular reference in IPC payload.');
        }
        seen.add(obj);
        let total = 2;
        if (Array.isArray(obj)) {
            for (const item of obj) {
                total += measurePayloadBytes(item, seen, depth + 1) + 1;
                if (total > exports.LARGE_MAX_IPC_BYTES + 1024)
                    return total;
            }
            return total;
        }
        for (const [k, v] of Object.entries(obj)) {
            total += Buffer.byteLength(k, 'utf8') + 4;
            total += measurePayloadBytes(v, seen, depth + 1);
            if (total > exports.LARGE_MAX_IPC_BYTES + 1024)
                return total;
        }
        return total;
    }
    return 0;
}
const IdSchema = zod_1.z.string().trim().min(1).max(200);
const ShortStringSchema = zod_1.z.string().trim().min(1).max(500);
const OptionalShortStringSchema = zod_1.z.string().max(500).optional();
const CoverVariantSchema = zod_1.z.enum(['slate', 'stone', 'sage', 'ink', 'umber']);
const ExportFormatSchema = zod_1.z.enum(['markdown', 'json', 'docx', 'mythos']);
const ModelRoleSchema = zod_1.z.enum([
    'extraction',
    'verification',
    'askStory',
    'embeddings',
]);
const SceneTimeModeSchema = zod_1.z.enum([
    'present',
    'flashback',
    'flashforward',
    'dream',
    'vision',
]);
const AttributeKindSchema = zod_1.z.enum(['trait', 'state', 'mutable']);
const AttributeCardinalitySchema = zod_1.z.enum(['single', 'multi']);
const SceneItemSchema = zod_1.z.object({
    id: IdSchema,
    parentId: zod_1.z.string().max(200),
    type: zod_1.z.literal('scene'),
    title: zod_1.z.string().max(400),
    chapterNumber: zod_1.z.number().int().min(0).max(10000),
    sequenceIndex: zod_1.z.number().int().min(0).max(50000),
    storyTime: zod_1.z.number().finite().optional(),
    timeMode: SceneTimeModeSchema.optional(),
    povCharacterId: zod_1.z.string().max(200),
    dateline: zod_1.z.string().max(400),
    epigraph: zod_1.z.string().max(4000).optional(),
    beatSummary: zod_1.z.string().max(4000),
    locationId: zod_1.z.string().max(200),
    castIds: zod_1.z.array(zod_1.z.string().max(200)).max(2000),
    contentHtml: zod_1.z.string(),
    wordCount: zod_1.z.number().int().min(0).max(5_000_000),
    spellingIssues: zod_1.z.array(zod_1.z.record(zod_1.z.string(), zod_1.z.unknown())).max(10000),
});
const TypographySettingsSchema = zod_1.z.object({
    fontFamily: zod_1.z.enum([
        'newsreader',
        'literata',
        'lora',
        'merriweather',
        'source-serif',
        'inter',
        'jetbrains-mono',
        'system',
    ]),
    fontSize: zod_1.z.number().finite().min(10).max(48),
    lineHeight: zod_1.z.number().finite().min(1).max(3),
    paragraphSpacing: zod_1.z.number().finite().min(0).max(5),
    textAlign: zod_1.z.enum(['left', 'justify']),
    firstLineIndent: zod_1.z.boolean(),
    editorWidth: zod_1.z.enum(['narrow', 'medium', 'wide']),
});
const GlobalSettingsSchema = zod_1.z.object({
    theme: zod_1.z.enum(['paper', 'matte', 'sepia']),
    typography: TypographySettingsSchema,
    contradictionThreshold: zod_1.z.number().finite().min(0).max(1).optional(),
    spellGrammar: zod_1.z
        .object({
        dictionaryLocale: zod_1.z.enum(['en-US', 'en-GB']),
        languageToolEnabled: zod_1.z.boolean(),
        allowFragmentsInFiction: zod_1.z.boolean(),
        languageToolJarPath: zod_1.z.string().max(1024).optional(),
    })
        .optional(),
    analysisMode: zod_1.z.enum(['live', 'on-chapter-save']).optional(),
});
const BookRecordSchema = zod_1.z
    .object({
    id: IdSchema,
    bookTitle: zod_1.z.string().max(400),
    authorName: zod_1.z.string().max(400),
    totalChapters: zod_1.z.number().int().min(0).max(10000),
    binder: zod_1.z.array(zod_1.z.unknown()),
    scenes: zod_1.z.record(zod_1.z.string(), SceneItemSchema),
})
    .passthrough();
const ProviderConfigInputSchema = zod_1.z.object({
    id: zod_1.z.string().max(200).optional(),
    name: zod_1.z.string().trim().min(1).max(200),
    type: zod_1.z.enum(['ollama', 'openai-compatible', 'anthropic']),
    baseUrl: zod_1.z.string().trim().url().max(1000),
    apiKey: zod_1.z.string().max(4096).optional(),
    clearApiKey: zod_1.z.boolean().optional(),
    enabled: zod_1.z.boolean().optional(),
});
const RoleAssignmentSchema = zod_1.z.object({
    providerId: zod_1.z.string().max(200),
    model: zod_1.z.string().max(300),
    contextLength: zod_1.z.number().int().min(512).max(2_000_000).optional(),
    maxOutputTokens: zod_1.z.number().int().min(64).max(128_000).optional(),
    temperature: zod_1.z.number().finite().min(0).max(2).optional(),
    requestTimeoutMs: zod_1.z.number().int().min(1000).max(600_000).optional(),
    coldStartTimeoutMs: zod_1.z.number().int().min(5000).max(900_000).optional(),
    minTimeoutMs: zod_1.z.number().int().min(1000).max(600_000).optional(),
    maxTimeoutMs: zod_1.z.number().int().min(2000).max(900_000).optional(),
    structuredOutputMode: zod_1.z
        .enum(['auto', 'strict-schema', 'prompt-only'])
        .optional(),
    keepAlive: zod_1.z.string().max(64).optional(),
});
const AttributeDefinitionSchema = zod_1.z.object({
    key: IdSchema,
    label: zod_1.z.string().trim().min(1).max(200),
    kind: AttributeKindSchema,
    cardinality: AttributeCardinalitySchema,
    terminalValues: zod_1.z.array(zod_1.z.string().max(120)).max(50).optional(),
    synonyms: zod_1.z.record(zod_1.z.string(), zod_1.z.string().max(200)),
    aliases: zod_1.z.array(zod_1.z.string().max(200)).max(100).optional(),
});
const AttributeRegistryConfigSchema = zod_1.z.object({
    version: zod_1.z.number().int().min(1).max(1000),
    attributes: zod_1.z.array(AttributeDefinitionSchema).max(500),
});
exports.IPC_CHANNEL_SCHEMAS = {
    'window:minimize': zod_1.z.tuple([]),
    'window:maximize': zod_1.z.tuple([]),
    'window:close': zod_1.z.tuple([]),
    'window:isMaximized': zod_1.z.tuple([]),
    'window:getPlatform': zod_1.z.tuple([]),
    'library:listBooks': zod_1.z.tuple([]),
    'library:createBook': zod_1.z.tuple([
        zod_1.z.object({
            title: zod_1.z.string().trim().min(1).max(300),
            author: zod_1.z.string().trim().max(300),
            genre: zod_1.z.string().max(200).optional(),
            coverVariant: CoverVariantSchema.optional(),
        }),
    ]),
    'library:loadBook': zod_1.z.tuple([IdSchema]),
    'library:saveBook': zod_1.z.tuple([BookRecordSchema]),
    'library:deleteBook': zod_1.z.tuple([IdSchema]),
    'library:duplicateBook': zod_1.z.tuple([IdSchema]),
    'library:seedSampleBook': zod_1.z.tuple([]),
    'library:getSettings': zod_1.z.tuple([]),
    'library:saveSettings': zod_1.z.tuple([GlobalSettingsSchema]),
    'library:exportBook': zod_1.z.tuple([IdSchema, ExportFormatSchema]),
    'library:checkBookIntegrity': zod_1.z.tuple([IdSchema]),
    'library:listBackups': zod_1.z.tuple([IdSchema]),
    'library:createBackup': zod_1.z.tuple([IdSchema]),
    'library:restoreBackup': zod_1.z.tuple([IdSchema, zod_1.z.string().trim().min(1).max(300)]),
    'library:pickAndImportBookPackage': zod_1.z.tuple([]),
    'library:pickAndParseManuscript': zod_1.z.union([
        zod_1.z.tuple([]),
        zod_1.z.tuple([zod_1.z.object({ jobId: zod_1.z.string().max(120).optional() }).optional()]),
    ]),
    'library:parseManuscriptText': zod_1.z.tuple([
        zod_1.z.object({
            kind: zod_1.z.enum(['md', 'txt', 'paste']),
            title: zod_1.z.string().max(300).optional(),
            text: zod_1.z.string().min(1),
            jobId: zod_1.z.string().max(120).optional(),
        }),
    ]),
    'library:commitImportedBook': zod_1.z.union([
        zod_1.z.tuple([
            zod_1.z.object({
                title: zod_1.z.string().trim().min(1).max(300),
                author: zod_1.z.string().trim().max(300),
                genre: zod_1.z.string().max(200).optional(),
                coverVariant: CoverVariantSchema.optional(),
                chapters: zod_1.z
                    .array(zod_1.z.object({
                    title: zod_1.z.string().max(300),
                    chapterNumber: zod_1.z.number().int().min(1),
                    scenes: zod_1.z
                        .array(zod_1.z.object({
                        title: zod_1.z.string().max(300),
                        contentHtml: zod_1.z.string(),
                    }))
                        .min(1),
                }))
                    .min(1),
            }),
        ]),
        zod_1.z.tuple([
            zod_1.z.object({
                title: zod_1.z.string().trim().min(1).max(300),
                author: zod_1.z.string().trim().max(300),
                genre: zod_1.z.string().max(200).optional(),
                coverVariant: CoverVariantSchema.optional(),
                chapters: zod_1.z
                    .array(zod_1.z.object({
                    title: zod_1.z.string().max(300),
                    chapterNumber: zod_1.z.number().int().min(1),
                    scenes: zod_1.z
                        .array(zod_1.z.object({
                        title: zod_1.z.string().max(300),
                        contentHtml: zod_1.z.string(),
                    }))
                        .min(1),
                }))
                    .min(1),
            }),
            zod_1.z.string().max(120).optional(),
        ]),
    ]),
    'project:load': zod_1.z.tuple([]),
    'project:saveScene': zod_1.z.tuple([SceneItemSchema]),
    'models:getSettings': zod_1.z.tuple([]),
    'models:saveProvider': zod_1.z.tuple([ProviderConfigInputSchema]),
    'models:deleteProvider': zod_1.z.tuple([IdSchema]),
    'models:setLocalOnly': zod_1.z.tuple([zod_1.z.boolean()]),
    'models:setBlockAllNetwork': zod_1.z.tuple([zod_1.z.boolean()]),
    'models:getPrivacyReport': zod_1.z.tuple([]),
    'models:setTrustedLanHosts': zod_1.z.tuple([
        zod_1.z.array(zod_1.z.string().trim().min(1).max(255)).max(100),
    ]),
    'models:setOnboardingCompleted': zod_1.z.tuple([zod_1.z.boolean()]),
    'models:assignRole': zod_1.z.tuple([ModelRoleSchema, RoleAssignmentSchema]),
    'models:listModels': zod_1.z.tuple([IdSchema]),
    'models:testConnection': zod_1.z.tuple([IdSchema]),
    'models:testRole': zod_1.z.tuple([ModelRoleSchema]),
    'models:detectLocalProviders': zod_1.z.tuple([]),
    'models:testSampleExtraction': zod_1.z.tuple([IdSchema, ShortStringSchema]),
    'models:checkActiveHealth': zod_1.z.tuple([]),
    'models:pullOllamaModel': zod_1.z.tuple([IdSchema, ShortStringSchema]),
    'models:warmupExtraction': zod_1.z.union([
        zod_1.z.tuple([]),
        zod_1.z.tuple([zod_1.z.object({ force: zod_1.z.boolean().optional() }).optional()]),
    ]),
    'models:bypassWarmup': zod_1.z.tuple([]),
    'models:getWarmupStatus': zod_1.z.tuple([]),
    'jobs:syncParagraphs': zod_1.z.tuple([
        zod_1.z.object({
            bookId: IdSchema,
            sceneId: IdSchema,
            activePid: zod_1.z.string().max(200).nullable().optional(),
            paragraphs: zod_1.z
                .array(zod_1.z.object({
                pid: IdSchema,
                idx: zod_1.z.number().int().min(0).max(500_000),
                text: zod_1.z.string(),
            }))
                .max(50_000),
        }),
    ]),
    'jobs:rescanChapter': zod_1.z.tuple([IdSchema, zod_1.z.number().int().min(0).max(10000)]),
    'jobs:rescanBook': zod_1.z.tuple([IdSchema]),
    'jobs:retryJob': zod_1.z.tuple([IdSchema, IdSchema]),
    'jobs:retryAllFailed': zod_1.z.tuple([IdSchema]),
    'jobs:pauseQueue': zod_1.z.tuple([IdSchema]),
    'jobs:resumeQueue': zod_1.z.tuple([IdSchema]),
    'jobs:clearCompleted': zod_1.z.tuple([IdSchema]),
    'jobs:reduceContextAndResume': zod_1.z.tuple([IdSchema]),
    'jobs:rebuildAnalysis': zod_1.z.tuple([IdSchema]),
    'jobs:cancelRebuildAnalysis': zod_1.z.tuple([IdSchema]),
    'jobs:resumeRebuildAnalysis': zod_1.z.tuple([IdSchema]),
    'jobs:getRebuildProgress': zod_1.z.tuple([IdSchema]),
    'jobs:getBookScanEstimate': zod_1.z.tuple([IdSchema]),
    'jobs:startBookScan': zod_1.z.union([
        zod_1.z.tuple([IdSchema, zod_1.z.enum(['quick', 'full'])]),
        zod_1.z.tuple([
            IdSchema,
            zod_1.z.enum(['quick', 'full']),
            zod_1.z
                .object({
                reviewEntitiesBeforeChecks: zod_1.z.boolean().optional(),
            })
                .optional(),
        ]),
    ]),
    'jobs:pauseBookScan': zod_1.z.tuple([IdSchema]),
    'jobs:resumeBookScan': zod_1.z.tuple([IdSchema]),
    'jobs:cancelBookScan': zod_1.z.tuple([IdSchema]),
    'jobs:getBookScanProgress': zod_1.z.tuple([IdSchema]),
    'jobs:finishEntityReview': zod_1.z.tuple([IdSchema]),
    'jobs:getStatus': zod_1.z.tuple([IdSchema]),
    'jobs:flushChapterSummary': zod_1.z.tuple([
        IdSchema,
        zod_1.z.number().int().min(0).max(10000),
    ]),
    'storyTime:placeScene': zod_1.z.union([
        zod_1.z.tuple([IdSchema, IdSchema, SceneTimeModeSchema]),
        zod_1.z.tuple([
            IdSchema,
            IdSchema,
            SceneTimeModeSchema,
            zod_1.z
                .object({
                position: zod_1.z.enum(['before', 'after']),
                anchorSceneId: IdSchema,
            })
                .optional(),
        ]),
    ]),
    'storyTime:getOrder': zod_1.z.tuple([IdSchema]),
    'storyTime:getStateAt': zod_1.z.tuple([IdSchema, IdSchema, zod_1.z.number().finite()]),
    'entities:getSuggested': zod_1.z.tuple([IdSchema]),
    'entities:getReviewBundle': zod_1.z.tuple([IdSchema]),
    'entities:bulkResolveSuggested': zod_1.z.tuple([
        IdSchema,
        zod_1.z.object({
            confirmIds: zod_1.z.array(IdSchema).max(5000).optional(),
            mergePairs: zod_1.z
                .array(zod_1.z.object({
                suggestedId: IdSchema,
                targetEntityId: IdSchema,
            }))
                .max(5000)
                .optional(),
            ignoreIds: zod_1.z.array(IdSchema).max(5000).optional(),
        }),
    ]),
    'entities:confirmSuggested': zod_1.z.tuple([IdSchema, IdSchema]),
    'entities:mergeSuggested': zod_1.z.tuple([IdSchema, IdSchema, IdSchema]),
    'entities:ignoreSuggested': zod_1.z.tuple([IdSchema, IdSchema]),
    'facts:getRegistry': zod_1.z.tuple([]),
    'facts:saveRegistry': zod_1.z.tuple([AttributeRegistryConfigSchema]),
    'facts:resetRegistry': zod_1.z.tuple([]),
    'facts:getStateAt': zod_1.z.tuple([IdSchema, IdSchema, zod_1.z.number().finite()]),
    'facts:getEntityDossier': zod_1.z.tuple([IdSchema, IdSchema, zod_1.z.number().finite()]),
    'facts:upsertFact': zod_1.z.tuple([
        IdSchema,
        zod_1.z.object({
            entityId: IdSchema,
            attribute: ShortStringSchema,
            value: ShortStringSchema,
            certainty: zod_1.z.enum(['stated', 'implied', 'claim', 'belief']).optional(),
            claimedBy: zod_1.z.string().max(200).nullable().optional(),
            storyTime: zod_1.z.number().finite(),
            scope: zod_1.z.enum(['permanent', 'current', 'past']).optional(),
            evidence: zod_1.z.string().max(2000),
            paragraphId: zod_1.z.string().max(200).nullable().optional(),
        }),
    ]),
    'canon:getIssues': zod_1.z.tuple([IdSchema]),
    'canon:getPrecisionFeedback': zod_1.z.tuple([IdSchema]),
    'canon:updateState': zod_1.z.tuple([
        zod_1.z.object({
            bookId: IdSchema.optional(),
            entityId: IdSchema,
            attribute: ShortStringSchema,
            newValue: ShortStringSchema,
            fromChapter: zod_1.z.number().int().min(0).max(10000),
            sceneId: IdSchema,
            paragraphIndex: zod_1.z.number().int().min(0).max(500_000),
        }),
    ]),
    'canon:resolveConflict': zod_1.z.tuple([
        zod_1.z.object({
            bookId: IdSchema.optional(),
            conflictId: IdSchema,
            resolution: zod_1.z.enum([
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
    'series:list': zod_1.z.tuple([]),
    'series:create': zod_1.z.tuple([
        zod_1.z.object({
            name: zod_1.z.string().trim().min(1).max(200),
            description: zod_1.z.string().max(2000).optional(),
            bookIds: zod_1.z.array(IdSchema).max(500).optional(),
        }),
    ]),
    'series:update': zod_1.z.tuple([
        IdSchema,
        zod_1.z.object({
            name: zod_1.z.string().trim().min(1).max(200).optional(),
            description: zod_1.z.string().max(2000).optional(),
            bookIds: zod_1.z.array(IdSchema).max(500).optional(),
        }),
    ]),
    'series:delete': zod_1.z.tuple([IdSchema]),
    'series:assignBook': zod_1.z.union([
        zod_1.z.tuple([IdSchema, zod_1.z.union([IdSchema, zod_1.z.null()])]),
        zod_1.z.tuple([
            IdSchema,
            zod_1.z.union([IdSchema, zod_1.z.null()]),
            zod_1.z.number().int().min(1).max(500).optional(),
        ]),
    ]),
    'series:getSharedCanon': zod_1.z.tuple([IdSchema]),
    'timeline:queryEvents': zod_1.z.tuple([
        IdSchema,
        zod_1.z.object({
            characterIds: zod_1.z.array(IdSchema).max(500).optional(),
            matchMode: zod_1.z.enum(['any', 'all']).optional(),
            chapterFrom: zod_1.z.number().int().min(0).max(10000).optional(),
            chapterTo: zod_1.z.number().int().min(0).max(10000).optional(),
            locationId: zod_1.z.string().max(200).optional(),
            povOnly: zod_1.z.boolean().optional(),
            hideNonMatching: zod_1.z.boolean().optional(),
            orderMode: zod_1.z.enum(['story', 'reading']).optional(),
        }),
    ]),
    'timeline:addManualEvent': zod_1.z.tuple([
        IdSchema,
        zod_1.z.object({
            chapterNumber: zod_1.z.number().int().min(0).max(10000),
            title: ShortStringSchema,
            summary: zod_1.z.string().max(4000),
            track: zod_1.z.string().max(200).optional(),
            sceneId: zod_1.z.string().max(200).optional(),
            locationId: zod_1.z.string().max(200).nullable().optional(),
            participantIds: zod_1.z.array(IdSchema).max(200).optional(),
        }),
    ]),
    'timeline:updateEvent': zod_1.z.tuple([
        IdSchema,
        IdSchema,
        zod_1.z.object({
            chapterNumber: zod_1.z.number().int().min(0).max(10000).optional(),
            title: zod_1.z.string().max(500).optional(),
            summary: zod_1.z.string().max(4000).optional(),
            track: zod_1.z.string().max(200).optional(),
            sceneId: zod_1.z.string().max(200).nullable().optional(),
            locationId: zod_1.z.string().max(200).nullable().optional(),
            participantIds: zod_1.z.array(IdSchema).max(200).optional(),
        }),
    ]),
    'timeline:reorderEvents': zod_1.z.union([
        zod_1.z.tuple([IdSchema, IdSchema, IdSchema]),
        zod_1.z.tuple([
            IdSchema,
            IdSchema,
            IdSchema,
            zod_1.z.enum(['story', 'reading']).optional(),
        ]),
    ]),
    'graph:getDerived': zod_1.z.tuple([IdSchema, zod_1.z.number().finite()]),
    'ai:askLore': zod_1.z.tuple([
        zod_1.z.string().trim().min(1).max(8000),
        zod_1.z.object({
            bookId: IdSchema.optional(),
            maxChapter: zod_1.z.number().int().min(0).max(10000),
            activeSceneId: zod_1.z.string().max(200).optional(),
            castIds: zod_1.z.array(IdSchema).max(500).optional(),
            characterId: zod_1.z.string().max(200).optional(),
            queryId: zod_1.z.string().max(200).optional(),
        }),
    ]),
    'writing:getSceneIssues': zod_1.z.tuple([IdSchema, IdSchema]),
    'writing:addToDictionary': zod_1.z.tuple([IdSchema, ShortStringSchema]),
    'writing:ignoreIssue': zod_1.z.union([
        zod_1.z.tuple([IdSchema, IdSchema, IdSchema, zod_1.z.string().max(500)]),
        zod_1.z.tuple([
            IdSchema,
            IdSchema,
            IdSchema,
            zod_1.z.string().max(500),
            OptionalShortStringSchema,
        ]),
    ]),
    'writing:recheckScene': zod_1.z.tuple([IdSchema, IdSchema]),
    'writing:getBookDictionary': zod_1.z.tuple([IdSchema]),
    'writing:removeFromDictionary': zod_1.z.tuple([IdSchema, ShortStringSchema]),
    'writing:getLanguageToolStatus': zod_1.z.tuple([]),
    'diagnostics:getReport': zod_1.z.union([
        zod_1.z.tuple([]),
        zod_1.z.tuple([zod_1.z.union([IdSchema, zod_1.z.null()]).optional()]),
    ]),
};
function isKnownIpcChannel(channel) {
    return Object.prototype.hasOwnProperty.call(exports.IPC_CHANNEL_SCHEMAS, channel);
}
function isAuthorizedIpcSender(event, mainWindow, expected) {
    if (!mainWindow || mainWindow.isDestroyed())
        return false;
    if (event.sender !== mainWindow.webContents)
        return false;
    const frame = event.senderFrame;
    if (!frame || frame !== mainWindow.webContents.mainFrame) {
        return false;
    }
    const frameUrl = frame.url || '';
    if (!frameUrl)
        return false;
    try {
        const parsed = new URL(frameUrl);
        if (expected.isDev && expected.devServerUrl) {
            const devParsed = new URL(expected.devServerUrl);
            return parsed.origin.toLowerCase() === devParsed.origin.toLowerCase();
        }
        if (parsed.protocol !== 'file:')
            return false;
        if (expected.appHtmlPath) {
            let decoded = decodeURIComponent(parsed.pathname);
            if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
                decoded = decoded.slice(1);
            }
            return path_1.default.resolve(decoded) === path_1.default.resolve(expected.appHtmlPath);
        }
        return true;
    }
    catch {
        return false;
    }
}
function validateIpcInvocation(channel, args, senderAuthorized) {
    if (!isKnownIpcChannel(channel)) {
        throw new IpcSecurityError('UNKNOWN_CHANNEL', `Rejected unknown IPC channel "${channel}".`);
    }
    if (!senderAuthorized) {
        throw new IpcSecurityError('UNAUTHORIZED_SENDER', `Rejected IPC channel "${channel}" from unauthorized sender frame.`);
    }
    const limit = maxBytesForChannel(channel);
    const payloadBytes = measurePayloadBytes(args);
    if (payloadBytes > limit) {
        throw new IpcSecurityError('OVERSIZED_PAYLOAD', `IPC payload for "${channel}" exceeded limit (${limit} bytes).`);
    }
    const schema = exports.IPC_CHANNEL_SCHEMAS[channel];
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const issuePath = firstIssue?.path?.length
            ? firstIssue.path.join('.')
            : 'args';
        // Never include raw input text in error messages (no manuscript leakage)
        throw new IpcSecurityError('INVALID_PAYLOAD', `Invalid IPC arguments for "${channel}" at "${issuePath}": ${firstIssue?.message || 'validation failed'}.`);
    }
    return parsed.data;
}
