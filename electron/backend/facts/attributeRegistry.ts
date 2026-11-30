import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import type {
  AttributeDefinition,
  AttributeRegistryConfig,
} from '../../../src/types/studio';
import rawDefaultRegistry from './defaultAttributeRegistry.json';

export const AttributeDefinitionSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(['trait', 'state', 'mutable']),
  cardinality: z.enum(['single', 'multi']),
  aliases: z.array(z.string()).default([]),
  synonyms: z.record(z.string(), z.string()).default({}),
  terminalValues: z.array(z.string()).default([]),
});

export const AttributeRegistryConfigSchema = z.object({
  version: z.number().int().min(1).default(1),
  attributes: z.array(AttributeDefinitionSchema),
});

export const DEFAULT_ATTRIBUTE_REGISTRY: AttributeRegistryConfig =
  AttributeRegistryConfigSchema.parse(rawDefaultRegistry);

function sanitizeDefinition(def: AttributeDefinition): AttributeDefinition {
  const cleanKey = def.key.trim().toLowerCase().replace(/\s+/g, '_');
  const cleanSynonyms: Record<string, string> = {};
  for (const [k, v] of Object.entries(def.synonyms || {})) {
    const ck = k.trim().toLowerCase();
    const cv = v.trim().toLowerCase();
    if (ck && cv) cleanSynonyms[ck] = cv;
  }
  return {
    key: cleanKey,
    label: def.label.trim() || cleanKey,
    kind: def.kind,
    cardinality: def.cardinality,
    aliases: Array.from(
      new Set(
        (def.aliases || [])
          .map((a) => a.trim().toLowerCase())
          .filter((a) => a && a !== cleanKey)
      )
    ),
    synonyms: cleanSynonyms,
    terminalValues: Array.from(
      new Set(
        (def.terminalValues || [])
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      )
    ),
  };
}

export class AttributeRegistryStore {
  private readonly filePath: string;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, 'attribute-registry.json');
  }

  readConfig(): AttributeRegistryConfig {
    try {
      if (!fs.existsSync(this.filePath)) {
        return this.writeConfig(DEFAULT_ATTRIBUTE_REGISTRY);
      }
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = AttributeRegistryConfigSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return DEFAULT_ATTRIBUTE_REGISTRY;
      }
      return {
        version: parsed.data.version,
        attributes: parsed.data.attributes.map(sanitizeDefinition),
      };
    } catch {
      return DEFAULT_ATTRIBUTE_REGISTRY;
    }
  }

  writeConfig(config: AttributeRegistryConfig): AttributeRegistryConfig {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const parsed = AttributeRegistryConfigSchema.parse(config);
    const cleaned: AttributeRegistryConfig = {
      version: parsed.version,
      attributes: parsed.attributes.map(sanitizeDefinition),
    };
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(cleaned, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
    return cleaned;
  }

  resetConfig(): AttributeRegistryConfig {
    return this.writeConfig(DEFAULT_ATTRIBUTE_REGISTRY);
  }
}

export function resolveAttributeDefinition(
  registry: AttributeRegistryConfig,
  rawAttribute: string
): AttributeDefinition | null {
  const trimmed = rawAttribute.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const underscored = lower.replace(/[\s-]+/g, '_');

  for (const def of registry.attributes) {
    if (
      def.key.toLowerCase() === lower ||
      def.key.toLowerCase() === underscored ||
      def.label.toLowerCase() === lower
    ) {
      return def;
    }
  }

  for (const def of registry.attributes) {
    if (
      def.aliases.some((alias) => {
        const al = alias.toLowerCase();
        return al === lower || al === underscored || al.replace(/[\s-]+/g, '_') === underscored;
      })
    ) {
      return def;
    }
  }

  return null;
}

export function resolveCanonicalAttributeKey(
  registry: AttributeRegistryConfig,
  rawAttribute: string
): string {
  const def = resolveAttributeDefinition(registry, rawAttribute);
  if (def) return def.key;
  return rawAttribute.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\s+/g, '_');
}

export function normalizeValue(
  attribute: string,
  value: string,
  registry: AttributeRegistryConfig = DEFAULT_ATTRIBUTE_REGISTRY
): string {
  const collapsed = value
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[.,;:!?]+$/, '');
  if (!collapsed) return '';

  const def = resolveAttributeDefinition(registry, attribute);
  if (!def || !def.synonyms || Object.keys(def.synonyms).length === 0) {
    return collapsed;
  }

  const synMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(def.synonyms)) {
    synMap[k.trim().toLowerCase()] = v.trim().toLowerCase();
  }

  if (synMap[collapsed]) {
    return synMap[collapsed];
  }

  const tokens = collapsed.split(' ').map((tok) => synMap[tok] ?? tok);
  const deduped: string[] = [];
  for (const tok of tokens) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== tok) {
      deduped.push(tok);
    }
  }
  const joined = deduped.join(' ');
  return synMap[joined] ?? joined;
}
