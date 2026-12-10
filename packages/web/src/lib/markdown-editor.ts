import type { Editor } from '@tiptap/core';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import StarterKit from '@tiptap/starter-kit';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import { createLowlight } from 'lowlight';
import { Markdown } from 'tiptap-markdown';
import { langAliases, langModules } from './markdown';
import { BlankLineParagraph } from './tiptap-blank-lines';
import { CodeBlockAutoIndent } from './tiptap-code-indent';
import { ItemLink } from './tiptap-item-link';
import { MarkdownLink } from './tiptap-link';
import { LinkPreview } from './tiptap-link-preview';

// Register a small core of common web/note languages upfront (~40 kB instead
// of lowlight's ~350 kB `common` bundle). All other languages in `langModules`
// are registered on demand via `ensureEditorLanguage`.
const baseLowlight = createLowlight({
  bash,
  css,
  javascript,
  json,
  markdown,
  python,
  typescript,
  xml,
});
baseLowlight.registerAlias({
  bash: ['zsh'],
  xml: ['htm', 'svelte'],
});

const pendingLanguages = new Map<string, Promise<boolean>>();
const languageLoadedListeners = new Set<(resolvedLang: string) => void>();

/**
 * Subscribe to newly registered lazy code-block grammars so mounted editors
 * can refresh existing ProseMirror highlight decorations.
 */
export function onEditorLanguageLoaded(
  listener: (resolvedLang: string) => void,
): () => void {
  languageLoadedListeners.add(listener);
  return () => {
    languageLoadedListeners.delete(listener);
  };
}

/**
 * Re-run `@tiptap/extension-code-block-lowlight` decorations for code blocks
 * matching `resolvedLang` without modifying markdown content or undo history.
 */
export function refreshCodeBlockDecorations(
  editor: Editor,
  resolvedLang: string,
): boolean {
  if (editor.isDestroyed) return false;
  const positions: Array<{ pos: number; attrs: Record<string, unknown> }> = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return;
    const raw =
      typeof node.attrs.language === 'string'
        ? node.attrs.language.trim().toLowerCase()
        : '';
    if (!raw) return;
    const resolved = langAliases[raw] || raw;
    if (resolved === resolvedLang) {
      positions.push({ pos, attrs: node.attrs });
    }
  });
  if (positions.length === 0) return false;
  const tr = editor.state.tr;
  for (const { pos, attrs } of positions) {
    tr.setNodeMarkup(pos, undefined, attrs);
  }
  tr.setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  return true;
}

/**
 * Dynamically register any grammar known to `langModules` into the shared
 * editor lowlight instance. Deduplicates concurrent loads and swallows load
 * failures so an offline or transient chunk error never disrupts editing.
 */
export function ensureEditorLanguage(lang: string): Promise<boolean> {
  const normalized = lang.trim().toLowerCase();
  if (!normalized) return Promise.resolve(false);
  const resolved = langAliases[normalized] || normalized;
  if (baseLowlight.registered(resolved)) {
    if (normalized !== resolved && !baseLowlight.registered(normalized)) {
      baseLowlight.registerAlias(resolved, normalized);
    }
    return Promise.resolve(true);
  }
  const loader = langModules[resolved];
  if (!loader) return Promise.resolve(false);

  const existing = pendingLanguages.get(resolved);
  if (existing) {
    if (normalized === resolved) return existing;
    return existing.then((ok) => {
      if (ok && !baseLowlight.registered(normalized)) {
        baseLowlight.registerAlias(resolved, normalized);
      }
      return ok;
    });
  }

  const task = loader()
    .then((mod) => {
      let registered = false;
      if (!baseLowlight.registered(resolved)) {
        baseLowlight.register(resolved, mod.default);
        registered = true;
      }
      if (normalized !== resolved && !baseLowlight.registered(normalized)) {
        baseLowlight.registerAlias(resolved, normalized);
      }
      if (registered) {
        for (const listener of languageLoadedListeners) {
          listener(resolved);
        }
      }
      return true;
    })
    .catch(() => false)
    .finally(() => {
      pendingLanguages.delete(resolved);
    });

  pendingLanguages.set(resolved, task);
  return task;
}

/**
 * Wrapper around `baseLowlight` that guards against
 * `@tiptap/extension-code-block-lowlight` calling `highlight(lang, text)` for
 * a language registered in the global `highlight.js/lib/core` singleton (e.g.
 * by `markdown.ts`) before `baseLowlight` has loaded it, and kicks off
 * on-demand registration for non-core languages.
 */
export const editorLowlight = {
  highlight(
    language: string,
    value: string,
    options?: Parameters<typeof baseLowlight.highlight>[2],
  ) {
    if (baseLowlight.registered(language)) {
      return baseLowlight.highlight(language, value, options);
    }
    const normalized = language.toLowerCase();
    const resolved = langAliases[normalized] || normalized;
    if (baseLowlight.registered(resolved)) {
      return baseLowlight.highlight(resolved, value, options);
    }
    void ensureEditorLanguage(normalized);
    return baseLowlight.highlightAuto(value, options);
  },
  highlightAuto: baseLowlight.highlightAuto,
  listLanguages: baseLowlight.listLanguages,
  register: baseLowlight.register,
  registerAlias: baseLowlight.registerAlias,
  registered(aliasOrName: string) {
    if (baseLowlight.registered(aliasOrName)) return true;
    const normalized = aliasOrName.toLowerCase();
    const resolved = langAliases[normalized] || normalized;
    if (baseLowlight.registered(resolved)) return true;
    if (langModules[resolved]) void ensureEditorLanguage(normalized);
    return false;
  },
};

export function createMarkdownEditorExtensions({
  linkPreviews = true,
}: {
  /** Show a preview card under a web address alone on its line. */
  linkPreviews?: boolean;
} = {}) {
  return [
    StarterKit.configure({
      codeBlock: false,
      // Replaced by MarkdownLink below.
      link: false,
      // Replaced by BlankLineParagraph below.
      paragraph: false,
    }),
    MarkdownLink,
    BlankLineParagraph,
    CodeBlockLowlight.configure({
      lowlight: editorLowlight,
      enableTabIndentation: true,
      tabSize: 2,
    }),
    Markdown.configure({
      html: false,
      // A web address in pasted or loaded text is a link, not plain text.
      linkify: true,
      breaks: true,
      tightLists: true,
      transformPastedText: true,
    }),
    CodeBlockAutoIndent,
    ItemLink,
    ...(linkPreviews ? [LinkPreview] : []),
  ];
}
