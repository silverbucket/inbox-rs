/**
 * Save-flow orchestrators for the popup.
 *
 * The popup has historically called `saveAsImage` / `saveAsBookmark` /
 * `rs.store()` directly inside its click handlers, with no error handling
 * around the call. When any underlying step rejected — expired token, network
 * failure, MV3 service-worker termination during the image-download
 * round-trip — the exception bubbled out of the handler, the handler's
 * `saving` flag was never reset, and the popup appeared to hang in "Saving…"
 * forever.
 *
 * These orchestrators move that logic out of Svelte and turn errors into
 * tagged results so the popup just renders state. They never throw — every
 * failure becomes `{ ok: false, error }`, leaving the popup free to reset its
 * spinner in `finally` regardless of outcome.
 */

import {
  type BookmarkItem,
  type LinkEvent,
  type NoteItem,
  noteTitleFromBody,
  parseTagList,
} from '@inbox-rs/rs-module';
import type { DirectRS } from '../lib/rs';
import type { ExtractedArticle } from './article';
import { saveAsBookmark, saveAsImage, savePageText } from './save-logic';

/**
 * Tagged outcome for a save attempt. Errors never throw — they become
 * `{ ok: false }`. `articleWords` is set when a text copy of the page's
 * article was kept with the bookmark. `textDeclined` is the bookmark that
 * was saved without one because its page does not read as an article: the
 * popup offers to keep that page's text anyway.
 */
export type SaveResult =
  | { ok: true; articleWords?: number; textDeclined?: BookmarkItem }
  | { ok: false; error: string };

export interface SavePageOrchestratorParams {
  rs: DirectRS;
  pageUrl: string;
  pageTitle: string;
  pageNote: string;
  pageDescription: string;
  embeddedContent: string;
  tweetImages: string[];
  ogImage: string;
  favicon: string;
  siteName: string;
  isDirectImage: boolean;
  event?: LinkEvent;
  /** The Tags field as typed: names separated by spaces or commas. */
  tags?: string;
  /** Reads the article out of the open page; see `SavePageParams`. */
  readArticle?: () => Promise<ExtractedArticle | null>;
  /** Override for tests; defaults to `crypto.randomUUID()`. */
  generateId?: () => string;
  /** Override for tests; defaults to `new Date().toISOString()`. */
  now?: () => string;
}

/**
 * Save the active page. For direct-image pages, attempts an `ImageItem` save
 * first and falls back to `BookmarkItem` if that fails (matching legacy
 * behaviour). Always resolves — never throws.
 */
export async function runSavePage(
  params: SavePageOrchestratorParams,
): Promise<SaveResult> {
  const id = params.generateId?.() ?? crypto.randomUUID();
  const createdAt = params.now?.() ?? new Date().toISOString();
  const tags = parseTagList(params.tags ?? '');

  if (params.isDirectImage) {
    try {
      const result = await saveAsImage({
        rs: params.rs,
        id,
        pageUrl: params.pageUrl,
        pageTitle: params.pageTitle,
        pageNote: params.pageNote,
        tags,
        createdAt,
      });
      if (result) return { ok: true };
      // saveAsImage returned null (download via SW failed) — fall through.
    } catch {
      // Image save threw — fall through to bookmark save.
    }
  }

  try {
    const bookmark = await saveAsBookmark({
      rs: params.rs,
      id,
      pageUrl: params.pageUrl,
      pageTitle: params.pageTitle,
      pageNote: params.pageNote,
      pageDescription: params.pageDescription,
      embeddedContent: params.embeddedContent,
      tweetImages: params.tweetImages,
      ogImage: params.ogImage,
      favicon: params.favicon,
      siteName: params.siteName,
      event: params.event,
      readArticle: params.readArticle,
      tags,
      createdAt,
    });
    if (bookmark.articleWords) {
      return { ok: true, articleWords: bookmark.articleWords };
    }
    return bookmark.articleChecked && !bookmark.articlePath
      ? { ok: true, textDeclined: bookmark }
      : { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

export interface SavePageTextOrchestratorParams {
  rs: DirectRS;
  /** The bookmark a save just reported as `textDeclined`. */
  bookmark: BookmarkItem;
  /** Reads the open page's text, article or not; null when it has none. */
  readText: () => Promise<ExtractedArticle | null>;
  /** Override for tests; defaults to `new Date().toISOString()`. */
  now?: () => string;
}

/**
 * Keep the text of the page just saved, though it does not read as an
 * article. Resolves with the number of words kept. Always resolves.
 */
export async function runSavePageText(
  params: SavePageTextOrchestratorParams,
): Promise<{ ok: true; words: number } | { ok: false; error: string }> {
  try {
    const words = await savePageText({
      rs: params.rs,
      bookmark: params.bookmark,
      readText: params.readText,
      savedAt: params.now?.() ?? new Date().toISOString(),
    });
    return words
      ? { ok: true, words }
      : { ok: false, error: 'This page has no text to keep' };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

export interface SaveNoteOrchestratorParams {
  rs: DirectRS;
  noteTitle: string;
  noteBody: string;
  /** The Tags field as typed: names separated by spaces or commas. */
  tags?: string;
  generateId?: () => string;
  now?: () => string;
}

/**
 * Save a quick note. Returns `{ ok: false }` if the body is empty or if
 * `rs.store` rejects. Always resolves.
 */
export async function runSaveNote(
  params: SaveNoteOrchestratorParams,
): Promise<SaveResult> {
  const body = params.noteBody.trim();
  if (!body) return { ok: false, error: 'Note body is empty' };

  const id = params.generateId?.() ?? crypto.randomUUID();
  const createdAt = params.now?.() ?? new Date().toISOString();

  const tags = parseTagList(params.tags ?? '');
  const item: NoteItem = {
    id,
    type: 'note',
    title: params.noteTitle.trim() || noteTitleFromBody(body),
    body,
    createdAt,
    ...(tags.length ? { tags } : {}),
  };

  try {
    await params.rs.store(item);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === 'string' && e) return e;
  return 'Save failed';
}
