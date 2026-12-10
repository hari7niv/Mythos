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
  Clock,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Minus,
  Quote,
  Strikethrough,
  Type,
  Underline as UnderlineIcon,
  X,
} from 'lucide-react';
import { TypographyPopover } from '@/components/TypographyPopover';
import {
  StableParagraphId,
  extractEditorParagraphs,
} from '@/extensions/StableParagraphId';
import { entitiesBridge } from '@/services/entitiesBridge';
import { jobsBridge } from '@/services/jobsBridge';
import { loreBridge } from '@/services/loreBridge';
import { modelsBridge } from '@/services/modelsBridge';
import { defaultStoryTime, storyTimeBridge } from '@/services/storyTimeBridge';
import { writingBridge } from '@/services/writingBridge';
import { useStudioStore } from '@/store/useStudioStore';
import type {
  BookScanProgress,
  CanonConflict,
  EditorWidthPreset,
  EntityRecord,
  JobQueueSnapshot,
  ManuscriptFontId,
  ProviderHealth,
  SceneTimeMode,
  SceneTimeSuggestion,
  SpellingIssue,
  SuggestedEntity,
  WarmupStatus,
} from '@/types/studio';

interface BookEditorProps {
  typographyOpen?: boolean;
  setTypographyOpen?: (open: boolean) => void;
  modelHealth?: ProviderHealth | null;
  modelsConfigured?: boolean;
  onOpenModels?: () => void;
  onOpenWritingSettings?: () => void;
  onOpenScanBook?: () => void;
}

interface IssueSnapshot {
  conflicts: CanonConflict[];
  spellingIssues: SpellingIssue[];
}

interface ActiveIssuePopover {
  kind: 'conflict' | 'spelling' | 'grammar';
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
  term: string,
  wholeWord = false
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

