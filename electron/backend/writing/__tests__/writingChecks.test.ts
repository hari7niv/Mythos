import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpellingIssue } from '../../../../src/types/studio';
import { SqliteBookRepository, openBookDatabase } from '../../db';
import { JobQueue } from '../../queue/jobQueue';
import {
  LocalLanguageToolManager,
  addWordToBookDictionary,
  checkAndPersistParagraphWritingIssues,
  checkParagraphSpelling,
  getSceneWritingIssuesFromDb,
  removeWordFromBookDictionary,
} from '../index';

describe('Step 10: Local Spelling (nspell) & Optional LanguageTool Grammar', () => {
  let tmpDir: string;
  let repo: SqliteBookRepository;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-writing-test-'));
    repo = new SqliteBookRepository(tmpDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('checks spelling offline with bundled en-US and en-GB Hunspell dictionaries and flags typos without network calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const book = repo.createBook({ title: 'Spell Test', author: 'Author' });
    const db = openBookDatabase(repo.bookFilePath(book.id));
    try {
      const usIssues = checkParagraphSpelling({
        db,
        paragraphId: 'p1',
        paragraphIndex: 1,
        text: 'The colour of teh sky seemed mysterius.',
        locale: 'en-US',
      });
      const usWords = usIssues.map((i) => i.word);
      expect(usWords).toContain('colour');
      expect(usWords).toContain('teh');
      expect(usWords).toContain('mysterius');
      expect(
        usIssues.find((i) => i.word === 'teh')?.suggestions?.length
      ).toBeGreaterThan(0);

      // Switching to en-GB accepts "colour" while still catching "teh" and "mysterius"
      const gbIssues = checkParagraphSpelling({
        db,
        paragraphId: 'p1',
        paragraphIndex: 1,
        text: 'The colour of teh sky seemed mysterius.',
        locale: 'en-GB',
      });
      const gbWords = gbIssues.map((i) => i.word);
      expect(gbWords).not.toContain('colour');
      expect(gbWords).toContain('teh');
      expect(gbWords).toContain('mysterius');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('auto-excludes entity names, multi-word parts, possessives, and aliases from spellcheck', () => {
    const book = repo.createBook({ title: 'Entity Exclusion', author: 'Author' });
    const db = openBookDatabase(repo.bookFilePath(book.id));
    try {
      db.prepare(
        `INSERT INTO entities (id, name, category, status)
         VALUES ('e1', 'Kaelen Thorne', 'character', 'confirmed'),
                ('e2', 'Vaeloria', 'place', 'confirmed')`
      ).run();
      db.prepare(
        `INSERT INTO aliases (entity_id, alias) VALUES ('e1', 'Shadowwalker')`
      ).run();

      const issues = checkParagraphSpelling({
        db,
        paragraphId: 'p1',
        paragraphIndex: 1,
        text: "Kaelen Thorne rode across Vaeloria with Shadowwalker's lantern and dropped a speling error.",
        locale: 'en-US',
      });

      const flagged = issues.map((i) => i.word);
      expect(flagged).not.toContain('Kaelen');
      expect(flagged).not.toContain('Thorne');
      expect(flagged).not.toContain('Vaeloria');
      expect(flagged).not.toContain("Shadowwalker's");
      expect(flagged).toEqual(['speling']);
    } finally {
      db.close();
    }
  });

  it('isolates per-book custom dictionary and ignore entries across separate books', () => {
    const bookA = repo.createBook({ title: 'Book A', author: 'Author' });
    const bookB = repo.createBook({ title: 'Book B', author: 'Author' });

    const dbA = openBookDatabase(repo.bookFilePath(bookA.id));
    const dbB = openBookDatabase(repo.bookFilePath(bookB.id));
    try {
      // Both flag invented word "starsteel" initially
      expect(
        checkParagraphSpelling({
          db: dbA,
          paragraphId: 'p1',
          paragraphIndex: 1,
          text: 'She forged the starsteel blade.',
        }).map((i) => i.word)
      ).toEqual(['starsteel']);

      expect(
        checkParagraphSpelling({
          db: dbB,
          paragraphId: 'p1',
          paragraphIndex: 1,
          text: 'She forged the starsteel blade.',
        }).map((i) => i.word)
      ).toEqual(['starsteel']);

      // Add "starsteel" ONLY to Book A's dictionary
      addWordToBookDictionary(dbA, 'starsteel', 'custom');

      expect(
        checkParagraphSpelling({
          db: dbA,
          paragraphId: 'p1',
          paragraphIndex: 1,
          text: 'She forged the starsteel blade.',
        })
      ).toEqual([]);

      // Book B still flags "starsteel"
      expect(
        checkParagraphSpelling({
          db: dbB,
          paragraphId: 'p1',
          paragraphIndex: 1,
          text: 'She forged the starsteel blade.',
        }).map((i) => i.word)
      ).toEqual(['starsteel']);

      // Removing from Book A dictionary flags it again
      removeWordFromBookDictionary(dbA, 'starsteel');
      expect(
        checkParagraphSpelling({
          db: dbA,
          paragraphId: 'p1',
          paragraphIndex: 1,
          text: 'She forged the starsteel blade.',
        }).map((i) => i.word)
      ).toEqual(['starsteel']);
    } finally {
      dbA.close();
      dbB.close();
    }
  });

  it('reports clear Java/JAR setup hints when LanguageTool is missing and filters dialogue fragments when fiction toggle is enabled', async () => {
    const noJavaLt = new LocalLanguageToolManager({
      userDataPath: tmpDir,
      javaDetector: async () => ({ available: false }),
    });
    const missingJavaStatus = await noJavaLt.ensureStatus({
      dictionaryLocale: 'en-US',
      languageToolEnabled: true,
      allowFragmentsInFiction: true,
    });
    expect(missingJavaStatus.state).toBe('missing-java');
    expect(missingJavaStatus.downloadHint).toContain('Java 17+');

    const noJarLt = new LocalLanguageToolManager({
      userDataPath: tmpDir,
      javaDetector: async () => ({ available: true, version: '21.0.1' }),
    });
    const missingJarStatus = await noJarLt.ensureStatus({
      dictionaryLocale: 'en-US',
      languageToolEnabled: true,
      allowFragmentsInFiction: true,
    });
    expect(missingJarStatus.state).toBe('missing-jar');
    expect(missingJarStatus.downloadHint).toContain('languagetool-server.jar');

    // Local fetcher test + dialogue fragment skipping toggle
    const requestedUrls: string[] = [];
    const text = '"Wait here." The guards walks toward the gate.';
    const fragOffset = text.indexOf('Wait here.');
    const gramOffset = text.indexOf('walks');

    const mockLt = new LocalLanguageToolManager({
      userDataPath: tmpDir,
      fetcher: async (url) => {
        requestedUrls.push(url);
        return {
          matches: [
            {
              message: 'Consider revising this sentence fragment.',
              shortMessage: 'Sentence fragment',
              offset: fragOffset,
              length: 'Wait here.'.length,
              replacements: [{ value: 'Please wait here.' }],
              rule: {
                id: 'SENTENCE_FRAGMENT',
                description: 'Sentence fragment',
                issueType: 'style',
              },
            },
            {
              message: 'Use "walk" with plural subject "guards".',
              shortMessage: 'Subject-verb agreement',
              offset: gramOffset,
              length: 'walks'.length,
              replacements: [{ value: 'walk' }],
              rule: {
                id: 'SUBJECT_VERB_AGREEMENT_PLURAL',
                description: 'Subject-verb agreement',
                issueType: 'grammar',
              },
            },
          ],
        };
      },
    });

    // With allowFragmentsInFiction: true -> fragment skipped, grammar agreement kept
    const fictionFiltered = await mockLt.checkParagraph({
      text,
      paragraphId: 'p1',
      paragraphIndex: 1,
      locale: 'en-US',
      allowFragmentsInFiction: true,
      overridePort: 8081,
    });
    expect(requestedUrls[0]).toBe('http://127.0.0.1:8081/v2/check');
    expect(fictionFiltered.map((i) => i.word)).toEqual(['walks']);
    expect(fictionFiltered[0].type).toBe('grammar');

    // With allowFragmentsInFiction: false -> both fragment and agreement error returned
    const strictGrammar = await mockLt.checkParagraph({
      text,
      paragraphId: 'p1',
      paragraphIndex: 1,
      locale: 'en-US',
      allowFragmentsInFiction: false,
      overridePort: 8081,
    });
    expect(strictGrammar.map((i) => i.word)).toEqual(['Wait here.', 'walks']);
  });

  it('runs offline spellchecking automatically on paragraph completion inside JobQueue without any LLM configured', async () => {
    const book = repo.createBook({ title: 'Queue Spellcheck', author: 'Author' });
    const sceneId = Object.keys(book.scenes)[0];
    const emitted: Array<{ sceneId: string; issues: SpellingIssue[] }> = [];

    const queue = new JobQueue({
      repo,
      getSpellGrammarSettings: () => ({
        dictionaryLocale: 'en-US',
        languageToolEnabled: false,
        allowFragmentsInFiction: true,
      }),
      onWritingIssuesChanged: (payload) => {
        emitted.push({ sceneId: payload.sceneId, issues: payload.issues });
      },
    });

    try {
      queue.syncParagraphs({
        bookId: book.id,
        sceneId,
        activePid: 'p1',
        paragraphs: [
          {
            pid: 'p1',
            idx: 1,
            text: 'Elena opened teh wooden chest carefully.',
          },
        ],
      });

      await queue.waitUntilIdle(book.id);

      expect(emitted.length).toBeGreaterThan(0);
      const lastEmitted = emitted[emitted.length - 1];
      expect(lastEmitted.issues.some((i) => i.word === 'teh')).toBe(true);

      const db = openBookDatabase(repo.bookFilePath(book.id));
      try {
        const persisted = getSceneWritingIssuesFromDb(db, sceneId);
        expect(persisted.some((i) => i.word === 'teh')).toBe(true);

        // Verify direct checkAndPersistParagraphWritingIssues clears issues when corrected
        const cleaned = await checkAndPersistParagraphWritingIssues({
          db,
          sceneId,
          paragraphId: 'p1',
          paragraphIndex: 1,
          text: 'Elena opened the wooden chest carefully.',
          sourceHash: 'clean-hash',
          settings: {
            dictionaryLocale: 'en-US',
            languageToolEnabled: false,
            allowFragmentsInFiction: true,
          },
        });
        expect(cleaned).toEqual([]);
      } finally {
        db.close();
      }
    } finally {
      queue.dispose();
    }
  });
});
