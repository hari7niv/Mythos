export { openBookDatabase } from './connection';
export { MIGRATIONS, runMigrations, type Migration } from './schema';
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
  getIssuesFromDb,
  resolveIssueInDb,
} from './issues';
export {
  confirmSuggestedEntityInDb,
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
export {
  SqliteBookRepository,
  buildEmptyBookRecord,
  serializeBookToMarkdown,
  type FactInput,
  type FtsSearchHit,
} from './repository';
