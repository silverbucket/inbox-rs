/**
 * The article on the page being saved, as markdown.
 *
 * The popup receives the page's HTML from the content script and works on a
 * parsed copy: a `DOMParser` document runs no scripts and loads nothing. The
 * live page is never changed.
 *
 * Extraction is Mozilla's Readability (Firefox Reader View). Whether the
 * result is worth keeping is decided here, because Readability returns
 * something for most pages, a homepage's teasers included.
 */

import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

export interface ExtractedArticle {
  title: string;
  markdown: string;
  words: number;
}

/** Shorter than this is a teaser, a stub or a block page, not an article. */
const MIN_WORDS = 200;
/** Shorter than this is no text worth keeping, even when asked for. */
const MIN_WORDS_WHEN_ASKED = 50;
/** Above this share of link text, the page is a list of links. */
const MAX_LINK_DENSITY = 0.5;
/** Headline lists average a few words per paragraph; prose averages dozens. */
const MIN_WORDS_PER_PARAGRAPH = 12;

/** Never part of an article's text, and a source of stray text if left in. */
const NOISE = 'template, style, script, noscript, svg, iframe';
/** The copy is text only: nothing in it loads from the original site. */
const MEDIA = 'img, picture, video, audio, source, canvas, object, embed';

const ARTICLE_TYPE = /(?:Article|BlogPosting|Report)$/;
const LISTING_TYPE = /^(?:WebPage|CollectionPage|ItemList)$/;

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : null;

/** Words in `text`. Segmented, so text written without spaces counts too. */
export function countWords(text: string): number {
  if (!segmenter) return text.trim().match(/\S+/g)?.length ?? 0;
  let words = 0;
  for (const segment of segmenter.segment(text)) {
    if (segment.isWordLike) words++;
  }
  return words;
}

/** Every `@type` named in the page's JSON-LD, nested graphs included. */
function structuredTypes(doc: Document): string[] {
  const types: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    const type = record['@type'];
    for (const name of Array.isArray(type) ? type : [type]) {
      if (typeof name === 'string') types.push(name);
    }
    visit(record['@graph']);
  };
  for (const script of doc.querySelectorAll(
    'script[type="application/ld+json"]',
  )) {
    try {
      visit(JSON.parse(script.textContent ?? ''));
    } catch {
      // Malformed JSON-LD says nothing either way.
    }
  }
  return types;
}

interface PageSignals {
  /** The page says it is an article. */
  article: boolean;
  /** The page says it is a site or a list, and nothing says article. */
  listing: boolean;
}

