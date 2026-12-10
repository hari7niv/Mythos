export { openBookDatabase } from './connection';
export {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  checkBookIntegrityOnDisk,
  runMigrations,
  type Migration,
  type RawIntegrityResult,
} from './schema';
export {
  deleteParagraphWithCascade,
  diffAndSyncSceneParagraphs,
  extractParagraphsFromHtml,
  hashParagraphText,
  syncSceneParagraphs,
  type IncomingParagraphInput,
  type ParagraphDiffResult,
  type ParagraphRow,
  type ParsedParagraph,
} from './paragraphs';
export {
  autoCloseVanishedIssuesForParagraph,
  computeTunedThreshold,
  getIssuesFromDb,
  getPrecisionFeedbackFromDb,
  resolveIssueInDb,
} from './issues';
export {
  bulkResolveSuggestedEntitiesInDb,
  computeEntityMergeSuggestions,
  confirmSuggestedEntityInDb,
  getEntityReviewBundleFromDb,
  getSuggestedEntitiesFromDb,
  ignoreSuggestedEntityInDb,
  mergeSuggestedEntityInDb,
} from './entities';
export {
  computeDefaultStoryTime,
  getStateAtFromDb,
  getStoryTimeOrderFromDb,
  placeSceneInDb,
} from './storyTime';
export {
  createManualEventInDb,
  getDerivedRelationshipGraphInDb,
  queryTimelineEventsInDb,
  reorderEventsInDb,
  updateEventInDb,
} from './timelineGraph';
export {
  AttributeRegistryStore,
  DEFAULT_ATTRIBUTE_REGISTRY,
  getEntityDossier,
  getStateAt,
  isCanonFact,
  normalizeValue,
  resolveAttributeDefinition,
  resolveCanonicalAttributeKey,
  upsertFact,
  type UpsertFactResult,
} from '../facts';
export { SeriesStore } from './series';
export {
  SqliteBookRepository,
  buildEmptyBookRecord,
  serializeBookToMarkdown,
  type FactInput,
  type FtsSearchHit,
} from './repository';
