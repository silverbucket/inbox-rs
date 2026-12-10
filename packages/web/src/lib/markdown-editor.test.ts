// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import hljs from 'highlight.js/lib/core';
import { describe, expect, it } from 'vitest';
import {
  createMarkdownEditorExtensions,
  editorLowlight,
  ensureEditorLanguage,
  onEditorLanguageLoaded,
  refreshCodeBlockDecorations,
} from './markdown-editor';

describe('markdown-editor lowlight setup', () => {
  it('registers core web/note languages upfront without bundling obscure common grammars', () => {
    for (const lang of [
      'javascript',
      'js',
      'typescript',
      'ts',
      'json',
      'bash',
      'sh',
      'zsh',
      'css',
      'xml',
      'html',
      'svelte',
      'python',
      'py',
      'markdown',
      'md',
    ]) {
      expect(editorLowlight.registered(lang)).toBe(true);
    }

    for (const omitted of ['arduino', 'objectivec', 'vbnet', 'perl']) {
      expect(editorLowlight.registered(omitted)).toBe(false);
    }
  });

  it('does not throw when highlight() is called for a language only registered in global hljs', () => {
    hljs.registerLanguage('fake-global-lang', () => ({
      name: 'fake-global-lang',
      contains: [],
    }));
    expect(hljs.getLanguage('fake-global-lang')).toBeTruthy();
    expect(editorLowlight.registered('fake-global-lang')).toBe(false);

    expect(() =>
      editorLowlight.highlight('fake-global-lang', 'const x = 1;'),
    ).not.toThrow();
  });

  it('dynamically registers non-core languages from langModules on demand', async () => {
    const loaded = await ensureEditorLanguage('yml');
    expect(loaded).toBe(true);
    expect(editorLowlight.registered('yaml')).toBe(true);
    expect(editorLowlight.registered('yml')).toBe(true);

    const highlighted = editorLowlight.highlight('yml', 'key: value\n');
    expect(highlighted.data?.language).toBe('yml');
    expect(highlighted.children.length).toBeGreaterThan(0);

    expect(await ensureEditorLanguage('nonexistent-lang-xyz')).toBe(false);
  });

  it('refreshes existing code block decorations when a lazy grammar loads', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    let refreshed = false;
    let editor: Editor | null = null;
    const stop = onEditorLanguageLoaded((lang) => {
      if (editor && lang === 'sql') {
        refreshed = refreshCodeBlockDecorations(editor, lang);
      }
    });
    try {
      editor = new Editor({
        element: el,
        extensions: createMarkdownEditorExtensions({ linkPreviews: false }),
        content: '```sql\nSELECT id FROM items;\n```',
      });
      await ensureEditorLanguage('sql');
      expect(refreshed).toBe(true);
      expect(el.querySelector('.hljs-keyword')?.textContent).toBe('SELECT');
    } finally {
      stop();
      editor?.destroy();
      el.remove();
    }
  });
});
