import type Database from 'better-sqlite3';
import type {
  SpellGrammarSettings,
  SpellingIssue,
} from '../../../src/types/studio';
import type { LocalLanguageToolManager } from './languageTool';
import {
  buildBookExclusionSet,
  checkParagraphSpelling,
} from './spellChecker';

export async function checkAndPersistParagraphWritingIssues(params: {
  db: Database.Database;
  sceneId: string;
  paragraphId: string;
  paragraphIndex: number;
  text: string;
  sourceHash: string;
  settings: SpellGrammarSettings;
  languageTool?: LocalLanguageToolManager | null;
}): Promise<SpellingIssue[]> {
  const {
    db,
    sceneId,
    paragraphId,
    paragraphIndex,
    text,
    sourceHash,
    settings,
    languageTool,
  } = params;

  const spellingIssues = checkParagraphSpelling({
    db,
    paragraphId,
    paragraphIndex,
    text,
    locale: settings.dictionaryLocale,
  });

  let grammarIssues: SpellingIssue[] = [];
  if (settings.languageToolEnabled && languageTool) {
    const status = await languageTool.ensureStatus(settings);
    if (status.state === 'ready') {
      const { ignoredRules } = buildBookExclusionSet(db);
      grammarIssues = await languageTool.checkParagraph({
        text,
        paragraphId,
        paragraphIndex,
        locale: settings.dictionaryLocale,
        allowFragmentsInFiction: settings.allowFragmentsInFiction,
        ignoredWordsOrRules: ignoredRules,
      });
    }
  }

  const combined = [...spellingIssues, ...grammarIssues];

  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM paragraph_writing_issues WHERE paragraph_id = ?`).run(
      paragraphId
    );
    const insertStmt = db.prepare(`
      INSERT INTO paragraph_writing_issues (
        id, scene_id, paragraph_id, paragraph_idx, source_hash,
        issue_type, word, offset, length, suggestions_json, rule, message
      ) VALUES (
        @id, @scene_id, @paragraph_id, @paragraph_idx, @source_hash,
        @issue_type, @word, @offset, @length, @suggestions_json, @rule, @message
      )
    `);
    for (const issue of combined) {
      insertStmt.run({
        id: issue.id,
        scene_id: sceneId,
        paragraph_id: paragraphId,
        paragraph_idx: paragraphIndex,
        source_hash: sourceHash,
        issue_type: issue.type,
        word: issue.word,
        offset: issue.offset ?? 0,
        length: issue.length ?? issue.word.length,
        suggestions_json: JSON.stringify(
          issue.suggestions && issue.suggestions.length > 0
            ? issue.suggestions
            : issue.suggestion
              ? [issue.suggestion]
              : []
        ),
        rule: issue.rule,
        message: issue.message || issue.rule,
      });
    }
  });
  tx();

  const allSceneIssues = getSceneWritingIssuesFromDb(db, sceneId);
  db.prepare(`UPDATE scenes SET spelling_issues_json = ? WHERE id = ?`).run(
    JSON.stringify(allSceneIssues),
    sceneId
  );
  return allSceneIssues;
}

export function getSceneWritingIssuesFromDb(
  db: Database.Database,
  sceneId: string
): SpellingIssue[] {
  const rows = db
    .prepare(
      `SELECT id, paragraph_id AS paragraphId, paragraph_idx AS paragraphIndex,
              issue_type AS type, word, offset, length, suggestions_json AS suggestionsJson,
              rule, message
       FROM paragraph_writing_issues
       WHERE scene_id = ?
       ORDER BY paragraph_idx ASC, offset ASC`
    )
    .all(sceneId) as Array<{
    id: string;
    paragraphId: string;
    paragraphIndex: number;
    type: 'spelling' | 'grammar';
    word: string;
    offset: number;
    length: number;
    suggestionsJson: string;
    rule: string;
    message: string;
  }>;

  return rows.map((r) => {
    let suggestions: string[] = [];
    try {
      suggestions = JSON.parse(r.suggestionsJson || '[]');
    } catch {
      suggestions = [];
    }
    return {
      id: r.id,
      paragraphId: r.paragraphId,
      paragraphIndex: r.paragraphIndex,
      word: r.word,
      offset: r.offset,
      length: r.length,
      suggestion: suggestions[0] || '',
      suggestions,
      rule: r.rule,
      message: r.message,
      type: r.type,
    };
  });
}

export async function recheckSceneWritingIssues(params: {
  db: Database.Database;
  sceneId: string;
  settings: SpellGrammarSettings;
  languageTool?: LocalLanguageToolManager | null;
}): Promise<SpellingIssue[]> {
  const { db, sceneId, settings, languageTool } = params;
  const paragraphs = db
    .prepare(
      `SELECT id, idx, text, text_hash AS textHash
       FROM paragraphs
       WHERE scene_id = ?
       ORDER BY idx ASC`
    )
    .all(sceneId) as Array<{
    id: string;
    idx: number;
    text: string;
    textHash: string;
  }>;

  for (const p of paragraphs) {
    await checkAndPersistParagraphWritingIssues({
      db,
      sceneId,
      paragraphId: p.id,
      paragraphIndex: p.idx,
      text: p.text,
      sourceHash: p.textHash,
      settings,
      languageTool,
    });
  }

  return getSceneWritingIssuesFromDb(db, sceneId);
}
