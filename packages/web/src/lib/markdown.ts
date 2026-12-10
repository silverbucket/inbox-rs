import type { Config as DOMPurifyConfig } from 'dompurify';
import DOMPurify from 'dompurify';
import type { LanguageFn } from 'highlight.js';
import hljs from 'highlight.js/lib/core';
import { Marked, type Tokens } from 'marked';
import { externalHref } from './external-link';
import { itemHref, itemIdFromHref } from './item-links';

// `satisfies` keeps the literal checked against DOMPurify's Config while
// avoiding `as const`, whose readonly arrays don't satisfy Config's mutable
// string[] fields under typechecking.
const MARKDOWN_SANITIZE_OPTIONS = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'img',
    'picture',
    'audio',
    'video',
    'source',
    'track',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'portal',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'style',
    'link',
    'meta',
    'base',
  ],
  FORBID_ATTR: ['style'],
} satisfies DOMPurifyConfig;

// Every link that leads out of the app opens in a new tab, cut off from the
// app's window, so following it never replaces the app (and a half-written
// entry with it). Done here, on the sanitized output, so it holds however
// the link was written: as markdown, as a bare address, or as raw HTML.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'A') return;
  node.removeAttribute('target');
  const href = node.getAttribute('href');
  // The app's own pages, links to other items among them.
  if (href === null || href.startsWith('#')) return;
  const external = externalHref(href);
  if (!external) {
    // Relative to the app: it would load the app again. Leave the text.
    node.removeAttribute('href');
    return;
  }
  node.setAttribute('href', external);
  node.setAttribute('target', '_blank');
  node.setAttribute('rel', 'noopener noreferrer');
});

export const langModules: Record<
  string,
  () => Promise<{ default: LanguageFn }>
> = {
  javascript: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  python: () => import('highlight.js/lib/languages/python'),
  rust: () => import('highlight.js/lib/languages/rust'),
  go: () => import('highlight.js/lib/languages/go'),
  bash: () => import('highlight.js/lib/languages/bash'),
  shell: () => import('highlight.js/lib/languages/shell'),
  json: () => import('highlight.js/lib/languages/json'),
  html: () => import('highlight.js/lib/languages/xml'),
  xml: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  sql: () => import('highlight.js/lib/languages/sql'),
  java: () => import('highlight.js/lib/languages/java'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  php: () => import('highlight.js/lib/languages/php'),
  swift: () => import('highlight.js/lib/languages/swift'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  svelte: () => import('highlight.js/lib/languages/xml'),
};

export const langAliases: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  rb: 'ruby',
  sh: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  'c++': 'cpp',
  'c#': 'csharp',
  htm: 'html',
  md: 'markdown',
};

async function ensureLanguage(lang: string): Promise<string | null> {
  const resolved = langAliases[lang] || lang;
  const loader = langModules[resolved];
  if (!loader) return null;
  if (!hljs.getLanguage(resolved)) {
    const mod = await loader();
    hljs.registerLanguage(resolved, mod.default);
  }
  return resolved;
}

const MAX_CACHE_ENTRIES = 150;
const renderCache = new Map<string, string>();

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
});

markedInstance.use({
  renderer: {
    code({ text, lang }: { text: string; lang?: string }) {
      const rawLang = (lang || '').toLowerCase();
      const resolved = langAliases[rawLang] || rawLang;
      if (resolved && hljs.getLanguage(resolved)) {
        const highlighted = hljs.highlight(text, { language: resolved }).value;
        return `<pre><code class="hljs language-${resolved}">${highlighted}</code></pre>`;
      }
      const escaped = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
      return `<pre><code>${escaped}</code></pre>`;
    },
    // A link to another item is marked up so the page can keep its text in
    // step with the target's title (see lib/item-link-live.ts).
    link(
      this: { parser: { parseInline(tokens: Tokens.Generic[]): string } },
      { href, tokens }: Tokens.Link,
    ) {
      const id = itemIdFromHref(href);
      const attr = (value: string) =>
        value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      if (!id) return false;
      return `<a class="item-link" data-item-id="${attr(id)}" href="${itemHref(id)}">${this.parser.parseInline(tokens)}</a>`;
    },
  },
});

export function clearMarkdownCache(): void {
  renderCache.clear();
}

export async function renderMarkdown(source: string): Promise<string> {
  const cached = renderCache.get(source);
  if (cached !== undefined) {
    renderCache.delete(source);
    renderCache.set(source, cached);
    return cached;
  }

  // Collect code block languages so we can load them before rendering
  const langsToLoad = new Set<string>();
  const langPattern = /^```([\w+#.-]+)/gm;
  for (const match of source.matchAll(langPattern)) {
    langsToLoad.add(match[1].toLowerCase());
  }

  // Load all languages in parallel, tolerating individual failures.
  // Only cache when every recognized fenced language loaded cleanly so a
  // transient chunk failure never poisons the cache with unhighlighted output.
  let allRecognizedLoaded = true;
  if (langsToLoad.size > 0) {
    const results = await Promise.allSettled(
      [...langsToLoad].map(async (lang) => {
        const resolved = langAliases[lang] || lang;
        if (!langModules[resolved]) return;
        await ensureLanguage(lang);
      }),
    );
    if (results.some((result) => result.status === 'rejected')) {
      allRecognizedLoaded = false;
    }
  }

  const rendered = await markedInstance.parse(source);
  const sanitized = DOMPurify.sanitize(rendered, MARKDOWN_SANITIZE_OPTIONS);

  if (allRecognizedLoaded) {
    if (renderCache.has(source)) {
      renderCache.delete(source);
    } else if (renderCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = renderCache.keys().next().value;
      if (oldestKey !== undefined) renderCache.delete(oldestKey);
    }
    renderCache.set(source, sanitized);
  }

  return sanitized;
}
