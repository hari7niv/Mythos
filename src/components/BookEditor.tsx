import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Placeholder from '@tiptap/extension-placeholder';
import {
  AlertTriangle,
  Bold,
  BookOpen,
  Check,
  EyeOff,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Minus,
  Quote,
  SpellCheck,
  Strikethrough,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import type { EntityRecord, SpellingIssue } from '@/types/studio';

export const BookEditor: React.FC = () => {
  const {
    scenes,
    activeSceneId,
    entities,
    conflicts,
    editorMode,
    setEditorMode,
    updateSceneContent,
    fixSpellingIssue,
    resolveConflictUpdateCanon,
    resolveConflictFixText,
    resolveConflictDisguise,
    openEntityDossier,
    highlightedParagraph,
    highlightConflictWord,
  } = useStudioStore();

  const scene = scenes[activeSceneId];
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const editorWrapperRef = useRef<HTMLDivElement>(null);

  const [dropCap, setDropCap] = useState(true);
  const [selectionToolbarPos, setSelectionToolbarPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [activeSpellingPopover, setActiveSpellingPopover] = useState<SpellingIssue | null>(null);
  const [paragraphTops, setParagraphTops] = useState<Record<number, number>>({});

  const sceneConflicts = useMemo(
    () => conflicts.filter((c) => c.sceneId === activeSceneId),
    [conflicts, activeSceneId]
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Underline,
      Placeholder.configure({
        placeholder: 'Write your scene… Type / for structural blocks or @ to link an entity.',
      }),
    ],
    content: scene?.contentHtml || '',
    onUpdate: ({ editor: ed }) => {
      if (!scene) return;
      const html = ed.getHTML();
      updateSceneContent(scene.id, html);

      // Detect slash command or @mention trigger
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
        top: Math.max(8, coords.top - wrapperRect.top - 44),
        left: Math.max(12, Math.min(wrapperRect.width - 280, coords.left - wrapperRect.left)),
      });
    },
  });

  // Sync editor content when switching scenes
  useEffect(() => {
    if (editor && scene && editor.getHTML() !== scene.contentHtml) {
      editor.commands.setContent(scene.contentHtml, false);
    }
    setSelectionToolbarPos(null);
    setSlashMenuOpen(false);
    setMentionQuery(null);
    setActiveSpellingPopover(null);
  }, [activeSceneId, scene?.contentHtml, editor]);

  // Measure paragraph vertical offsets for aligned Margin Conflict Pins
  const recomputeParagraphPositions = useCallback(() => {
    if (!editorWrapperRef.current) return;
    const paragraphs = editorWrapperRef.current.querySelectorAll('.ProseMirror p');
    const wrapperRect = editorWrapperRef.current.getBoundingClientRect();
    const map: Record<number, number> = {};
    paragraphs.forEach((p, idx) => {
      const rect = p.getBoundingClientRect();
      map[idx + 1] = rect.top - wrapperRect.top;
    });
    setParagraphTops(map);
  }, []);

  useEffect(() => {
    const timer = setTimeout(recomputeParagraphPositions, 60);
    window.addEventListener('resize', recomputeParagraphPositions);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', recomputeParagraphPositions);
    };
  }, [activeSceneId, scene?.contentHtml, editorMode, recomputeParagraphPositions]);

  // Smooth scroll & flash when clicking a Citation badge or "Fix Text"
  useEffect(() => {
    if (!highlightedParagraph || highlightedParagraph.sceneId !== activeSceneId) return;
    if (!editorWrapperRef.current) return;
    const paragraphs = editorWrapperRef.current.querySelectorAll('.ProseMirror p');
    const target = paragraphs[highlightedParagraph.paragraphIndex - 1] as HTMLElement | undefined;
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('citation-flash');
      void target.offsetWidth;
      target.classList.add('citation-flash');
    }
  }, [highlightedParagraph, activeSceneId]);

  // Highlight conflicting text in editor when "Fix Text" is clicked
  useEffect(() => {
    if (!highlightConflictWord || highlightConflictWord.sceneId !== activeSceneId || !editor) return;
    const text = editor.getText();
    const idx = text.toLowerCase().indexOf(highlightConflictWord.word.toLowerCase());
    if (idx >= 0) {
      // Approximate selection in ProseMirror
      editor.commands.focus();
    }
  }, [highlightConflictWord, activeSceneId, editor]);

  // Cmd/Ctrl + Click on @Entity mentions inside prose
  const handleEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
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
      editor.chain().focus().insertContent(`<p><em>${scene?.dateline || 'Date — Location'}</em></p>`).run();
    }
    setSlashMenuOpen(false);
  };

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    return Object.values(entities).filter((ent) =>
      ent.name.toLowerCase().includes(mentionQuery)
    );
  }, [mentionQuery, entities]);

  if (!scene) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--ink-muted)' }}>
        Select a scene from the Manuscript Binder.
      </div>
    );
  }

  return (
    <div className="flex-1 h-full flex flex-col min-w-0 overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      {/* Top Micro-Ribbon */}
      <div
        className="h-9 px-4 border-b flex items-center justify-between text-[11.5px] shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          {/* View Mode Switch: Draft vs Typeset */}
          <div
            className="flex items-center p-0.5 rounded border"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-sidebar)' }}
          >
            <button
              onClick={() => setEditorMode('draft')}
              className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                editorMode === 'draft' ? 'shadow-sm' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                editorMode === 'draft'
                  ? { backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }
                  : { color: 'var(--ink-muted)' }
              }
            >
              <FileText className="w-3 h-3" />
              <span>Draft</span>
            </button>
            <button
              onClick={() => setEditorMode('typeset')}
              className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                editorMode === 'typeset' ? 'shadow-sm' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                editorMode === 'typeset'
                  ? { backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }
                  : { color: 'var(--ink-muted)' }
              }
            >
              <BookOpen className="w-3 h-3" />
              <span>Typeset Preview</span>
            </button>
          </div>

          {editorMode === 'typeset' && (
            <button
              onClick={() => setDropCap((d) => !d)}
              className="px-2 py-0.5 rounded border text-[11px]"
              style={{
                borderColor: 'var(--border-subtle)',
                color: dropCap ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              Drop Cap: {dropCap ? 'On' : 'Off'}
            </button>
          )}

          {/* Quick structural inserts */}
          <div className="hidden md:flex items-center gap-1 pl-2 border-l" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
              className="px-1.5 py-0.5 rounded hover:bg-black/5 dark:hover:bg-white/5 text-[11px]"
              style={{ color: 'var(--ink-muted)' }}
              title="Insert Epigraph / Letter Blockquote"
            >
              Epigraph
            </button>
            <button
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
              className="px-1.5 py-0.5 rounded hover:bg-black/5 dark:hover:bg-white/5 text-[11px]"
              style={{ color: 'var(--ink-muted)' }}
              title="Insert Ornamental Scene Break (* * *)"
            >
              * * *
            </button>
          </div>
        </div>

        {/* Scene Cast Quick-Links + Copy-Edit Counter */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="hidden lg:flex items-center gap-1">
            {scene.castIds.map((cid) => {
              const ent = entities[cid];
              if (!ent) return null;
              return (
                <button
                  key={cid}
                  onClick={() => openEntityDossier(cid)}
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] hover:opacity-80 transition-opacity"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--ink-primary)',
                  }}
                  title={`Open ${ent.name} Dossier (or Ctrl/Cmd + Click @mention)`}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: ent.color }} />
                  <span>{ent.name.split(' ')[0]}</span>
                </button>
              );
            })}
          </div>

          {scene.spellingIssues.length > 0 && (
            <button
              onClick={() => setActiveSpellingPopover(scene.spellingIssues[0])}
              className="flex items-center gap-1 px-2 py-0.5 rounded border border-canon-amber/40 bg-canon-amber/10 text-canon-amber text-[11px] font-medium"
              title="Surface-level spelling & grammar issues (one-click dictionary fix)"
            >
              <SpellCheck className="w-3 h-3" />
              <span>{scene.spellingIssues.length} Copy-Edit</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Scrollable Book Canvas + Margin Linter */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto px-6 md:px-10 py-10 relative"
        onClick={handleEditorClick}
      >
        <div className="max-w-[1040px] mx-auto flex gap-8 items-start">
          {/* Centered Book Column (68ch max line width) */}
          <div
            ref={editorWrapperRef}
            className={`relative w-full max-w-[68ch] mx-auto ${
              editorMode === 'typeset'
                ? 'px-10 py-12 border shadow-sm rounded-sm'
                : 'px-2'
            }`}
            style={
              editorMode === 'typeset'
                ? {
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }
                : undefined
            }
          >
            {/* Typeset Running Header */}
            {editorMode === 'typeset' && (
              <div
                className="flex items-center justify-between text-[10.5px] uppercase tracking-widest pb-6 mb-6 border-b font-sans"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
              >
                <span>{scene.chapterNumber > 0 ? `Chapter ${scene.chapterNumber}` : 'Front Matter'}</span>
                <span>{scene.title}</span>
              </div>
            )}

            {/* Chapter / Scene Header Block */}
            <div className="mb-8">
              {scene.chapterNumber > 0 && scene.chapterNumber <= 15 && (
                <div
                  className="text-[11px] font-sans font-semibold uppercase tracking-[0.18em] mb-1.5"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Chapter {scene.chapterNumber}
                </div>
              )}
              <h1
                className="font-serif text-[28px] font-semibold tracking-tight leading-tight mb-2"
                style={{ color: 'var(--ink-primary)' }}
              >
                {scene.title}
              </h1>
              <div
                className="text-[12px] font-serif italic"
                style={{ color: 'var(--ink-muted)' }}
              >
                {scene.dateline}
              </div>

              {scene.epigraph && (
                <blockquote
                  className="mt-5 pl-4 border-l-2 font-serif italic text-[14.5px] leading-relaxed"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
                >
                  {scene.epigraph}
                </blockquote>
              )}
            </div>

            {/* Floating Selection Toolbar (Bold, Italic, Underline, Strike, H1-H3, Quote, Break) */}
            {selectionToolbarPos && editor && (
              <div
                className="absolute z-30 flex items-center gap-0.5 px-1.5 py-1 rounded-md border shadow-md"
                style={{
                  top: `${selectionToolbarPos.top}px`,
                  left: `${selectionToolbarPos.left}px`,
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
                onMouseDown={(e) => e.preventDefault()}
              >
                <ToolbarBtn
                  active={editor.isActive('bold')}
                  onClick={() => editor.chain().focus().toggleBold().run()}
                  title="Bold"
                >
                  <Bold className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={editor.isActive('italic')}
                  onClick={() => editor.chain().focus().toggleItalic().run()}
                  title="Italic"
                >
                  <Italic className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={editor.isActive('underline')}
                  onClick={() => editor.chain().focus().toggleUnderline().run()}
                  title="Underline"
                >
                  <UnderlineIcon className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={editor.isActive('strike')}
                  onClick={() => editor.chain().focus().toggleStrike().run()}
                  title="Strikethrough"
                >
                  <Strikethrough className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <div className="w-px h-4 mx-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
                <ToolbarBtn
                  active={editor.isActive('heading', { level: 1 })}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                  title="Heading 1"
                >
                  <Heading1 className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={editor.isActive('heading', { level: 2 })}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                  title="Heading 2"
                >
                  <Heading2 className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={editor.isActive('heading', { level: 3 })}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                  title="Heading 3"
                >
                  <Heading3 className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={editor.isActive('blockquote')}
                  onClick={() => editor.chain().focus().toggleBlockquote().run()}
                  title="Epigraph / Letter Blockquote"
                >
                  <Quote className="w-3.5 h-3.5" />
                </ToolbarBtn>
                <ToolbarBtn
                  active={false}
                  onClick={() => editor.chain().focus().setHorizontalRule().run()}
                  title="Ornamental Scene Break (* * *)"
                >
                  <Minus className="w-3.5 h-3.5" />
                </ToolbarBtn>
              </div>
            )}

            {/* Slash Command Menu */}
            {slashMenuOpen && (
              <div
                className="mb-3 w-64 rounded-md border shadow-md p-1 z-30"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
                  Insert Structural Block
                </div>
                <button
                  onClick={() => runSlashCommand('h1')}
                  className="w-full text-left px-2 py-1.5 rounded text-[12px] hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Chapter / Section Header
                </button>
                <button
                  onClick={() => runSlashCommand('epigraph')}
                  className="w-full text-left px-2 py-1.5 rounded text-[12px] hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Epigraph / Letter Blockquote
                </button>
                <button
                  onClick={() => runSlashCommand('dateline')}
                  className="w-full text-left px-2 py-1.5 rounded text-[12px] hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Scene Dateline Stamp
                </button>
                <button
                  onClick={() => runSlashCommand('break')}
                  className="w-full text-left px-2 py-1.5 rounded text-[12px] hover:bg-black/5 dark:hover:bg-white/5"
                >
                  Ornamental Scene Break (* * *)
                </button>
              </div>
            )}

            {/* Quiet @Entity Autocomplete Popover */}
            {mentionQuery !== null && filteredMentions.length > 0 && (
              <div
                className="mb-3 w-64 rounded-md border shadow-md p-1 z-30"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
                  Link Canon Entity
                </div>
                {filteredMentions.slice(0, 5).map((ent) => (
                  <button
                    key={ent.id}
                    onClick={() => insertEntityMention(ent)}
                    className="w-full flex items-center justify-between px-2 py-1.5 rounded text-[12px] hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: ent.color }} />
                      <span>{ent.name}</span>
                    </span>
                    <span className="text-[10px] uppercase" style={{ color: 'var(--ink-muted)' }}>
                      {ent.category}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* TipTap ProseMirror Editor */}
            <div
              className={`book-editor ${editorMode === 'typeset' ? 'typeset-mode' : ''} ${
                dropCap && editorMode === 'typeset' ? 'drop-cap-active' : ''
              }`}
            >
              <EditorContent editor={editor} />
            </div>

            {/* Surface-Level Copy-Edit Popover (Spelling / Grammar Dictionary Fix Only) */}
            {(activeSpellingPopover || scene.spellingIssues.length > 0) && (
              <div
                className="mt-8 p-3 rounded border"
                style={{
                  backgroundColor: 'var(--bg-sidebar)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                    <SpellCheck className="w-3.5 h-3.5 text-canon-amber" />
                    <span>Copy-Edit Dictionary Checks (No Prose Rewrites)</span>
                  </div>
                  {activeSpellingPopover && (
                    <button
                      onClick={() => setActiveSpellingPopover(null)}
                      className="text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Collapse
                    </button>
                  )}
                </div>
                <div className="space-y-1.5">
                  {scene.spellingIssues.map((issue) => (
                    <div
                      key={issue.id}
                      className="flex items-center justify-between gap-3 px-2.5 py-1.5 rounded border text-[12px]"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="min-w-0">
                        <span className="font-mono text-[11px] mr-2" style={{ color: 'var(--ink-muted)' }}>
                          ¶{issue.paragraphIndex}
                        </span>
                        <span className="line-through text-canon-crimson mr-1.5">{issue.word}</span>
                        <span className="mr-2">→</span>
                        <strong className="text-canon-sage">{issue.suggestion}</strong>
                        <span className="ml-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          ({issue.rule})
                        </span>
                      </div>
                      <button
                        onClick={() => fixSpellingIssue(scene.id, issue.id)}
                        className="px-2 py-1 rounded border text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5 shrink-0"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        Apply Fix
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right Margin Column: Horizontally Aligned Canon Conflict Pins */}
          <div className="w-[270px] shrink-0 relative hidden xl:block min-h-[420px]">
            {sceneConflicts.map((conflict) => {
              const topOffset = paragraphTops[conflict.paragraphIndex] ?? 120;
              const isResolved = conflict.status === 'resolved';
              const isDisguise = conflict.status === 'disguise';

              return (
                <div
                  key={conflict.id}
                  className="absolute left-0 right-0 rounded-md border p-3 shadow-sm transition-all"
                  style={{
                    top: `${Math.max(0, topOffset - 6)}px`,
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: isResolved
                      ? '#15803D'
                      : isDisguise
                        ? '#D97706'
                        : '#DC2626',
                  }}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex items-center gap-1.5">
                      {isResolved ? (
                        <Check className="w-3.5 h-3.5 text-canon-sage shrink-0" />
                      ) : isDisguise ? (
                        <EyeOff className="w-3.5 h-3.5 text-canon-amber shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-canon-crimson shrink-0" />
                      )}
                      <span
                        className={`text-[11px] font-semibold uppercase tracking-wider ${
                          isResolved
                            ? 'text-canon-sage'
                            : isDisguise
                              ? 'text-canon-amber'
                              : 'text-canon-crimson'
                        }`}
                      >
                        {isResolved
                          ? 'Canon Updated'
                          : isDisguise
                            ? 'In-Universe Lie'
                            : `Conflict · ¶${conflict.paragraphIndex}`}
                      </span>
                    </div>
                  </div>

                  <p className="text-[12px] leading-snug mb-2.5" style={{ color: 'var(--ink-primary)' }}>
                    {conflict.note ? (
                      conflict.note
                    ) : (
                      <>
                        <strong>{conflict.entityName}’s {conflict.attribute}</strong> is{' '}
                        <strong className="text-canon-sage">{conflict.establishedValue}</strong>{' '}
                        (Ch. {conflict.establishedFromChapter}–{conflict.establishedUntilChapter}),
                        but this passage states{' '}
                        <strong className="text-canon-crimson">“{conflict.conflictingText}”</strong>.
                      </>
                    )}
                  </p>

                  {conflict.status === 'contradiction' && (
                    <div className="flex flex-col gap-1.5">
                      <button
                        onClick={() => resolveConflictUpdateCanon(conflict.id)}
                        className="w-full text-left px-2.5 py-1.5 rounded border text-[11px] font-medium hover:bg-canon-sage/10 transition-colors border-canon-sage/40 text-canon-sage"
                      >
                        Update Canon from Ch. {conflict.chapterNumber}
                      </button>
                      <button
                        onClick={() => resolveConflictFixText(conflict.id)}
                        className="w-full text-left px-2.5 py-1.5 rounded border text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-primary)' }}
                      >
                        Fix Text to “{conflict.establishedValue}”
                      </button>
                      <button
                        onClick={() => resolveConflictDisguise(conflict.id)}
                        className="w-full text-left px-2.5 py-1.5 rounded border text-[11px] font-medium hover:bg-canon-amber/10 transition-colors border-canon-amber/40 text-canon-amber"
                      >
                        Mark as Disguise / Lie
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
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
    onClick={onClick}
    title={title}
    className={`p-1.5 rounded transition-colors ${
      active ? 'bg-black/10 dark:bg-white/15' : 'hover:bg-black/5 dark:hover:bg-white/5'
    }`}
    style={{ color: 'var(--ink-primary)' }}
  >
    {children}
  </button>
);
