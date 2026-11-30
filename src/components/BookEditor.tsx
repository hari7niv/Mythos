import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Minus,
  Quote,
  Strikethrough,
  Type,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { TypographyPopover } from '@/components/TypographyPopover';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  CanonConflict,
  EditorWidthPreset,
  EntityRecord,
  ManuscriptFontId,
  SpellingIssue,
} from '@/types/studio';

interface BookEditorProps {
  typographyOpen?: boolean;
  setTypographyOpen?: (open: boolean) => void;
}

interface IssueSnapshot {
  conflicts: CanonConflict[];
  spellingIssues: SpellingIssue[];
}

interface ActiveIssuePopover {
  kind: 'conflict' | 'spelling';
  id: string;
  from: number;
  to: number;
  top: number;
  left: number;
}

const FONT_STACKS: Record<ManuscriptFontId, string> = {
  newsreader: "'Newsreader', Georgia, serif",
  literata: "'Literata', Georgia, serif",
  lora: "'Lora', Georgia, serif",
  merriweather: "'Merriweather', Georgia, serif",
  'source-serif': "'Source Serif 4', Georgia, serif",
  inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
  'jetbrains-mono': "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",
  system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
};

const WIDTH_CLASSES: Record<EditorWidthPreset, string> = {
  narrow: 'max-w-[560px]',
  medium: 'max-w-[680px]',
  wide: 'max-w-[800px]',
};

const inlineIssuesKey = new PluginKey('inlineIssues');

function findTermPositionsInBlock(
  blockNode: any,
  blockStartPos: number,
  term: string
): Array<{ from: number; to: number }> {
  if (!term) return [];
  const lowerTerm = term.toLowerCase();
  const segments: Array<{ text: string; pos: number }> = [];
  let fullText = '';

  blockNode.descendants((child: any, relPos: number) => {
    if (child.isText && child.text) {
      segments.push({ text: child.text, pos: blockStartPos + 1 + relPos });
      fullText += child.text;
    }
  });

  if (!fullText) return [];
  const lowerFull = fullText.toLowerCase();
  const results: Array<{ from: number; to: number }> = [];
  let searchFrom = 0;

  while (searchFrom < lowerFull.length) {
    const idx = lowerFull.indexOf(lowerTerm, searchFrom);
    if (idx === -1) break;

    const matchEnd = idx + lowerTerm.length;
    let docFrom = -1;
    let docTo = -1;
    let cursor = 0;

    for (const seg of segments) {
      const segEnd = cursor + seg.text.length;
      if (docFrom === -1 && idx >= cursor && idx < segEnd) {
        docFrom = seg.pos + (idx - cursor);
      }
      if (docTo === -1 && matchEnd > cursor && matchEnd <= segEnd) {
        docTo = seg.pos + (matchEnd - cursor);
      }
      cursor = segEnd;
    }

    if (docFrom !== -1 && docTo !== -1) {
      results.push({ from: docFrom, to: docTo });
    }
    searchFrom = matchEnd;
  }

  return results;
}

function buildIssueDecorations(doc: any, snapshot: IssueSnapshot): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node: any, pos: number) => {
    if (!node.isTextblock) return true;

    for (const conflict of snapshot.conflicts) {
      if (conflict.status !== 'contradiction') continue;
      const matches = findTermPositionsInBlock(node, pos, conflict.conflictingText);
      for (const m of matches) {
        decorations.push(
          Decoration.inline(m.from, m.to, {
            class: 'inline-issue-danger',
            'data-issue-kind': 'conflict',
            'data-issue-id': conflict.id,
            'data-from': String(m.from),
            'data-to': String(m.to),
          })
        );
      }
    }

    for (const issue of snapshot.spellingIssues) {
      const matches = findTermPositionsInBlock(node, pos, issue.word);
      for (const m of matches) {
        decorations.push(
          Decoration.inline(m.from, m.to, {
            class: 'inline-issue-warning',
            'data-issue-kind': 'spelling',
            'data-issue-id': issue.id,
            'data-from': String(m.from),
            'data-to': String(m.to),
          })
        );
      }
    }

    return false;
  });

  return DecorationSet.create(doc, decorations);
}

