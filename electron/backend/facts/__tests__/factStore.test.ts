import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBookRepository, openBookDatabase } from '../../db';
import {
  AttributeRegistryStore,
  DEFAULT_ATTRIBUTE_REGISTRY,
  getEntityDossier,
  getStateAt,
  normalizeValue,
  upsertFact,
} from '../index';

describe('Fact Store, Attribute Registry, State Queries & Dossier', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;
  let bookId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-facts-test-'));
    repo = new SqliteBookRepository(tmpDir);
    repo.listBooks(); // Imports sample book: book-glass-meridian
    bookId = 'book-glass-meridian';
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('seeds attribute registry with traits/states/mutables, persists user extensions, and normalizes synonyms', () => {
    const store = new AttributeRegistryStore(tmpDir);
    const cfg = store.readConfig();

    const keys = new Set(cfg.attributes.map((a) => a.key));
    for (const expected of [
      'eye_color',
      'hair_color',
      'height',
      'build',
      'scar/mark',
      'birthplace',
      'status',
      'location',
      'holding/inventory',
      'injury',
      'age',
      'occupation',
      'allegiance',
      'title',
    ]) {
      expect(keys.has(expected)).toBe(true);
    }

    const statusDef = cfg.attributes.find((a) => a.key === 'status')!;
    expect(statusDef.terminalValues).toContain('dead');

    // Synonym normalization
    expect(normalizeValue('eye_color', 'Emerald', cfg)).toBe('green');
    expect(normalizeValue('Eye Color', 'jade', cfg)).toBe('green');
    expect(normalizeValue('hair_color', 'Raven', cfg)).toBe('black');
    expect(normalizeValue('hair_color', 'raven black', cfg)).toBe('black');
    expect(normalizeValue('status', 'Deceased', cfg)).toBe('dead');

    // User-extensible via JSON config
    const updated = store.writeConfig({
      ...cfg,
      attributes: [
        ...cfg.attributes,
        {
          key: 'aura',
          label: 'Aura',
          kind: 'state',
          cardinality: 'single',
          aliases: ['magical_aura'],
          synonyms: { cerulean: 'blue' },
          terminalValues: [],
        },
      ],
    });
    expect(normalizeValue('magical_aura', 'Cerulean', updated)).toBe('blue');
    expect(fs.existsSync(path.join(tmpDir, 'attribute-registry.json'))).toBe(true);
  });

  it('handles supersede logic by story_time, multi-cardinality preservation, and terminal status rules', () => {
    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      // Single-cardinality state supersedes older state by story_time
      const f1 = upsertFact(db, {
        entityId: 'marcus',
        attribute: 'location',
        value: 'Inn',
        certainty: 'stated',
        storyTime: 1000,
        evidence: 'Inn',
      });
      const f2 = upsertFact(db, {
        entityId: 'marcus',
        attribute: 'location',
        value: 'Harbor',
        certainty: 'stated',
        storyTime: 2000,
        evidence: 'Harbor',
      });

      const status1 = (
        db.prepare('SELECT status FROM facts WHERE id = ?').get(f1.id) as any
      ).status;
      const status2 = (
        db.prepare('SELECT status FROM facts WHERE id = ?').get(f2.id) as any
      ).status;
      expect(status1).toBe('superseded');
      expect(status2).toBe('active');

      expect(getStateAt(db, 'marcus', 1500).attributes['location']?.value).toBe('Inn');
      expect(getStateAt(db, 'marcus', 2500).attributes['location']?.value).toBe(
        'Harbor'
      );

      // Multi-cardinality holding/inventory retains multiple distinct active items
      upsertFact(db, {
        entityId: 'marcus',
        attribute: 'holding/inventory',
        value: 'Brass Compass',
        certainty: 'stated',
        storyTime: 2100,
        evidence: 'Brass Compass',
      });
      const multiSnap = getStateAt(db, 'marcus', 3000);
      const carriedValues = (multiSnap.multiAttributes?.['holding/inventory'] || []).map(
        (x) => x.valueNorm
      );
      expect(carriedValues).toContain('silver key');
      expect(carriedValues).toContain('brass compass');

      // Terminal status ("dead") cannot be silently superseded by later non-terminal status
      const deadFact = upsertFact(db, {
        entityId: 'marcus',
        attribute: 'status',
        value: 'Deceased',
        certainty: 'stated',
        storyTime: 5000,
        evidence: 'deceased',
      });
      expect(deadFact.valueNorm).toBe('dead');

      const postMortem = upsertFact(db, {
        entityId: 'marcus',
        attribute: 'status',
        value: 'Alive',
        certainty: 'stated',
        storyTime: 6000,
        evidence: 'alive',
      });
      const deadStatusInDb = (
        db.prepare('SELECT status FROM facts WHERE id = ?').get(deadFact.id) as any
      ).status;
      const postMortemStatusInDb = (
        db.prepare('SELECT status FROM facts WHERE id = ?').get(postMortem.id) as any
      ).status;
      expect(deadStatusInDb).toBe('active');
      expect(postMortemStatusInDb).toBe('active');
    } finally {
      db.close();
    }
  });

  it('distinguishes permanent traits from temporal states and preserves flashback ordering', () => {
    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      // Establish a permanent trait in Ch. 4 (storyTime = 4000) and a mutable/state in Ch. 2 (2000) & Ch. 4 (4000)
      upsertFact(db, {
        entityId: 'sera',
        attribute: 'hair_color',
        value: 'Raven',
        certainty: 'stated',
        storyTime: 4000,
        evidence: 'raven hair',
      });
      upsertFact(db, {
        entityId: 'sera',
        attribute: 'location',
        value: 'Apothecary',
        certainty: 'stated',
        storyTime: 2000,
        evidence: 'Apothecary',
      });
      upsertFact(db, {
        entityId: 'sera',
        attribute: 'location',
        value: 'Bell Tower',
        certainty: 'stated',
        storyTime: 4000,
        evidence: 'Bell Tower',
      });

      // Now insert an out-of-order flashback fact at storyTime = 500 AFTER Bell Tower (4000) exists
      const flashbackLoc = upsertFact(db, {
        entityId: 'sera',
        attribute: 'location',
        value: 'Old Orphanage',
        certainty: 'stated',
        storyTime: 500,
        evidence: 'Old Orphanage',
      });
      // Flashback should NOT clobber Bell Tower (4000) as timeline head
      expect(flashbackLoc.status).toBe('superseded');

      // Flashback query (storyTime = 500):
      // - Permanent trait hair_color ("Raven" -> "black") STILL applies at all times!
      // - Flashback location is "Old Orphanage"
      // - Future Ch. 2/4 locations do NOT leak into flashback
      const atFlashback = getStateAt(db, 'sera', 500);
      expect(atFlashback.attributes['hair_color']?.valueNorm).toBe('black');
      expect(atFlashback.attributes['location']?.value).toBe('Old Orphanage');

      // Before flashback (storyTime = 100): trait still applies, location does not
      const beforeFlashback = getStateAt(db, 'sera', 100);
      expect(beforeFlashback.attributes['hair_color']?.valueNorm).toBe('black');
      expect(beforeFlashback.attributes['location']).toBeUndefined();

      // Forward scrub checkpoints
      expect(getStateAt(db, 'sera', 2500).attributes['location']?.value).toBe(
        'Apothecary'
      );
      expect(getStateAt(db, 'sera', 5000).attributes['location']?.value).toBe(
        'Bell Tower'
      );

      // Conflicting permanent trait values BOTH stay active (no silent supersede)
      const hairConflict = upsertFact(db, {
        entityId: 'sera',
        attribute: 'hair_color',
        value: 'Auburn',
        certainty: 'stated',
        storyTime: 8000,
        evidence: 'auburn hair',
      });
      expect(hairConflict.supersededIds).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('builds entity dossier respecting upToStoryTime scrubber, evidence links, and claim isolation', () => {
    const db = openBookDatabase(repo.bookFilePath(bookId));
    try {
      const sc1P1 = db
        .prepare('SELECT id, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 1')
        .get('scene-1') as { id: string; text_hash: string };
      const sc4P1 = db
        .prepare('SELECT id, text_hash FROM paragraphs WHERE scene_id = ? AND idx = 1')
        .get('scene-4') as { id: string; text_hash: string };

      const sc1Time = (
        db.prepare('SELECT story_time FROM scenes WHERE id = ?').get('scene-1') as any
      ).story_time as number;
      const sc4Time = (
        db.prepare('SELECT story_time FROM scenes WHERE id = ?').get('scene-4') as any
      ).story_time as number;

      // Narrator fact in Ch. 1
      upsertFact(db, {
        entityId: 'elena',
        attribute: 'location',
        value: 'Glass Citadel',
        certainty: 'stated',
        paragraphId: sc1P1.id,
        sourceHash: sc1P1.text_hash,
        storyTime: sc1Time,
        evidence: 'prism gallery',
      });

      // Narrator state change in Ch. 4
      upsertFact(db, {
        entityId: 'elena',
        attribute: 'location',
        value: 'Pier Nine',
        certainty: 'stated',
        paragraphId: sc4P1.id,
        sourceHash: sc4P1.text_hash,
        storyTime: sc4Time,
        evidence: 'Pier Nine',
      });

      // Dialogue claim by Marcus in Ch. 1 -> must NOT become canon state, shown separately as claim
      upsertFact(db, {
        entityId: 'elena',
        attribute: 'eye_color',
        value: 'Violet',
        certainty: 'claim',
        claimedBy: 'marcus',
        paragraphId: sc1P1.id,
        sourceHash: sc1P1.text_hash,
        storyTime: sc1Time,
        evidence: 'blue eyes',
      });

      // Scrub to Chapter 1 (sc1Time)
      const dossierCh1 = getEntityDossier(
        db,
        'elena',
        sc1Time,
        DEFAULT_ATTRIBUTE_REGISTRY
      )!;
      expect(dossierCh1).not.toBeNull();

      // Trait shows canon blue eyes (NOT Marcus's Violet claim) with evidence & chapter link
      const eyeTrait = dossierCh1.traits.find((t) => t.attribute === 'eye_color')!;
      expect(eyeTrait.valueNorm).toBe('blue');
      expect(eyeTrait.evidence).toBe('blue eyes');
      expect(eyeTrait.chapterNumber).toBe(1);
      expect(eyeTrait.sceneId).toBe('scene-1');
      expect(eyeTrait.paragraphIndex).toBe(1);

      // Canon state at Ch. 1 is Glass Citadel (NOT Pier Nine from Ch. 4)
      const locCh1 = dossierCh1.states.find((s) => s.attribute === 'location')!;
      expect(locCh1.value).toBe('Glass Citadel');
      expect(locCh1.chapterNumber).toBe(1);

      // Claims stored separately as "what X says"
      expect(dossierCh1.claims).toHaveLength(1);
      expect(dossierCh1.claims[0].claimedByName).toBe('Marcus Thorne');
      expect(dossierCh1.claims[0].value).toBe('Violet');

      // Ch. 4 appearances & Ch. 12 conflicts are excluded when scrubbing at Ch. 1
      expect(dossierCh1.appearances.every((a) => a.chapterNumber <= 1)).toBe(true);
      expect(dossierCh1.relationships.every((r) => (r.chapterNumber ?? 1) <= 1)).toBe(
        true
      );

      // Scrub forward to Chapter 4 (sc4Time) -> Pier Nine and Ch. 4 scenes appear
      const dossierCh4 = getEntityDossier(
        db,
        'elena',
        sc4Time,
        DEFAULT_ATTRIBUTE_REGISTRY
      )!;
      const locCh4 = dossierCh4.states.find((s) => s.attribute === 'location')!;
      expect(locCh4.value).toBe('Pier Nine');
      expect(locCh4.chapterNumber).toBe(4);
      expect(dossierCh4.appearances.some((a) => a.chapterNumber === 4)).toBe(true);
    } finally {
      db.close();
    }
  });
});
