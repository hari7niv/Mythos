import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'blockquote']);

export function createParagraphId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `p_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export const stableParagraphIdKey = new PluginKey('stableParagraphId');

/**
 * Assigns a stable `pid` attribute to every top-level textblock (`paragraph`,
 * `heading`, `blockquote`). On edits and merges, the primary block keeps its
 * `pid`; on splits, the newly created block receives a fresh unique `pid`.
 */
export const StableParagraphId = Extension.create({
  name: 'stableParagraphId',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading', 'blockquote'],
        attributes: {
          pid: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-pid'),
            renderHTML: (attributes) => {
              if (!attributes.pid) return {};
              return { 'data-pid': attributes.pid };
            },
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: stableParagraphIdKey,
        appendTransaction(_transactions, _oldState, newState) {
          const seen = new Set<string>();
          let tr = newState.tr;
          let modified = false;

          newState.doc.descendants((node, pos) => {
            if (!BLOCK_TYPES.has(node.type.name)) {
              return true;
            }

            // Skip nested paragraphs inside blockquotes; track top-level blocks cleanly
            const currentPid = node.attrs.pid as string | null;
            if (!currentPid || seen.has(currentPid)) {
              const nextPid = createParagraphId();
              seen.add(nextPid);
              tr = tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                pid: nextPid,
              });
              modified = true;
            } else {
              seen.add(currentPid);
            }

            // Do not descend into nested blocks inside blockquote so blockquote has one pid
            return false;
          });

          if (!modified) return null;
          tr.setMeta('addToHistory', false);
          return tr;
        },
      }),
    ];
  },
});

export interface ExtractedEditorParagraph {
  pid: string;
  idx: number;
  text: string;
}

export function extractEditorParagraphs(doc: {
  descendants: (cb: (node: any, pos: number) => boolean | void) => void;
}): ExtractedEditorParagraph[] {
  const result: ExtractedEditorParagraph[] = [];
  let idx = 0;

  doc.descendants((node) => {
    if (!BLOCK_TYPES.has(node.type.name)) {
      return true;
    }
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    const pid = (node.attrs?.pid as string | null) || createParagraphId();
    if (text.length > 0) {
      idx += 1;
      result.push({ pid, idx, text });
    }
    return false;
  });

  return result;
}