export const BookEditor: React.FC<BookEditorProps> = ({
  typographyOpen: controlledTypoOpen,
  setTypographyOpen: setControlledTypoOpen,
}) => {
  const {
    scenes,
    activeSceneId,
    entities,
    conflicts,
    editorMode,
    globalSettings,
    bookTypographyOverride,
    isSaving,
    lastSavedAt,
    selectScene,
    updateSceneContent,
    fixSpellingIssue,
    resolveConflictUpdateCanon,
    resolveConflictFixText,
    resolveConflictDisguise,
    openEntityDossier,
    highlightedParagraph,
  } = useStudioStore();

  const scene = scenes[activeSceneId];
  const editorWrapperRef = useRef<HTMLDivElement>(null);

  const [localTypoOpen, setLocalTypoOpen] = useState(false);
  const typoOpen = controlledTypoOpen ?? localTypoOpen;
  const setTypoOpen = setControlledTypoOpen ?? setLocalTypoOpen;

  const [ignoredIds, setIgnoredIds] = useState<Record<string, boolean>>({});
  const [selectionToolbarPos, setSelectionToolbarPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [issuePopover, setIssuePopover] = useState<ActiveIssuePopover | null>(null);

  const typography = bookTypographyOverride || globalSettings.typography;

  // Apply live typography settings via root CSS variables (zero inline color styles)
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--editor-font-family', FONT_STACKS[typography.fontFamily]);
    root.style.setProperty('--editor-font-size', `${typography.fontSize}px`);
    root.style.setProperty('--editor-line-height', String(typography.lineHeight));
    root.style.setProperty('--editor-p-spacing', `${typography.paragraphSpacing}em`);
    root.style.setProperty('--editor-text-align', typography.textAlign);
  }, [typography]);

  const activeConflicts = useMemo(
    () =>
      conflicts.filter(
        (c) =>
          c.sceneId === activeSceneId &&
          c.status === 'contradiction' &&
          !ignoredIds[c.id]
      ),
    [conflicts, activeSceneId, ignoredIds]
  );

  const activeSpellingIssues = useMemo(
    () => (scene?.spellingIssues || []).filter((i) => !ignoredIds[i.id]),
    [scene?.spellingIssues, ignoredIds]
  );

  const issuesSnapshotRef = useRef<IssueSnapshot>({
    conflicts: activeConflicts,
    spellingIssues: activeSpellingIssues,
  });
  issuesSnapshotRef.current = {
    conflicts: activeConflicts,
    spellingIssues: activeSpellingIssues,
  };

  const issuesExtension = useMemo(
    () =>
      Extension.create({
        name: 'inlineIssues',
        addProseMirrorPlugins() {
          return [
            new Plugin({
              key: inlineIssuesKey,
              state: {
                init: (_config, state) =>
                  buildIssueDecorations(state.doc, issuesSnapshotRef.current),
                apply: (tr, oldSet, _oldState, newState) => {
                  if (tr.docChanged || tr.getMeta('refreshIssues')) {
                    return buildIssueDecorations(
                      newState.doc,
                      issuesSnapshotRef.current
                    );
                  }
                  return oldSet;
                },
              },
              props: {
                decorations(state) {
                  return this.getState(state);
                },
              },
            }),
          ];
        },
      }),
    []
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Underline,
      Placeholder.configure({
        placeholder: 'Begin writing… Type / for blocks or @ to link a character.',
      }),
      issuesExtension,
    ],
    content: scene?.contentHtml || '',
    onUpdate: ({ editor: ed }) => {
      if (!scene) return;
      const html = ed.getHTML();
      updateSceneContent(scene.id, html);

      const { from } = ed.state.selection;
      const textBefore = ed.state.doc.textBetween(Math.max(0, from - 24), from, '\n');
      if (textBefore.endsWith('/')) {
        setSlashMenuOpen(true);
      } else if (slashMenuOpen && !textBefore.includes('/')) {
        setSlashMenuOpen(false);
      }

      const mentionMatch = textBefore.match(/@([a-zA-Z0-9\s]{0,16})$/);
      if (mentionMatch) {
        setMentionQuery(mentionMatch[1].toLowerCase());
      } else {
        setMentionQuery(null);
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      if (empty || from === to || !editorWrapperRef.current) {
        setSelectionToolbarPos(null);
        return;
      }
      const coords = ed.view.coordsAtPos(from);
      const wrapperRect = editorWrapperRef.current.getBoundingClientRect();
      setSelectionToolbarPos({
        top: Math.max(8, coords.top - wrapperRect.top - 48),
        left: Math.max(
          12,
          Math.min(wrapperRect.width - 280, coords.left - wrapperRect.left)
        ),
      });
    },
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta('refreshIssues', true));
  }, [editor, activeConflicts, activeSpellingIssues, activeSceneId]);

  useEffect(() => {
    if (editor && scene && editor.getHTML() !== scene.contentHtml) {
      editor.commands.setContent(scene.contentHtml, false);
    }
    setSelectionToolbarPos(null);
    setSlashMenuOpen(false);
    setMentionQuery(null);
    setIssuePopover(null);
  }, [activeSceneId, scene?.contentHtml, editor]);

  useEffect(() => {
    if (!highlightedParagraph || highlightedParagraph.sceneId !== activeSceneId) return;
    if (!editorWrapperRef.current) return;
    const paragraphs = editorWrapperRef.current.querySelectorAll('.ProseMirror p');
    const target = paragraphs[highlightedParagraph.paragraphIndex - 1] as
      | HTMLElement
      | undefined;
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('citation-flash');
      void target.offsetWidth;
      target.classList.add('citation-flash');
    }
  }, [highlightedParagraph, activeSceneId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIssuePopover(null);
        setSlashMenuOpen(false);
        setMentionQuery(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    const issueEl = target.closest('[data-issue-id]') as HTMLElement | null;
    if (issueEl && editorWrapperRef.current) {
      const kind = issueEl.getAttribute('data-issue-kind') as 'conflict' | 'spelling';
      const id = issueEl.getAttribute('data-issue-id') || '';
      const from = Number(issueEl.getAttribute('data-from') || '0');
      const to = Number(issueEl.getAttribute('data-to') || '0');
      const rect = issueEl.getBoundingClientRect();
      const wrapperRect = editorWrapperRef.current.getBoundingClientRect();

      setIssuePopover({
        kind,
        id,
        from,
        to,
        top: rect.bottom - wrapperRect.top + 8,
        left: Math.max(
          16,
          Math.min(wrapperRect.width - 320, rect.left - wrapperRect.left)
        ),
      });
      return;
    }

    if (issuePopover) {
      setIssuePopover(null);
    }

    const mentionEl = target.closest('[data-entity-id]') as HTMLElement | null;
    if (mentionEl && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      const entityId = mentionEl.getAttribute('data-entity-id');
      if (entityId) openEntityDossier(entityId);
    }
  };

  const insertEntityMention = (entity: EntityRecord) => {
    if (!editor) return;
    const { from } = editor.state.selection;
    const textBefore = editor.state.doc.textBetween(Math.max(0, from - 24), from, '\n');
    const match = textBefore.match(/@([a-zA-Z0-9\s]{0,16})$/);
    if (match) {
      const deleteFrom = from - match[0].length;
      editor
        .chain()
        .focus()
        .deleteRange({ from: deleteFrom, to: from })
        .insertContent(`@${entity.name} `)
        .run();
    }
    setMentionQuery(null);
  };

  const runSlashCommand = (cmd: 'h1' | 'epigraph' | 'break' | 'dateline') => {
    if (!editor) return;
    const { from } = editor.state.selection;
    editor.chain().focus().deleteRange({ from: Math.max(0, from - 1), to: from }).run();
    if (cmd === 'h1') {
      editor.chain().focus().toggleHeading({ level: 1 }).run();
    } else if (cmd === 'epigraph') {
      editor.chain().focus().toggleBlockquote().run();
    } else if (cmd === 'break') {
      editor.chain().focus().setHorizontalRule().run();
    } else if (cmd === 'dateline') {
      editor
        .chain()
        .focus()
        .insertContent(`<p><em>${scene?.dateline || 'Date — Location'}</em></p>`)
        .run();
    }
    setSlashMenuOpen(false);
  };

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    return Object.values(entities).filter((ent) =>
      ent.name.toLowerCase().includes(mentionQuery)
    );
  }, [mentionQuery, entities]);

  const activeConflict =
    issuePopover?.kind === 'conflict'
      ? activeConflicts.find((c) => c.id === issuePopover.id)
      : undefined;
  const activeSpelling =
    issuePopover?.kind === 'spelling'
      ? activeSpellingIssues.find((s) => s.id === issuePopover.id)
      : undefined;

  const handleAcceptConflictFix = async () => {
    if (!activeConflict || !issuePopover || !editor) return;
    const replacement = activeConflict.conflictingText.toLowerCase().includes('eyes')
      ? `${activeConflict.establishedValue.toLowerCase()} eyes`
      : activeConflict.establishedValue;

    editor
      .chain()
      .focus()
      .insertContentAt({ from: issuePopover.from, to: issuePopover.to }, replacement)
      .run();

    await resolveConflictFixText(activeConflict.id);
    setIgnoredIds((prev) => ({ ...prev, [activeConflict.id]: true }));
    setIssuePopover(null);
  };

  const handleUpdateStoryTrait = async () => {
    if (!activeConflict) return;
    await resolveConflictUpdateCanon(activeConflict.id);
    setIssuePopover(null);
  };

  const handleIgnoreConflict = async () => {
    if (!activeConflict) return;
    await resolveConflictDisguise(activeConflict.id);
    setIgnoredIds((prev) => ({ ...prev, [activeConflict.id]: true }));
    setIssuePopover(null);
  };

  const widthClass = WIDTH_CLASSES[typography.editorWidth];

  if (!scene) {
    const firstScene = Object.values(scenes)[0];
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 bg-bg text-center">
        <p className="text-sm text-text-muted">No scene is open right now.</p>
        {firstScene && (
          <button
            type="button"
            onClick={() => selectScene(firstScene.id)}
            className="px-3 py-1.5 rounded-control bg-accent text-bg text-sm font-medium hover:opacity-90 transition-opacity duration-ui"
          >
            Open {firstScene.title}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 h-full flex flex-col min-w-0 bg-bg overflow-hidden relative">
      {/* Quiet Editor Header Strip for Text & style */}
      <div className="h-10 px-6 flex items-center justify-end shrink-0">
        <button
          type="button"
          onClick={() => setTypoOpen(!typoOpen)}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs transition-colors duration-ui ${
            typoOpen
              ? 'bg-surface text-text'
              : 'text-text-muted hover:text-text hover:bg-surface'
          }`}
        >
          <Type className="w-4 h-4" strokeWidth={1.5} />
          <span>Text & style</span>
        </button>
      </div>

      <TypographyPopover open={typoOpen} onClose={() => setTypoOpen(false)} />

      {/* Scrollable Manuscript Canvas */}
      <div
        className="flex-1 overflow-y-auto px-6 sm:px-10 py-8 relative"
        onClick={handleEditorClick}
      >
        <div
          ref={editorWrapperRef}
          className={`relative w-full ${widthClass} mx-auto ${
            editorMode === 'typeset'
              ? 'px-10 py-12 rounded-surface border border-border bg-surface/40'
              : ''
          }`}
        >
          {/* Chapter Title & Quiet Scene Header */}
          <header className="mb-10">
            {scene.chapterNumber > 0 && scene.chapterNumber <= 15 && (
              <div className="text-xs font-medium text-text-muted mb-1 tabular-nums">
                Chapter {scene.chapterNumber}
              </div>
            )}
            <h1 className="font-serif text-xl font-semibold text-text">
              {scene.title}
            </h1>
            {scene.dateline && (
              <div className="mt-1.5 text-sm font-serif italic text-text-muted">
                {scene.dateline}
              </div>
            )}
            {scene.epigraph && (
              <blockquote className="mt-6 pl-4 border-l-2 border-border font-serif italic text-base text-text-muted">
                {scene.epigraph}
              </blockquote>
            )}
          </header>

          {/* Minimal Floating Selection Toolbar */}
          {selectionToolbarPos && editor && (
            <div
              className="absolute z-30 flex items-center gap-0.5 p-1 rounded-surface border border-border bg-bg shadow-float transition-opacity duration-ui"
              style={{
                top: `${selectionToolbarPos.top}px`,
                left: `${selectionToolbarPos.left}px`,
              }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <ToolbarBtn
                active={editor.isActive('bold')}
                onClick={() => editor.chain().focus().toggleBold().run()}
                title="Bold"
              >
                <Bold className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isActive('italic')}
                onClick={() => editor.chain().focus().toggleItalic().run()}
                title="Italic"
              >
                <Italic className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isActive('underline')}
                onClick={() => editor.chain().focus().toggleUnderline().run()}
                title="Underline"
              >
                <UnderlineIcon className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isActive('strike')}
                onClick={() => editor.chain().focus().toggleStrike().run()}
                title="Strikethrough"
              >
                <Strikethrough className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <div className="w-px h-4 mx-1 bg-border" />
              <ToolbarBtn
                active={editor.isActive('heading', { level: 1 })}
                onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                title="Heading 1"
              >
                <Heading1 className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isActive('heading', { level: 2 })}
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                title="Heading 2"
              >
                <Heading2 className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isActive('heading', { level: 3 })}
                onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                title="Heading 3"
              >
                <Heading3 className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={editor.isActive('blockquote')}
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
                title="Quote"
              >
                <Quote className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn
                active={false}
                onClick={() => editor.chain().focus().setHorizontalRule().run()}
                title="Scene break"
              >
                <Minus className="w-4 h-4" strokeWidth={1.5} />
              </ToolbarBtn>
            </div>
          )}

          {/* Compact 13px Slash Menu */}
          {slashMenuOpen && (
            <div className="mb-3 w-56 rounded-surface border border-border bg-bg shadow-float p-1 z-30 text-xs">
              <button
                type="button"
                onClick={() => runSlashCommand('h1')}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface transition-colors duration-ui"
              >
                Section heading
              </button>
              <button
                type="button"
                onClick={() => runSlashCommand('epigraph')}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface transition-colors duration-ui"
              >
                Epigraph or letter
              </button>
              <button
                type="button"
                onClick={() => runSlashCommand('dateline')}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface transition-colors duration-ui"
              >
                Scene dateline
              </button>
              <button
                type="button"
                onClick={() => runSlashCommand('break')}
                className="w-full text-left px-3 py-1.5 rounded-control text-text hover:bg-surface transition-colors duration-ui"
              >
                Scene break (* * *)
              </button>
            </div>
          )}

          {/* Compact 13px @Mention Menu */}
          {mentionQuery !== null && filteredMentions.length > 0 && (
            <div className="mb-3 w-56 rounded-surface border border-border bg-bg shadow-float p-1 z-30 text-xs">
              {filteredMentions.slice(0, 5).map((ent) => (
                <button
                  key={ent.id}
                  type="button"
                  onClick={() => insertEntityMention(ent)}
                  className="w-full flex items-center justify-between px-3 py-1.5 rounded-control text-text hover:bg-surface transition-colors duration-ui"
                >
                  <span className="truncate">{ent.name}</span>
                  <span className="text-xs text-text-muted capitalize">{ent.category}</span>
                </button>
              ))}
            </div>
          )}

          {/* ProseMirror Manuscript Editor */}
          <div
            className={`book-editor ${editorMode === 'typeset' ? 'typeset-mode' : ''} ${
              typography.firstLineIndent ? 'indent-first-line' : ''
            }`}
          >
            <EditorContent editor={editor} />
          </div>

          {/* Inline Issue Popover */}
          {issuePopover && (activeSpelling || activeConflict) && (
            <div
              role="dialog"
              aria-label={activeConflict ? 'Continuity suggestion' : 'Spelling suggestion'}
              className="absolute z-40 w-80 rounded-surface border border-border bg-bg shadow-float p-3 space-y-3 transition-all duration-ui"
              style={{
                top: `${issuePopover.top}px`,
                left: `${issuePopover.left}px`,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {activeSpelling && (
                <>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-warning">
                      Spelling & grammar
                    </div>
                    <p className="text-sm text-text">
                      Replace <span className="line-through text-text-muted">{activeSpelling.word}</span> with{' '}
                      <strong className="font-semibold">{activeSpelling.suggestion}</strong>
                    </p>
                    <p className="text-xs text-text-muted">{activeSpelling.rule}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        fixSpellingIssue(scene.id, activeSpelling.id);
                        setIssuePopover(null);
                      }}
                      className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIgnoredIds((prev) => ({ ...prev, [activeSpelling.id]: true }));
                        setIssuePopover(null);
                      }}
                      className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
                    >
                      Ignore
                    </button>
                  </div>
                </>
              )}

              {activeConflict && (
                <>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-danger">
                      Continuity check
                    </div>
                    <p className="text-sm text-text leading-snug">
                      {activeConflict.entityName}’s {activeConflict.attribute.toLowerCase()} was{' '}
                      <strong className="font-semibold">{activeConflict.establishedValue}</strong> in
                      Chapters {activeConflict.establishedFromChapter}–{activeConflict.establishedUntilChapter}.
                    </p>
                    <p className="text-xs text-text-muted">
                      Suggestion: change “{activeConflict.conflictingText}” to{' '}
                      {activeConflict.establishedValue.toLowerCase()} eyes, or update the story from Chapter{' '}
                      {activeConflict.chapterNumber}.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAcceptConflictFix}
                      className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
                    >
                      Accept “{activeConflict.establishedValue}”
                    </button>
                    <button
                      type="button"
                      onClick={handleUpdateStoryTrait}
                      className="px-3 py-1.5 rounded-control border border-border text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
                    >
                      Update story
                    </button>
                    <button
                      type="button"
                      onClick={handleIgnoreConflict}
                      className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
                    >
                      Ignore
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Quiet Bottom Status Line */}
      <footer className="h-9 px-6 flex items-center justify-center shrink-0">
        <div className={`w-full ${widthClass} flex items-center justify-between text-xs text-text-muted tabular-nums`}>
          <span>{scene.wordCount.toLocaleString()} words</span>
          <span>{isSaving ? 'Saving…' : lastSavedAt}</span>
        </div>
      </footer>
    </div>
  );
};

const ToolbarBtn: React.FC<{
  active: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}> = ({ active, onClick, title, children }) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    aria-label={title}
    className={`p-1.5 rounded-control transition-colors duration-ui ${
      active
        ? 'bg-surface text-text'
        : 'text-text-muted hover:text-text hover:bg-surface'
    }`}
  >
    {children}
  </button>
);