  const isWordChar = (ch: string | undefined) =>
    Boolean(ch && /[A-Za-z0-9À-ÖØ-öø-ÿ'’_-]/.test(ch));

  while (searchFrom < lowerFull.length) {
    const idx = lowerFull.indexOf(lowerTerm, searchFrom);
    if (idx === -1) break;

    const matchEnd = idx + lowerTerm.length;
    if (
      wholeWord &&
      (isWordChar(lowerFull[idx - 1]) || isWordChar(lowerFull[matchEnd]))
    ) {
      searchFrom = idx + 1;
      continue;
    }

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
  let blockParagraphIdx = 0;

  doc.descendants((node: any, pos: number) => {
    if (!node.isTextblock) return true;
    blockParagraphIdx += 1;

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
      if (issue.paragraphIndex > 0 && issue.paragraphIndex !== blockParagraphIdx) {
        continue;
      }
      const matches = findTermPositionsInBlock(
        node,
        pos,
        issue.word,
        issue.type === 'spelling'
      );
      for (const m of matches) {
        decorations.push(
          Decoration.inline(m.from, m.to, {
            class:
              issue.type === 'grammar'
                ? 'inline-issue-grammar'
                : 'inline-issue-warning',
            'data-issue-kind': issue.type,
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
  modelHealth,
  modelsConfigured = true,
  onOpenModels,
  onOpenWritingSettings,
  onOpenScanBook,
}) => {
  const {
    currentBookId,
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
    placeSceneTime,
    updateSceneContent,
    setSceneWritingIssues,
    addWordToDictionary,
    ignoreWritingIssue,
    setConflicts,
    resolveConflictUpdateCanon,
    resolveConflictFixText,
    resolveConflictIgnore,
    resolveConflictDismissMaybe,
    openEntityDossier,
    jumpToCitation,
    highlightedParagraph,
  } = useStudioStore();

  const scene = scenes[activeSceneId];
  const editorWrapperRef = useRef<HTMLDivElement>(null);
  const idleSyncTimerRef = useRef<number | null>(null);
  const lastSyncedSigRef = useRef<string>('');
  const dirtyForSyncRef = useRef<boolean>(false);
  const analysisModeRef = useRef<'live' | 'on-chapter-save'>(
    globalSettings.analysisMode ?? 'live'
  );
  analysisModeRef.current = globalSettings.analysisMode ?? 'live';

  const [localTypoOpen, setLocalTypoOpen] = useState(false);
  const typoOpen = controlledTypoOpen ?? localTypoOpen;
  const setTypoOpen = setControlledTypoOpen ?? setLocalTypoOpen;

  const [activityOpen, setActivityOpen] = useState(false);
  const [jobSnapshot, setJobSnapshot] = useState<JobQueueSnapshot | null>(null);
  const [warmupStatus, setWarmupStatus] = useState<WarmupStatus | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [testingSlowModel, setTestingSlowModel] = useState(false);
  const [slowTestNote, setSlowTestNote] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<BookScanProgress | null>(null);
  const [suggestedEntities, setSuggestedEntities] = useState<SuggestedEntity[]>([]);
  const [mergeTargetBySug, setMergeTargetBySug] = useState<Record<string, string>>({});
  const [suggestedTrayOpen, setSuggestedTrayOpen] = useState(true);
  const [maybeOpen, setMaybeOpen] = useState(false);

  // "When" scene time controls & suggestion chip
  const [whenMenuOpen, setWhenMenuOpen] = useState(false);
  const [anchorPickerMode, setAnchorPickerMode] = useState<
    'flashback' | 'flashforward' | null
  >(null);
  const [anchorRelation, setAnchorRelation] = useState<'before' | 'after'>('before');
  const [anchorTargetId, setAnchorTargetId] = useState<string>('');
  const [timeSuggestions, setTimeSuggestions] = useState<
    Record<string, SceneTimeSuggestion>
  >({});
  const [dismissedSuggestions, setDismissedSuggestions] = useState<
    Record<string, boolean>
  >({});
  const whenRef = useRef<HTMLDivElement>(null);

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
          !c.isMaybe &&
          !ignoredIds[c.id]
      ),
    [conflicts, activeSceneId, ignoredIds]
  );

  const maybeConflicts = useMemo(
    () =>
      conflicts.filter(
        (c) =>
          c.sceneId === activeSceneId &&
          c.status === 'contradiction' &&
          Boolean(c.isMaybe) &&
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

  const getActivePid = (ed: any): string | null => {
    try {
      const { $from } = ed.state.selection;
      for (let d = $from.depth; d >= 0; d--) {
        const node = $from.node(d);
        if (node?.attrs?.pid) return String(node.attrs.pid);
      }
    } catch {
      // Ignore selection error
    }
    return null;
  };

  const flushParagraphSync = (ed: any, force = false) => {
    if (idleSyncTimerRef.current !== null) {
      window.clearTimeout(idleSyncTimerRef.current);
      idleSyncTimerRef.current = null;
    }
    if (!currentBookId || !scene || !ed || ed.isDestroyed) return;
    if (!force && !dirtyForSyncRef.current) return;

    const paragraphs = extractEditorParagraphs(ed.state.doc);
    const sig = `${scene.id}::${paragraphs
      .map((p) => `${p.pid}:${p.idx}:${p.text}`)
      .join('\n')}`;
    dirtyForSyncRef.current = false;
    if (!force && sig === lastSyncedSigRef.current) return;
    lastSyncedSigRef.current = sig;

    jobsBridge
      .syncParagraphs({
        bookId: currentBookId,
        sceneId: scene.id,
        activePid: getActivePid(ed),
        paragraphs,
      })
      .then(setJobSnapshot)
      .catch(() => {});
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Underline,
      Placeholder.configure({
        placeholder: 'Begin writing… Type / for blocks or @ to link a character.',
      }),
      StableParagraphId,
      issuesExtension,
    ],
    content: scene?.contentHtml || '',
    editorProps: {
      handleKeyDown: (_view, event) => {
        if (
          event.key === 'Enter' &&
          editorRef.current &&
          analysisModeRef.current === 'live'
        ) {
          const ed = editorRef.current;
          window.setTimeout(() => {
            dirtyForSyncRef.current = true;
            flushParagraphSync(ed, true);
          }, 25);
        }
        return false;
      },
    },
    onBlur: ({ editor: ed }) => {
      flushParagraphSync(ed);
    },
    onUpdate: ({ editor: ed }) => {
      if (!scene) return;
      const html = ed.getHTML();
      updateSceneContent(scene.id, html);

      // Paragraph change detection: 2s idle after typing in live mode (deferred until chapter save otherwise)
      dirtyForSyncRef.current = true;
      if (idleSyncTimerRef.current !== null) {
        window.clearTimeout(idleSyncTimerRef.current);
        idleSyncTimerRef.current = null;
      }
      if (analysisModeRef.current === 'live') {
        idleSyncTimerRef.current = window.setTimeout(() => {
          flushParagraphSync(ed);
        }, 2000);
      }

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

  const editorRef = useRef<any>(null);
  editorRef.current = editor;

  // Subscribe to background job queue status, warm-up status & scene time suggestions
  useEffect(() => {
    modelsBridge.getWarmupStatus().then(setWarmupStatus).catch(() => {});
    const unsubWarmup = modelsBridge.onWarmupStatus((st) => {
      setWarmupStatus(st);
    });
    if (!currentBookId) return () => unsubWarmup();
    jobsBridge.getStatus(currentBookId).then(setJobSnapshot).catch(() => {});
    jobsBridge.getBookScanProgress(currentBookId).then(setScanProgress).catch(() => {});
    const unsubJobs = jobsBridge.onStatusChanged((snap) => {
      if (snap.bookId === currentBookId) {
        setJobSnapshot(snap);
        if (snap.warmupState) {
          setWarmupStatus(snap.warmupState);
        }
      }
    });
    const unsubScan = jobsBridge.onScanProgress((ev) => {
      if (ev.bookId === currentBookId) {
        setScanProgress(ev);
      }
    });
    const unsubTime = storyTimeBridge.onTimeSuggestion((suggestion) => {
      if (suggestion.bookId === currentBookId) {
        setTimeSuggestions((prev) => ({
          ...prev,
          [suggestion.sceneId]: suggestion,
        }));
      }
    });
    entitiesBridge
      .getSuggested(currentBookId)
      .then(setSuggestedEntities)
      .catch(() => {});
    const unsubSuggested = entitiesBridge.onSuggestedChanged((payload) => {
      if (payload.bookId === currentBookId) {
        setSuggestedEntities(payload.suggested);
        if (payload.suggested.length > 0) setSuggestedTrayOpen(true);
      }
    });
    loreBridge
      .getIssues(currentBookId)
      .then((list) => {
        if (list) setConflicts(currentBookId, list);
      })
      .catch(() => {});
    const unsubIssues = loreBridge.onIssuesChanged((payload) => {
      if (payload.bookId === currentBookId) {
        setConflicts(payload.bookId, payload.issues);
      }
    });
    const unsubWriting = writingBridge.onIssuesChanged((payload) => {
      if (payload.bookId === currentBookId) {
        setSceneWritingIssues(payload.bookId, payload.sceneId, payload.issues);
      }
    });
    return () => {
      unsubWarmup();
      unsubJobs();
      unsubScan();
      unsubTime();
      unsubSuggested();
      unsubIssues();
      unsubWriting();
      if (idleSyncTimerRef.current !== null) {
        window.clearTimeout(idleSyncTimerRef.current);
      }
    };
  }, [currentBookId, setConflicts, setSceneWritingIssues]);

  // Tick elapsed timer every 1s only while Activity is open and a job is running
  useEffect(() => {
    if (!activityOpen || (jobSnapshot?.runningCount || 0) === 0) return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activityOpen, jobSnapshot?.runningCount]);

  useEffect(() => {
    if (!currentBookId || !activeSceneId) return;
    writingBridge
      .getSceneIssues(currentBookId, activeSceneId)
      .then((list) => {
        if (list.length > 0) {
          setSceneWritingIssues(currentBookId, activeSceneId, list);
        }
      })
      .catch(() => {});
  }, [currentBookId, activeSceneId, setSceneWritingIssues]);

  useEffect(() => {
    if (!whenMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (whenRef.current && !whenRef.current.contains(e.target as Node)) {
        setWhenMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [whenMenuOpen]);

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
      const kind = issueEl.getAttribute('data-issue-kind') as
        | 'conflict'
        | 'spelling'
        | 'grammar';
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
    issuePopover &&
    (issuePopover.kind === 'spelling' || issuePopover.kind === 'grammar')
      ? activeSpellingIssues.find((s) => s.id === issuePopover.id)
      : undefined;

  const spellingCount = activeSpellingIssues.filter(
    (i) => i.type === 'spelling'
  ).length;
  const grammarCount = activeSpellingIssues.filter(
    (i) => i.type === 'grammar'
  ).length;

  const applyWritingSuggestion = (replacement: string) => {
    if (!activeSpelling || !issuePopover || !editor || !scene) return;
    editor
      .chain()
      .focus()
      .insertContentAt(
        { from: issuePopover.from, to: issuePopover.to },
        replacement
      )
      .run();
    if (currentBookId) {
      setSceneWritingIssues(
        currentBookId,
        scene.id,
        scene.spellingIssues.filter((i) => i.id !== activeSpelling.id)
      );
    }
    setIssuePopover(null);
    window.setTimeout(() => {
      if (editorRef.current) {
        dirtyForSyncRef.current = true;
        flushParagraphSync(editorRef.current, true);
      }
    }, 30);
  };

  const computeSuggestionReplacement = (c: CanonConflict): string => {
    if (c.suggestedFix && c.suggestedFix.trim()) {
      return c.suggestedFix.trim();
    }
    if (c.conflictingText.toLowerCase().includes('eyes')) {
      return `${c.establishedValue.toLowerCase()} eyes`;
    }
    return c.establishedValue || c.conflictingText;
  };

  const applySuggestionTextForConflict = async (
    c: CanonConflict,
    range?: { from: number; to: number }
  ) => {
    if (!editor) return;
    const replacement = computeSuggestionReplacement(c);
    let targetRange = range;

    if (!targetRange && c.conflictingText) {
      editor.state.doc.descendants((node: any, pos: number) => {
        if (targetRange || !node.isTextblock) return false;
        const matches = findTermPositionsInBlock(node, pos, c.conflictingText);
        if (matches.length > 0) {
          targetRange = matches[0];
          return false;
        }
        return false;
      });
    }

    if (targetRange) {
      editor
        .chain()
        .focus()
        .insertContentAt({ from: targetRange.from, to: targetRange.to }, replacement)
        .run();
    }

    await resolveConflictFixText(c.id);
    setIgnoredIds((prev) => ({ ...prev, [c.id]: true }));
    if (issuePopover?.id === c.id) {
      setIssuePopover(null);
    }
  };

  const handleAcceptConflictFix = async () => {
    if (!activeConflict || !issuePopover) return;
    await applySuggestionTextForConflict(activeConflict, {
      from: issuePopover.from,
      to: issuePopover.to,
    });
  };

  const handleUpdateStoryTrait = async () => {
    if (!activeConflict) return;
    await resolveConflictUpdateCanon(activeConflict.id);
    setIssuePopover(null);
  };

  const handleIgnoreConflict = async () => {
    if (!activeConflict) return;
    await resolveConflictIgnore(activeConflict.id);
    setIgnoredIds((prev) => ({ ...prev, [activeConflict.id]: true }));
    setIssuePopover(null);
  };

  const widthClass = WIDTH_CLASSES[typography.editorWidth];

  const timeMode: SceneTimeMode = scene?.timeMode || 'present';
  const whenButtonLabel =
    timeMode === 'flashback'
      ? 'Earlier'
      : timeMode === 'flashforward'
        ? 'Later'
        : timeMode === 'dream'
          ? 'Dream'
          : 'Now';

  const activeSuggestion =
    scene &&
    timeSuggestions[scene.id] &&
    !dismissedSuggestions[scene.id] &&
    timeSuggestions[scene.id].mode !== timeMode
      ? timeSuggestions[scene.id]
      : null;

  const anchorCandidates = useMemo(() => {
    return Object.values(scenes)
      .filter((s) => s.id !== activeSceneId)
      .sort(
        (a, b) =>
          (a.storyTime ?? defaultStoryTime(a.chapterNumber, a.sequenceIndex)) -
            (b.storyTime ?? defaultStoryTime(b.chapterNumber, b.sequenceIndex)) ||
          a.sequenceIndex - b.sequenceIndex
      );
  }, [scenes, activeSceneId]);

  const openAnchorPicker = (mode: 'flashback' | 'flashforward') => {
    setWhenMenuOpen(false);
    setAnchorPickerMode(mode);
    setAnchorRelation(mode === 'flashback' ? 'before' : 'after');
    setAnchorTargetId(anchorCandidates[0]?.id || '');
  };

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
      {/* Quiet Editor Header Strip for When & Text & style */}
      <div className="h-10 px-6 flex items-center justify-end gap-2 shrink-0">
        <div className="relative" ref={whenRef}>
          <button
            type="button"
            onClick={() => setWhenMenuOpen((o) => !o)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-control text-xs transition-colors duration-ui ${
              whenMenuOpen || timeMode !== 'present'
                ? 'bg-surface text-text'
                : 'text-text-muted hover:text-text hover:bg-surface'
            }`}
            title="When this scene happens in story time"
          >
            <Clock className="w-4 h-4" strokeWidth={1.5} />
            <span>When: {whenButtonLabel}</span>
          </button>

          {whenMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-1 w-60 rounded-surface border border-border bg-bg shadow-float p-1 z-40 text-xs space-y-0.5"
            >
              <button
                type="button"
                onClick={() => {
                  setWhenMenuOpen(false);
                  placeSceneTime(scene.id, 'present');
                }}
                className="w-full text-left px-3 py-2 rounded-control hover:bg-surface"
              >
                <div className="font-medium text-text">Now</div>
                <div className="text-text-muted">Follows the story</div>
              </button>
              <button
                type="button"
                onClick={() => openAnchorPicker('flashback')}
                className="w-full text-left px-3 py-2 rounded-control hover:bg-surface"
              >
                <div className="font-medium text-text">Earlier</div>
                <div className="text-text-muted">Flashback before or after a scene</div>
              </button>
              <button
                type="button"
                onClick={() => openAnchorPicker('flashforward')}
                className="w-full text-left px-3 py-2 rounded-control hover:bg-surface"
              >
                <div className="font-medium text-text">Later</div>
                <div className="text-text-muted">Flash-forward before or after a scene</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setWhenMenuOpen(false);
                  placeSceneTime(scene.id, 'dream');
                }}
                className="w-full text-left px-3 py-2 rounded-control hover:bg-surface"
              >
                <div className="font-medium text-text">Dream or vision</div>
                <div className="text-text-muted">Non-literal or imagined scene</div>
              </button>
            </div>
          )}
        </div>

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

      {/* Dismissible Scene Time Suggestion Chip */}
      {activeSuggestion && (
        <div className="px-6 pb-2 flex justify-center shrink-0">
          <div className={`w-full ${widthClass} flex items-center justify-between gap-3 px-3 py-2 rounded-surface border border-border bg-surface text-xs`}>
            <span className="text-text">
              This looks like a{' '}
              {activeSuggestion.mode === 'flashback'
                ? 'flashback'
                : activeSuggestion.mode === 'flashforward'
                  ? 'flash-forward'
                  : 'dream or vision'}
              .{' '}
              {activeSuggestion.mode === 'flashback'
                ? 'Place it earlier?'
                : activeSuggestion.mode === 'flashforward'
                  ? 'Place it later?'
                  : 'Mark as dream?'}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (
                    activeSuggestion.mode === 'flashback' ||
                    activeSuggestion.mode === 'flashforward'
                  ) {
                    openAnchorPicker(activeSuggestion.mode);
                  } else {
                    placeSceneTime(scene.id, activeSuggestion.mode);
                  }
                  setDismissedSuggestions((p) => ({ ...p, [scene.id]: true }));
                }}
                className="font-medium text-accent hover:underline"
              >
                {activeSuggestion.mode === 'flashback'
                  ? 'Place earlier'
                  : activeSuggestion.mode === 'flashforward'
                    ? 'Place later'
                    : 'Mark as dream'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setDismissedSuggestions((p) => ({ ...p, [scene.id]: true }))
                }
                aria-label="Dismiss suggestion"
                className="p-0.5 rounded-control text-text-muted hover:text-text"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Anchor Picker Modal for Earlier / Later Placement */}
      {anchorPickerMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-4"
          onClick={() => setAnchorPickerMode(null)}
        >
          <form
            role="dialog"
            aria-label="Place scene in story time"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!anchorTargetId) return;
              const anchor =
                anchorRelation === 'before'
                  ? { before: anchorTargetId }
                  : { after: anchorTargetId };
              await placeSceneTime(scene.id, anchorPickerMode, anchor);
              setAnchorPickerMode(null);
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-surface border border-border bg-bg shadow-float p-5 space-y-4 text-sm"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-text">
                {anchorPickerMode === 'flashback'
                  ? 'Place flashback earlier'
                  : 'Place flash-forward later'}
              </h2>
              <button
                type="button"
                onClick={() => setAnchorPickerMode(null)}
                aria-label="Close"
                className="p-1 rounded-control text-text-muted hover:text-text hover:bg-surface"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-surface bg-surface text-xs">
                <button
                  type="button"
                  onClick={() => setAnchorRelation('before')}
                  className={`py-1.5 rounded-control font-medium transition-colors duration-ui ${
                    anchorRelation === 'before'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  Before scene
                </button>
                <button
                  type="button"
                  onClick={() => setAnchorRelation('after')}
                  className={`py-1.5 rounded-control font-medium transition-colors duration-ui ${
                    anchorRelation === 'after'
                      ? 'bg-bg text-text shadow-sm'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  After scene
                </button>
              </div>

              <label className="block space-y-1">
                <span className="text-xs text-text-muted">Reference scene</span>
                <select
                  value={anchorTargetId}
                  onChange={(e) => setAnchorTargetId(e.target.value)}
                  className="w-full px-3 py-2 rounded-control border border-border bg-surface text-sm text-text outline-none"
                >
                  {anchorCandidates.map((cand) => (
                    <option key={cand.id} value={cand.id}>
                      {cand.chapterNumber > 0 ? `Ch. ${cand.chapterNumber}: ` : ''}
                      {cand.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAnchorPickerMode(null)}
                className="px-3 py-1.5 rounded-control text-xs font-medium text-text-muted hover:text-text hover:bg-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!anchorTargetId}
                className="px-4 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 disabled:opacity-50"
              >
                Place scene
              </button>
            </div>
          </form>
        </div>
      )}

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
            {(scene.chapterNumber > 0 && scene.chapterNumber <= 15) ||
            timeMode !== 'present' ? (
              <div className="flex items-center gap-2 text-xs font-medium text-text-muted mb-1 tabular-nums">
                {scene.chapterNumber > 0 && scene.chapterNumber <= 15 && (
                  <span>Chapter {scene.chapterNumber}</span>
                )}
                {timeMode !== 'present' && (
                  <span>
                    {scene.chapterNumber > 0 && scene.chapterNumber <= 15 ? '· ' : ''}
                    {timeMode === 'flashback'
                      ? 'Flashback'
                      : timeMode === 'flashforward'
                        ? 'Flash-forward'
                        : 'Dream'}
                  </span>
                )}
              </div>
            ) : null}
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
                    <div
                      className={`text-xs font-medium ${
                        activeSpelling.type === 'grammar'
                          ? 'text-accent'
                          : 'text-warning'
                      }`}
                    >
                      {activeSpelling.type === 'grammar' ? 'Grammar' : 'Spelling'}
                    </div>
                    <p className="text-sm text-text">
                      {activeSpelling.suggestion ? (
                        <>
                          Replace{' '}
                          <span className="line-through text-text-muted">
                            {activeSpelling.word}
                          </span>{' '}
                          with{' '}
                          <strong className="font-semibold">
                            {activeSpelling.suggestion}
                          </strong>
                        </>
                      ) : (
                        <span>
                          Check <strong className="font-semibold">{activeSpelling.word}</strong>
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-text-muted">
                      {activeSpelling.message || activeSpelling.rule}
                    </p>
                  </div>

                  {activeSpelling.suggestions &&
                    activeSpelling.suggestions.length > 1 && (
                      <div className="flex flex-wrap gap-1.5">
                        {activeSpelling.suggestions.map((sug) => (
                          <button
                            key={sug}
                            type="button"
                            onClick={() => applyWritingSuggestion(sug)}
                            className="px-2 py-1 rounded-control border border-border bg-surface text-xs text-text hover:bg-border/60 transition-colors duration-ui"
                          >
                            {sug}
                          </button>
                        ))}
                      </div>
                    )}

                  <div className="flex flex-wrap items-center gap-2">
                    {activeSpelling.suggestion && (
                      <button
                        type="button"
                        onClick={() =>
                          applyWritingSuggestion(activeSpelling.suggestion)
                        }
                        className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
                      >
                        Accept
                      </button>
                    )}
                    {activeSpelling.type === 'spelling' && (
                      <button
                        type="button"
                        onClick={() => {
                          void addWordToDictionary(
                            scene.id,
                            activeSpelling.id,
                            activeSpelling.word
                          );
                          setIssuePopover(null);
                        }}
                        className="px-3 py-1.5 rounded-control border border-border text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
                      >
                        Add to dictionary
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setIgnoredIds((prev) => ({
                          ...prev,
                          [activeSpelling.id]: true,
                        }));
                        void ignoreWritingIssue(
                          scene.id,
                          activeSpelling.id,
                          activeSpelling.word,
                          activeSpelling.rule
                        );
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
                      {activeConflict.note ||
                        `${activeConflict.entityName}’s ${activeConflict.attribute.toLowerCase()} was ${activeConflict.establishedValue} in Chapters ${activeConflict.establishedFromChapter}–${activeConflict.establishedUntilChapter}.`}
                    </p>
                    <p className="text-xs text-text-muted">
                      Suggestion: replace “{activeConflict.conflictingText}” with “
                      {computeSuggestionReplacement(activeConflict)}”.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAcceptConflictFix}
                      className="px-3 py-1.5 rounded-control bg-accent text-bg text-xs font-medium hover:opacity-90 transition-opacity duration-ui"
                    >
                      Apply suggestion text
                    </button>
                    <button
                      type="button"
                      onClick={handleUpdateStoryTrait}
                      className="px-3 py-1.5 rounded-control border border-border text-xs font-medium text-text hover:bg-surface transition-colors duration-ui"
                    >
                      Update canon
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

          {/* Margin Continuity Cards & Quiet "Maybe" List */}
          {(activeConflicts.length > 0 || maybeConflicts.length > 0) && (
            <aside
              aria-label="Continuity margin notes"
              className="mt-8 xl:mt-0 xl:absolute xl:top-24 xl:left-full xl:ml-6 xl:w-72 space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              {activeConflicts.map((c) => (
                <div
                  key={c.id}
                  className="rounded-surface border border-border bg-bg shadow-sm p-3 space-y-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-danger">
                      {c.entityName} · {c.attribute}
                    </span>
                    <span className="text-text-muted tabular-nums">
                      Ch. {c.establishedFromChapter} → {c.chapterNumber}
                    </span>
                  </div>
                  <p className="text-sm text-text leading-snug">
                    {c.note ||
                      `${c.entityName}’s ${c.attribute.toLowerCase()} was “${c.establishedValue}”, written here as “${c.conflictingText}”.`}
                  </p>
                  {c.suggestedFix && (
                    <p className="text-xs text-text-muted">
                      Suggested fix: “{c.suggestedFix}”
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => applySuggestionTextForConflict(c)}
                      className="px-2.5 py-1 rounded-control bg-accent text-bg font-medium hover:opacity-90 transition-opacity duration-ui"
                    >
                      Apply suggestion text
                    </button>
                    <button
                      type="button"
                      onClick={() => resolveConflictUpdateCanon(c.id)}
                      className="px-2.5 py-1 rounded-control border border-border text-text font-medium hover:bg-surface transition-colors duration-ui"
                    >
                      Update canon
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await resolveConflictIgnore(c.id);
                        setIgnoredIds((prev) => ({ ...prev, [c.id]: true }));
                      }}
                      className="px-2 py-1 rounded-control text-text-muted hover:text-text hover:bg-surface transition-colors duration-ui"
                    >
                      Ignore
                    </button>
                  </div>
                </div>
              ))}

              {maybeConflicts.length > 0 && (
                <div className="rounded-surface border border-border bg-surface/60 p-3 space-y-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setMaybeOpen((o) => !o)}
                    className="w-full flex items-center justify-between font-medium text-text-muted hover:text-text"
                  >
                    <span>Maybe ({maybeConflicts.length})</span>
                    <span>{maybeOpen ? 'Hide' : 'Show'}</span>
                  </button>

                  {maybeOpen && (
                    <div className="divide-y divide-border pt-1">
                      {maybeConflicts.map((m) => (
                        <div key={m.id} className="py-2 space-y-1.5">
                          <div className="font-medium text-text">
                            {m.entityName} · {m.attribute}
                          </div>
                          <p className="text-text-muted leading-snug">
                            {m.note}
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => resolveConflictDismissMaybe(m.id)}
                              className="text-text-muted hover:text-text underline"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </aside>
          )}
        </div>
      </div>

      {/* Quiet "New characters detected" Tray */}
      {suggestedEntities.length > 0 && currentBookId && (
        <div className="px-6 py-2 flex justify-center shrink-0">
          <div className={`w-full ${widthClass} rounded-surface border border-border bg-surface px-3.5 py-2.5 text-xs space-y-2`}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-text tabular-nums">
                New characters detected ({suggestedEntities.length})
              </span>
              <button
                type="button"
                onClick={() => setSuggestedTrayOpen((o) => !o)}
                className="text-text-muted hover:text-text"
              >
                {suggestedTrayOpen ? 'Hide' : 'Show'}
              </button>
            </div>

            {suggestedTrayOpen && (
              <div className="divide-y divide-border">
                {suggestedEntities.map((sug) => {
                  const existingChoices = Object.values(entities);
                  const selectedTarget =
                    mergeTargetBySug[sug.id] || existingChoices[0]?.id || '';
                  return (
                    <div
                      key={sug.id}
                      className="py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-text">{sug.name}</span>
                        <span className="ml-2 text-text-muted capitalize">
                          {sug.category}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            const next = await entitiesBridge.confirmSuggested(
                              currentBookId,
                              sug.id
                            );
                            setSuggestedEntities(next);
                          }}
                          className="px-2.5 py-1 rounded-control bg-accent text-bg font-medium hover:opacity-90"
                        >
                          Confirm
                        </button>

                        {existingChoices.length > 0 && (
                          <div className="flex items-center gap-1">
                            <select
                              value={selectedTarget}
                              onChange={(e) =>
                                setMergeTargetBySug((prev) => ({
                                  ...prev,
                                  [sug.id]: e.target.value,
                                }))
                              }
                              aria-label={`Merge ${sug.name} into`}
                              className="px-2 py-1 rounded-control border border-border bg-bg text-text outline-none"
                            >
                              {existingChoices.map((ent) => (
                                <option key={ent.id} value={ent.id}>
                                  {ent.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!selectedTarget) return;
                                const next = await entitiesBridge.mergeSuggested(
                                  currentBookId,
                                  sug.id,
                                  selectedTarget
                                );
                                setSuggestedEntities(next);
                              }}
                              className="px-2 py-1 rounded-control border border-border bg-bg text-text hover:bg-bg/70"
                            >
                              Merge into…
                            </button>
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={async () => {
                            const next = await entitiesBridge.ignoreSuggested(
                              currentBookId,
                              sug.id
                            );
                            setSuggestedEntities(next);
                          }}
                          className="px-2 py-1 rounded-control text-text-muted hover:text-text"
                        >
                          Ignore
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quiet Bottom Status Line */}
      <footer className="h-9 px-6 flex items-center justify-center shrink-0 relative">
        <div className={`w-full ${widthClass} flex items-center justify-between text-xs text-text-muted tabular-nums`}>
          <div className="flex items-center gap-3">
            <span>{scene.wordCount.toLocaleString()} words</span>
            <button
              type="button"
              onClick={onOpenWritingSettings}
              className="text-text-muted hover:text-text transition-colors duration-ui"
              title="Spelling & grammar settings"
            >
              {spellingCount} spelling · {grammarCount} grammar
            </button>
          </div>
          <div className="flex items-center gap-4">
            {onOpenScanBook &&
              scanProgress &&
              (scanProgress.state === 'scanning' ||
                scanProgress.state === 'entity-review' ||
                scanProgress.state === 'checking-continuity') && (
                <button
                  type="button"
                  onClick={onOpenScanBook}
                  className={`transition-colors duration-ui hover:underline ${
                    scanProgress.state === 'entity-review'
                      ? 'text-accent font-medium'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  {scanProgress.state === 'entity-review'
                    ? `Review ${scanProgress.unreviewedEntityCount} entities`
                    : scanProgress.state === 'checking-continuity'
                      ? 'Checking continuity…'
                      : `Book scan ${scanProgress.percent}%`}
                </button>
              )}
            <button
              type="button"
              onClick={() => setActivityOpen((o) => !o)}
              className={`transition-colors duration-ui hover:text-text ${
                (jobSnapshot?.failedCount || 0) > 0 ||
                jobSnapshot?.pausedReason === 'model-unreachable' ||
                jobSnapshot?.pausedReason === 'too-slow'
                  ? 'text-danger'
                  : jobSnapshot?.pausedReason === 'no-model' ||
                      jobSnapshot?.pausedReason === 'model-not-loaded' ||
                      warmupStatus?.status === 'not-loaded'
                    ? 'text-warning'
                    : warmupStatus?.status === 'loading' ||
                        jobSnapshot?.pausedReason === 'warmup-required'
                      ? 'text-accent'
                      : 'text-text-muted'
              }`}
              title={
                jobSnapshot?.pausedMessage ||
                warmupStatus?.message ||
                'View background analysis activity'
              }
            >
              {warmupStatus?.status === 'loading' ||
              jobSnapshot?.pausedReason === 'warmup-required'
                ? 'Loading model…'
                : warmupStatus?.status === 'not-loaded' ||
                    jobSnapshot?.pausedReason === 'model-not-loaded'
                  ? 'Model not loaded - load it in LM Studio'
                  : jobSnapshot?.pausedReason
                    ? jobSnapshot.pausedMessage ||
                      (jobSnapshot.pausedReason === 'no-model'
                        ? 'No model configured'
                        : jobSnapshot.pausedReason === 'too-slow'
                          ? 'The model is too slow or not responding'
                          : jobSnapshot.pausedReason === 'user-paused'
                            ? 'Paused by user'
                            : 'Model unreachable')
                    : (jobSnapshot?.pendingCount || 0) +
                          (jobSnapshot?.runningCount || 0) >
                        0
                      ? `Analyzing ${
                          (jobSnapshot?.pendingCount || 0) +
                          (jobSnapshot?.runningCount || 0)
                        } ${
                          (jobSnapshot?.pendingCount || 0) +
                            (jobSnapshot?.runningCount || 0) ===
                          1
                            ? 'paragraph'
                            : 'paragraphs'
                        }`
                      : (jobSnapshot?.failedCount || 0) > 0
                        ? `${jobSnapshot?.failedCount} analysis failed`
                        : analysisModeRef.current === 'on-chapter-save'
                          ? 'Analysis on chapter save'
                          : 'Analysis ready'}
            </button>
            {(warmupStatus?.status === 'loading' ||
              jobSnapshot?.pausedReason === 'warmup-required' ||
              warmupStatus?.status === 'not-loaded' ||
              jobSnapshot?.pausedReason === 'model-not-loaded') && (
              <button
                type="button"
                onClick={() => void modelsBridge.bypassWarmup().then(setWarmupStatus)}
                className="text-text-muted hover:text-text underline transition-colors duration-ui"
              >
                Continue anyway
              </button>
            )}
            {onOpenModels && (
              <button
                type="button"
                onClick={onOpenModels}
                title={
                  !modelsConfigured
                    ? 'Assign an extraction model in Models settings'
                    : modelHealth?.errorInfo?.message ||
                      modelHealth?.error ||
                      'Open model settings'
                }
                className="flex items-center gap-1.5 text-text-muted hover:text-text transition-colors duration-ui"
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    !modelsConfigured
                      ? 'bg-warning'
                      : warmupStatus?.status === 'loading'
                        ? 'bg-accent'
                        : modelHealth?.ok
                          ? 'bg-success'
                          : 'bg-danger/70'
                  }`}
                />
                <span>
                  {!modelsConfigured
                    ? 'Models: Setup needed'
                    : warmupStatus?.status === 'loading'
                      ? 'Loading model…'
                      : warmupStatus?.status === 'not-loaded'
                        ? 'Model not loaded'
                        : modelHealth?.ok
                          ? 'Models ready'
                          : 'Models offline'}
                </span>
              </button>
            )}
            <span>{isSaving ? 'Saving…' : lastSavedAt}</span>
          </div>
        </div>

        {/* Circuit-breaker / Warm-up Banner when action is needed */}
        {currentBookId &&
          jobSnapshot?.pausedReason === 'too-slow' &&
          !activityOpen && (
            <div
              role="status"
              className="absolute bottom-10 right-6 z-30 max-w-md rounded-surface border border-danger/40 bg-bg shadow-float px-3 py-2 text-xs space-y-2"
            >
              <div className="font-medium text-danger">
                The model is too slow or not responding
              </div>
              {slowTestNote && (
                <div className="text-text-muted">{slowTestNote}</div>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={testingSlowModel}
                  onClick={async () => {
                    setTestingSlowModel(true);
                    setSlowTestNote(null);
                    try {
                      const r = await modelsBridge.testRole('extraction');
                      setSlowTestNote(`${r.message} (${r.latencyMs}ms)`);
                    } finally {
                      setTestingSlowModel(false);
                    }
                  }}
                  className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60 disabled:opacity-50"
                >
                  {testingSlowModel ? 'Testing…' : 'Test model'}
                </button>
                {onOpenModels && (
                  <button
                    type="button"
                    onClick={onOpenModels}
                    className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60"
                  >
                    Change model
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void jobsBridge
                      .reduceContextAndResume(currentBookId)
                      .then(setJobSnapshot)
                  }
                  className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60"
                >
                  Reduce context
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void jobsBridge.resumeQueue(currentBookId).then(setJobSnapshot)
                  }
                  className="px-2 py-1 rounded-control bg-accent text-bg hover:opacity-90"
                >
                  Resume
                </button>
              </div>
            </div>
          )}

        {/* Activity Popover */}
        {activityOpen && (
          <div
            role="dialog"
            aria-label="Analysis activity"
            className="absolute bottom-10 right-6 z-40 w-96 rounded-surface border border-border bg-bg shadow-float p-3 space-y-2.5 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-text">Activity</span>
                  <span className="text-text-muted tabular-nums">
                    {(jobSnapshot?.pendingCount || 0) + (jobSnapshot?.runningCount || 0)} queued
                  </span>
                </div>
                <div className="text-[11px] text-text-muted truncate tabular-nums">
                  {jobSnapshot?.activeModel
                    ? `${jobSnapshot.activeModel}${
                        typeof jobSnapshot.tokensPerSec === 'number'
                          ? ` · ${jobSnapshot.tokensPerSec} tok/s`
                          : ''
                      }`
                    : 'No extraction model assigned'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActivityOpen(false)}
                aria-label="Close activity"
                className="p-1 rounded-control text-text-muted hover:text-text hover:bg-surface shrink-0"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            {(warmupStatus?.status === 'loading' ||
              warmupStatus?.status === 'not-loaded' ||
              jobSnapshot?.pausedReason === 'model-not-loaded') && (
              <div className="p-2.5 rounded-control border border-warning/40 bg-warning/10 space-y-2">
                <div className="font-medium text-text">
                  {warmupStatus?.status === 'loading'
                    ? 'Loading model…'
                    : 'Model not loaded - load it in LM Studio'}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void modelsBridge
                        .warmupExtraction({ force: true })
                        .then(setWarmupStatus)
                    }
                    className="px-2 py-1 rounded-control border border-border bg-bg text-text hover:bg-surface"
                  >
                    Retry warm-up
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void modelsBridge.bypassWarmup().then(setWarmupStatus)
                    }
                    className="px-2 py-1 rounded-control border border-border bg-bg text-text-muted hover:text-text"
                  >
                    Continue anyway
                  </button>
                </div>
              </div>
            )}

            {currentBookId && jobSnapshot?.pausedReason === 'too-slow' && (
              <div className="p-2.5 rounded-control border border-danger/40 bg-danger/10 space-y-2">
                <div className="font-medium text-danger">
                  The model is too slow or not responding
                </div>
                {slowTestNote && (
                  <div className="text-text-muted">{slowTestNote}</div>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={testingSlowModel}
                    onClick={async () => {
                      setTestingSlowModel(true);
                      setSlowTestNote(null);
                      try {
                        const r = await modelsBridge.testRole('extraction');
                        setSlowTestNote(`${r.message} (${r.latencyMs}ms)`);
                      } finally {
                        setTestingSlowModel(false);
                      }
                    }}
                    className="px-2 py-1 rounded-control border border-border bg-bg text-text hover:bg-surface disabled:opacity-50"
                  >
                    {testingSlowModel ? 'Testing…' : 'Test model'}
                  </button>
                  {onOpenModels && (
                    <button
                      type="button"
                      onClick={onOpenModels}
                      className="px-2 py-1 rounded-control border border-border bg-bg text-text hover:bg-surface"
                    >
                      Change model
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void jobsBridge
                        .reduceContextAndResume(currentBookId)
                        .then(setJobSnapshot)
                    }
                    className="px-2 py-1 rounded-control border border-border bg-bg text-text hover:bg-surface"
                  >
                    Reduce context
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void jobsBridge.resumeQueue(currentBookId).then(setJobSnapshot)
                    }
                    className="px-2 py-1 rounded-control bg-accent text-bg hover:opacity-90"
                  >
                    Resume
                  </button>
                </div>
              </div>
            )}

            {currentBookId && (
              <div className="flex flex-wrap items-center gap-1.5">
                {jobSnapshot?.pausedReason === 'user-paused' ? (
                  <button
                    type="button"
                    onClick={() =>
                      void jobsBridge.resumeQueue(currentBookId).then(setJobSnapshot)
                    }
                    className="px-2 py-1 rounded-control bg-accent text-bg hover:opacity-90 transition-colors duration-ui"
                  >
                    Resume queue
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void jobsBridge.pauseQueue(currentBookId).then(setJobSnapshot)
                    }
                    className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60 transition-colors duration-ui"
                  >
                    Pause queue
                  </button>
                )}
                {(jobSnapshot?.failedCount || 0) > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      void jobsBridge
                        .retryAllFailed(currentBookId)
                        .then(setJobSnapshot)
                    }
                    className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60 transition-colors duration-ui"
                  >
                    Retry all failed
                  </button>
                )}
                {(jobSnapshot?.completedCount || 0) > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      void jobsBridge
                        .clearCompleted(currentBookId)
                        .then(setJobSnapshot)
                    }
                    className="px-2 py-1 rounded-control border border-border bg-surface text-text-muted hover:text-text hover:bg-border/60 transition-colors duration-ui"
                  >
                    Clear completed
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void jobsBridge
                      .rescanChapter(currentBookId, scene.chapterNumber)
                      .then(setJobSnapshot)
                  }
                  className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60 transition-colors duration-ui"
                >
                  Re-scan chapter
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void jobsBridge.rescanBook(currentBookId).then(setJobSnapshot)
                  }
                  className="px-2 py-1 rounded-control border border-border bg-surface text-text hover:bg-border/60 transition-colors duration-ui"
                >
                  Re-scan book
                </button>
              </div>
            )}

            <div className="max-h-64 overflow-y-auto divide-y divide-border">
              {!jobSnapshot || jobSnapshot.jobs.length === 0 ? (
                <p className="py-4 text-center text-text-muted">
                  No recent analysis jobs.
                </p>
              ) : (
                jobSnapshot.jobs.map((job) => {
                  const elapsedSec =
                    job.status === 'running' && job.startedAt
                      ? Math.max(
                          0,
                          Math.round(
                            (nowTick - new Date(job.startedAt).getTime()) / 1000
                          )
                        )
                      : null;
                  const maxRetryDisplay = Math.max(1, (job.maxAttempts ?? 4) - 1);
                  let statusLabel = 'Waiting';
                  let statusTooltip: string | undefined;
                  let statusClass = 'text-text-muted';
                  if (job.status === 'running') {
                    statusLabel =
                      elapsedSec !== null ? `Analyzing (${elapsedSec}s)` : 'Analyzing';
                    statusClass = 'text-accent';
                  } else if (job.status === 'completed') {
                    statusLabel = 'Done';
                    statusClass = 'text-success';
                  } else if (job.status === 'failed') {
                    statusLabel = `Failed (${job.errorReason || 'Error'})`;
                    statusTooltip = job.error || statusLabel;
                    statusClass = 'text-danger';
                  } else if (job.status === 'pending') {
                    if (jobSnapshot.pausedReason) {
                      statusLabel = 'Paused';
                      statusTooltip = `Paused: ${
                        jobSnapshot.pausedMessage || jobSnapshot.pausedReason
                      }`;
                      statusClass = 'text-warning';
                    } else if (job.attempts > 0) {
                      statusLabel = `Retrying (attempt ${Math.min(
                        job.attempts,
                        maxRetryDisplay
                      )}/${maxRetryDisplay})`;
                      statusClass = 'text-warning';
                    }
                  }

                  const locationTitle =
                    job.type === 'analyze_paragraph'
                      ? `Chapter ${job.chapterNumber ?? '?'}, paragraph ${
                          job.paragraphIdx ?? '?'
                        }`
                      : job.type;

                  return (
                    <div key={job.id} className="py-2 space-y-1">
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <button
                          type="button"
                          disabled={!job.sceneId}
                          onClick={() => {
                            if (job.sceneId) {
                              jumpToCitation(job.sceneId, job.paragraphIdx || 1);
                              setActivityOpen(false);
                            }
                          }}
                          className="flex-1 min-w-0 text-left hover:underline disabled:no-underline"
                          title={
                            job.sceneId
                              ? 'Jump to paragraph'
                              : undefined
                          }
                        >
                          <div className="text-text font-medium truncate">
                            {locationTitle}
                          </div>
                          {job.textPreview && (
                            <div className="text-[11px] text-text-muted truncate">
                              “{job.textPreview}”
                            </div>
                          )}
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0 max-w-[48%] justify-end">
                          <span
                            className={`tabular-nums truncate ${statusClass}`}
                            title={statusTooltip}
                          >
                            {statusLabel}
                          </span>
                          {job.status === 'failed' && currentBookId && (
                            <button
                              type="button"
                              onClick={() =>
                                void jobsBridge
                                  .retryJob(currentBookId, job.id)
                                  .then(setJobSnapshot)
                              }
                              className="px-1.5 py-0.5 rounded-control border border-border bg-surface text-text hover:bg-border/60"
                            >
                              Retry
                            </button>
                          )}
                        </div>
                      </div>
                      {job.status === 'failed' && job.error && (
                        <p
                          className="text-[11px] text-text-muted truncate"
                          title={job.error}
                        >
                          {job.error}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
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
