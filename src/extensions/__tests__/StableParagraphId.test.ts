import { getSchema } from '@tiptap/core';
import { joinBackward, splitBlock } from '@tiptap/pm/commands';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { describe, expect, it } from 'vitest';
import {
  StableParagraphId,
  extractEditorParagraphs,
} from '../StableParagraphId';

function createTestState(texts: string[]) {
  const schema = getSchema([StarterKit, StableParagraphId]);
  const nodes = texts.map((t, idx) =>
    schema.nodes.paragraph.create(
      { pid: `p_init_${idx + 1}` },
      t ? schema.text(t) : undefined
    )
  );
  const doc = schema.nodes.doc.create(null, nodes);

  // Build ProseMirror plugins from StableParagraphId extension
  const ext = StableParagraphId.configure({});
  const plugins =
    ext.config.addProseMirrorPlugins?.call({
      name: ext.name,
      options: ext.options,
      storage: ext.storage,
      editor: {} as any,
      type: null,
      parent: undefined,
    }) || [];

  return EditorState.create({ schema, doc, plugins });
}

describe('StableParagraphId ProseMirror Extension', () => {
  it('preserves pid across text edits inside a paragraph', () => {
    let state = createTestState(['Hello world']);
    const originalPid = state.doc.child(0).attrs.pid;

    const tr = state.tr.insertText(' again', state.doc.content.size - 1);
    state = state.apply(tr);

    const extracted = extractEditorParagraphs(state.doc);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].pid).toBe(originalPid);
    expect(extracted[0].text).toBe('Hello world again');
  });

  it('keeps original pid on first half and assigns a fresh pid to the new half on split', () => {
    let state = createTestState(['First half Second half']);
    const originalPid = state.doc.child(0).attrs.pid;

    // Place cursor between "First half" and " Second half" (pos 1 + 10 = 11)
    const splitPos = 11;
    state = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, splitPos))
    );

    splitBlock(state, (tr) => {
      state = state.apply(tr);
    });

    const extracted = extractEditorParagraphs(state.doc);
    expect(extracted).toHaveLength(2);
    expect(extracted[0].pid).toBe(originalPid);
    expect(extracted[0].text).toBe('First half');
    expect(extracted[1].pid).toBeTruthy();
    expect(extracted[1].pid).not.toBe(originalPid);
    expect(extracted[1].text).toBe('Second half');
  });

  it('keeps the surviving paragraph pid when two paragraphs are merged', () => {
    let state = createTestState(['Alpha', 'Beta']);
    const firstPid = state.doc.child(0).attrs.pid;

    // Place cursor at start of second paragraph ("Beta") and joinBackward
    const secondParaStart = 1 + state.doc.child(0).nodeSize;
    state = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, secondParaStart))
    );

    joinBackward(state, (tr) => {
      state = state.apply(tr);
    });

    const extracted = extractEditorParagraphs(state.doc);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].pid).toBe(firstPid);
    expect(extracted[0].text).toBe('AlphaBeta');
  });
});
