export {
  AttributeDefinitionSchema,
  AttributeRegistryConfigSchema,
  AttributeRegistryStore,
  DEFAULT_ATTRIBUTE_REGISTRY,
  normalizeValue,
  resolveAttributeDefinition,
  resolveCanonicalAttributeKey,
} from './attributeRegistry';
export {
  getEntityDossier,
  getStateAt,
  isCanonFact,
  upsertFact,
  type UpsertFactResult,
} from './factStore';