function pageSignals(doc: Document): PageSignals {
  const ogType = doc
    .querySelector('meta[property="og:type"]')
    ?.getAttribute('content')
    ?.trim()
    .toLowerCase();
  const types = structuredTypes(doc);
  const article =
    ogType === 'article' || types.some((type) => ARTICLE_TYPE.test(type));
  return {
    article,
    listing:
      !article &&
      ogType === 'website' &&
      types.some((type) => LISTING_TYPE.test(type)),
  };
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * True when the extracted content reads as one piece of writing. A page
 * that declares itself an article only has to be long enough; one that
 * declares nothing has to look like prose as well.
 */
function looksLikeArticle(
  content: HTMLElement,
  words: number,
  signals: PageSignals,
): boolean {
  if (words < MIN_WORDS) return false;
  if (signals.article) return true;
  if (signals.listing) return false;
  const total = collapse(content.textContent ?? '').length || 1;
  let linked = 0;
  for (const link of content.querySelectorAll('a')) {
    linked += collapse(link.textContent ?? '').length;
  }
  if (linked / total > MAX_LINK_DENSITY) return false;
  const paragraphs = content.querySelectorAll('p').length;
  return paragraphs > 0 && words / paragraphs >= MIN_WORDS_PER_PARAGRAPH;
}

/** Characters that would end a markdown link's URL early. */
const percentEncode = (char: string) =>
  `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;

const CODE_LANGUAGE = /(?:^|\s)lang(?:uage)?-([\w+#.-]+)/;
const LANGUAGE_ATTRIBUTE = 'data-inbox-language';

/**
 * Readability strips every class, and a code block's language with it.
 * Note the language in an attribute it leaves alone.
 */
function rememberCodeLanguages(doc: Document): void {
  for (const pre of doc.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const language =
      CODE_LANGUAGE.exec(code?.getAttribute('class') ?? '')?.[1] ??
      CODE_LANGUAGE.exec(pre.getAttribute('class') ?? '')?.[1];
    if (language) pre.setAttribute(LANGUAGE_ATTRIBUTE, language);
  }
}

/** Put each noted language back where the markdown converter looks for it. */
function restoreCodeLanguages(content: HTMLElement): void {
  for (const pre of content.querySelectorAll(`pre[${LANGUAGE_ATTRIBUTE}]`)) {
    pre
      .querySelector('code')
      ?.setAttribute(
        'class',
        `language-${pre.getAttribute(LANGUAGE_ATTRIBUTE)}`,
      );
  }
}

/**
 * A table as a markdown table. `cell` converts one cell's contents, so
 * links and emphasis inside a cell are kept; a cell is then put on one
 * line and its pipes escaped.
 */
function markdownTable(
  table: HTMLTableElement,
  cell: (element: Element) => string,
): string {
  const rows = [...table.rows].map((row) =>
    [...row.cells].map((element) =>
      collapse(cell(element)).replace(/\|/g, '\\|'),
    ),
  );
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (!width) return '';
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  const [head, ...body] = rows;
  return [line(head), line(Array(width).fill('---')), ...body.map(line)].join(
    '\n',
  );
}

function toMarkdown(content: HTMLElement): string {
  restoreCodeLanguages(content);
  for (const element of content.querySelectorAll(MEDIA)) element.remove();
  // A link that only wrapped an image has nothing left to show.
  for (const link of content.querySelectorAll('a')) {
    if (!collapse(link.textContent ?? '')) link.remove();
  }

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  turndown.addRule('safeLink', {
    filter: 'a',
    replacement(text, node) {
      const href = (node as Element).getAttribute('href') ?? '';
      // Readability has already made links absolute. Anything that is not
      // a web or mail link stays as its text.
      if (!/^(?:https?:|mailto:)/i.test(href) || !text.trim()) return text;
      return `[${text}](${href.replace(/[()\s]/g, percentEncode)})`;
    },
  });
  turndown.addRule('table', {
    filter: 'table',
    replacement(_text, node) {
      const table = markdownTable(node as HTMLTableElement, (element) =>
        turndown.turndown(element as HTMLElement),
      );
      return table ? `\n\n${table}\n\n` : '';
    },
  });

  return (
    turndown
      .turndown(content)
      // Control characters have no place in text, and one of them makes
      // remoteStorage clients treat the file as binary.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
      .trim()
  );
}

/**
 * Extract the article from a page's HTML, or null when the page is not one
 * (a homepage, a search result, a video, a teaser behind a paywall).
 * `baseUrl` is the page's own base, used to make its links absolute.
 *
 * With `anyText`, the page does not have to read as an article: whatever
 * text Readability finds is returned, unless there is next to none. That
 * is for someone who asked for this page's text after it was turned down.
 */
export function extractArticle(
  html: string,
  baseUrl: string,
  anyText = false,
): ExtractedArticle | null {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const signals = pageSignals(doc);
  for (const element of doc.querySelectorAll(`base, ${NOISE}`)) {
    element.remove();
  }
  rememberCodeLanguages(doc);
  const baseElement = doc.createElement('base');
  baseElement.setAttribute('href', base.href);
  doc.head.prepend(baseElement);

  let parsed: ReturnType<Readability['parse']>;
  try {
    parsed = new Readability(doc).parse();
  } catch {
    return null;
  }
  if (!parsed?.content) return null;

  const content = new DOMParser().parseFromString(
    parsed.content,
    'text/html',
  ).body;
  const words = countWords(content.textContent ?? '');
  if (
    anyText
      ? words < MIN_WORDS_WHEN_ASKED
      : !looksLikeArticle(content, words, signals)
  ) {
    return null;
  }

  const markdown = toMarkdown(content);
  if (!markdown) return null;
  return { title: collapse(parsed.title ?? ''), markdown, words };
}
