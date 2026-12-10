/**
 * Article copies fetched by the web app: the text of a saved link's
 * article, kept as a markdown file beside its bookmark so it can be read
 * after the page changes or goes away.
 *
 * The browser extension reads the page it is looking at. Everything else
 * (a link typed into quick capture, shared from a phone, added by the
 * extension's right-click menu) is only an address, and a web page cannot
 * read another site's page. Sockethub's `article` platform does that part
 * (see link-metadata.ts).
 *
 * A copy is kept automatically only when Sockethub rates the page as an
 * article. Asking from the card keeps whatever text the page has.
 */

import {
  type ArticleCopyFields,
  type ArticleFetchCode,
  ArticleFetchError,
  articleCopyOf,
  articleFilePath,
  type BookmarkItem,
  type InboxItem,
  withoutArticleCopy,
} from '@inbox-rs/rs-module';
import { get, writable } from 'svelte/store';
import {
  enrichBookmark,
  linkPreviewsEnabled,
  resolveSockethubEndpoint,
} from './enrich';
import {
  canFetchArticles,
  type FetchedArticle,
  fetchArticle,
} from './link-metadata';
import {
  getEffectiveConnectionType,
  getNetworkQuality,
  isSaveDataEnabled,
} from './network';
import { normalize } from './search';
import {
  cachedArticleText,
  items,
  removeFile,
  restoring,
  storeArticleText,
  syncedThisSession,
  syncing,
  updateItem,
  userSettings,
} from './stores';
import { lacksTitle } from './triage';

/**
 * Article copies are kept unless turned off. Fetching one names the link
 * to the link preview service, so turning link previews off stops it too.
 */
export function articleCopiesEnabled(): boolean {
  return get(userSettings).saveArticleText !== false && linkPreviewsEnabled();
}

/** True when copies are wanted and this link preview service can fetch them. */
export async function canKeepArticles(): Promise<boolean> {
  return articleCopiesEnabled() && canFetchArticles(resolveSockethubEndpoint());
}

/** Why no copy was kept: Sockethub's code, or a failure on this side. */
export type ArticleFailure = ArticleFetchCode | 'unreachable' | 'storage';

/**
 * What the last attempt to keep a bookmark's article came to, by bookmark
 * id, for the card to explain. `unsure` is a page with text that does not
 * read as an article. Kept for this session only: most of these may pass.
 * A page with nothing to keep is remembered on the bookmark instead
 * (`articleChecked`).
 */
export const articleNotes = writable<
  Record<string, { url: string; state: ArticleFailure | 'unsure' }>
>({});

function note(item: BookmarkItem, state?: ArticleFailure | 'unsure'): void {
  articleNotes.update((current) => {
    if (!state && !(item.id in current)) return current;
    const { [item.id]: _previous, ...rest } = current;
    return state ? { ...rest, [item.id]: { url: item.url, state } } : rest;
  });
}

/** Ids of bookmarks whose article is being fetched, for the card to show. */
export const articleFetches = writable<ReadonlySet<string>>(new Set());

function failureOf(error: unknown): ArticleFailure {
  if (error instanceof ArticleFetchError) return error.code;
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return error instanceof TypeError ? 'unreachable' : 'unknown';
}

/** A failure, in words for the card. */
export function articleFailureText(failure: ArticleFailure): string {
  switch (failure) {
    case 'not-found':
      return 'The page is gone.';
    case 'origin-refused':
      return 'The site refused the request.';
    case 'origin-error':
      return 'The site answered with an error.';
    case 'timeout':
      return 'The page took too long to answer.';
    case 'too-large':
      return 'The page is too large.';
    case 'not-html':
      return 'This link is not a web page.';
    case 'no-article':
      return 'No article was found on the page.';
    case 'invalid-url':
      return 'This address can’t be fetched.';
    case 'fetch-failed':
      return 'The page couldn’t be reached.';
    case 'unreachable':
      return 'The link preview service couldn’t be reached.';
    case 'storage':
      return 'The text couldn’t be saved to your storage.';
    default:
      return 'The article couldn’t be fetched.';
  }
}

/**
 * Failures that say the page itself has nothing to keep, or will not hand
 * it over. Looking again on its own would only repeat the answer.
 */
const SETTLED: ReadonlySet<ArticleFailure> = new Set([
  'invalid-url',
  'not-found',
  'origin-refused',
  'too-large',
  'not-html',
  'no-article',
]);

/**
 * Article fetches wait their turn here, one at a time. Sockethub runs only
 * a few across all its clients, and the time a request spends queued there
 * counts toward its timeout.
 */
let fetchQueue: Promise<unknown> = Promise.resolve();

function inFetchQueue<T>(job: () => Promise<T>): Promise<T> {
  const run = fetchQueue.then(job, job);
  fetchQueue = run.catch(() => {});
  return run;
}

/**
 * The address to hand the link preview service: without the part after
 * `#`, which a server never sees anyway and may hold something private.
 * Null for an address that must not be sent: not a web address, or one
 * with a username or password in it.
 */
function addressToFetch(url: string): string | null {
  try {
    const address = new URL(url);
    if (
      (address.protocol !== 'http:' && address.protocol !== 'https:') ||
      address.username ||
      address.password
    ) {
      return null;
    }
    address.hash = '';
    return address.href;
  } catch {
    return null;
  }
}

/** True while `live` is still the bookmark `item` was, at the same address. */
function sameLink(item: BookmarkItem) {
  return (live: InboxItem | undefined): live is BookmarkItem =>
    live?.type === 'bookmark' && live.url === item.url;
}

/**
 * Fetch the article behind a bookmark. Null when nothing was sent: copies
 * are turned off, this device is offline, the link preview service cannot
 * fetch articles, or the bookmark is no longer `wanted`. Rejects when the
 * fetch failed.
 *
 * A request waits its turn behind others, and a lot can change meanwhile:
 * the switches, the service, the bookmark itself. All of it is looked at
 * again when the turn comes, right before the address is sent.
 *
 * `unasked` is a fetch nobody pressed a button for. It also waits for
 * this session's first sync: the opt-out may have been set on another
 * device, and an account can be connected while a request waits.
 */
export async function fetchBookmarkArticle(
  item: BookmarkItem,
  wanted: (live: InboxItem | undefined) => boolean = sameLink(item),
  unasked = false,
): Promise<FetchedArticle | null> {
  const allowed = () =>
    articleCopiesEnabled() &&
    navigator.onLine &&
    (!unasked || get(syncedThisSession));
  // Before the service is asked anything, even what it offers.
  if (!allowed() || !wanted(get(items)[item.id])) return null;
  const endpoint = resolveSockethubEndpoint();
  if (!(await canFetchArticles(endpoint))) return null;
  const address = addressToFetch(item.url);
  if (!address) {
    throw new ArticleFetchError('invalid-url', 'This address is not sent');
  }
  articleFetches.update((ids) => new Set(ids).add(item.id));
  try {
    return await inFetchQueue(async () =>
      allowed() &&
      resolveSockethubEndpoint() === endpoint &&
      wanted(get(items)[item.id])
        ? fetchArticle(address, endpoint)
        : null,
    );
  } finally {
    articleFetches.update((ids) => {
      const rest = new Set(ids);
      rest.delete(item.id);
      return rest;
    });
  }
}

function copyFields(article: FetchedArticle, path: string): ArticleCopyFields {
  return {
    articlePath: path,
    articleWords: article.words,
    articleSavedAt: new Date().toISOString(),
    ...(article.archived
      ? {
          articleArchivedAt: article.archived.time,
          articleArchiveUrl: article.archived.url,
        }
      : {}),
    ...(article.partial ? { articlePartial: true } : {}),
  };
}

/**
 * Store `article` as the bookmark's copy: the file first, then the pointer
 * to it. With `replace`, a copy the bookmark already has is overwritten;
 * without, it is left alone. False when the bookmark changed address, went
 * away or (without `replace`) got a copy meanwhile. With `unasked` (a
 * fetch nobody pressed a button for) a bookmark that was meanwhile marked
 * as looked at is left alone too: its copy may just have been removed on
 * another device.
 */
export async function storeBookmarkArticle(
  item: BookmarkItem,
  article: FetchedArticle,
  replace = false,
  unasked = false,
): Promise<boolean> {
  const path = articleFilePath(item.id);
  const wanted = (current: InboxItem | undefined): current is BookmarkItem =>
    current?.type === 'bookmark' &&
    current.url === item.url &&
    (replace || !current.articlePath) &&
    !(unasked && current.articleChecked);
  // A copy being removed is deleted on the server after its pointer is
  // gone. Storing under the same path must wait for that, or the delete
  // could land on the new file.
  await removals.get(item.id);
  const before = get(items)[item.id];
  if (!wanted(before)) return false;
  const replacing = before.articlePath === path;
  /** The file must not outlive a bookmark that does not point at it. */
  const removeUnlessPointedAt = async () => {
    const live = get(items)[item.id];
    if (!(live?.type === 'bookmark' && live.articlePath === path)) {
      await removeFile(path);
    }
  };
  await storeArticleText(path, article.markdown, replacing);
  const updated = await updateItem(item.id, (current) => {
    if (!wanted(current)) return null;
    const { articleChecked: _checked, ...rest } = withoutArticleCopy(current);
    return {
      ...rest,
      // Like a preview fetch: only a stand-in title (blank, the address)
      // is replaced by the page's own.
      ...(article.title && lacksTitle(current) ? { title: article.title } : {}),
      ...copyFields(article, path),
    };
  }).catch(async (e) => {
    // A file just created has no bookmark pointing at it, and nothing on
    // the card would ever remove it.
    await removeUnlessPointedAt();
    throw e;
  });
  if (!updated) {
    await removeUnlessPointedAt();
    return false;
  }
  // A copy kept under another name has nothing pointing at it now.
  if (before.articlePath && before.articlePath !== path) {
    await removeFile(before.articlePath);
  }
  rememberSearchText(updated, article.markdown);
  return true;
}

/** Remember on the bookmark that its page was looked at and nothing kept. */
async function markChecked(item: BookmarkItem): Promise<void> {
  await updateItem(item.id, (current) =>
    current?.type === 'bookmark' &&
    current.url === item.url &&
    !current.articlePath &&
    !current.articleChecked
      ? { ...current, articleChecked: new Date().toISOString() }
      : null,
  );
}

/** What an attempt to keep a bookmark's article came to. */
export type ArticleKeep =
  /** A copy was stored. */
  | 'saved'
  /** The page has text but does not read as an article; nothing stored. */
  | 'unsure'
  /** Nothing was fetched: turned off, offline, or not offered. */
  | 'unavailable'
  /** The bookmark changed or went away, or already has a copy. */
  | 'gone';

/**
 * Bookmarks already tried this session, whatever came of it: the catch-up
 * below leaves them alone.
 */
const attempted = new Set<string>();

/** Text that was fetched but not kept, should the person ask for it. */
const unsure = new Map<string, { url: string; article: FetchedArticle }>();
const inFlight = new Map<string, Promise<ArticleKeep>>();

async function keepArticle(
  item: BookmarkItem,
  asked: boolean,
): Promise<ArticleKeep> {
  const held = unsure.get(item.id);
  let article = asked && held?.url === item.url ? held.article : null;
  // Still worth fetching for: the same link, without a copy, and on its
  // own only while nobody has looked at it.
  const same = sameLink(item);
  const wanted = (live: InboxItem | undefined) =>
    same(live) && !live.articlePath && (asked || !live.articleChecked);
  if (!article) {
    try {
      article = await fetchBookmarkArticle(item, wanted, !asked);
    } catch (e) {
      const failure = failureOf(e);
      note(item, failure);
      if (!asked && SETTLED.has(failure)) await markChecked(item);
      throw e;
    }
  }
  if (!article) return wanted(get(items)[item.id]) ? 'unavailable' : 'gone';
  if (!asked && article.confidence !== 'high') {
    unsure.set(item.id, { url: item.url, article });
    note(item, 'unsure');
    await markChecked(item);
    return 'unsure';
  }
  unsure.delete(item.id);
  let stored: boolean;
  try {
    stored = await storeBookmarkArticle(item, article, false, !asked);
  } catch (e) {
    note(item, 'storage');
    throw e;
  }
  note(item);
  return stored ? 'saved' : 'gone';
}

/**
 * Fetch and keep the article of a bookmark that has no copy. On its own
 * (`asked` false) only a page rated as an article is kept; when the person
 * asks from the card, whatever text the page has is. One attempt runs per
 * bookmark at a time. Rejects when the fetch or the storing failed; the
 * reason is in {@link articleNotes} for the card.
 */
export function keepBookmarkArticle(
  item: BookmarkItem,
  asked = false,
): Promise<ArticleKeep> {
  if (item.articlePath) return Promise.resolve('gone');
  const running = inFlight.get(item.id);
  // Someone asking outranks an attempt already under way: it may be about
  // to turn the page down.
  if (running) {
    return asked
      ? running.then(
          // Turned down, or never sent (it was still waiting for the first
          // sync): asking is a request of its own.
          (result) =>
            result === 'unsure' || result === 'unavailable'
              ? keepBookmarkArticle(item, true)
              : result,
          () => keepBookmarkArticle(item, true),
        )
      : running;
  }
  attempted.add(item.id);
  const run = keepArticle(item, asked)
    .then((result) => {
      // Nothing was sent (offline, turned off, not offered): the bookmark
      // has not been tried, and the catch-up may take it up later.
      if (result === 'unavailable') attempted.delete(item.id);
      return result;
    })
    .finally(() => {
      if (inFlight.get(item.id) === run) inFlight.delete(item.id);
    });
  inFlight.set(item.id, run);
  return run;
}

/** Removals still deleting their file, by bookmark id. Never reject. */
const removals = new Map<string, Promise<unknown>>();

/**
 * Remove a bookmark's article copy: the pointer first, so a card never
 * offers a file that is already gone. The bookmark is marked as looked at,
 * so the copy is not fetched again on its own.
 */
export async function removeBookmarkArticle(
  item: BookmarkItem,
): Promise<boolean> {
  let path: string | undefined;
  let copy: ArticleCopyFields = {};
  const updated = await updateItem(item.id, (current) => {
    if (current?.type !== 'bookmark' || !current.articlePath) return null;
    path = current.articlePath;
    copy = articleCopyOf(current);
    return {
      ...withoutArticleCopy(current),
      articleChecked: new Date().toISOString(),
    };
  });
  if (!updated || !path) return false;
  const deleting = removeFile(path, true);
  const settled = deleting
    .catch(() => {})
    .finally(() => {
      if (removals.get(item.id) === settled) removals.delete(item.id);
    });
  removals.set(item.id, settled);
  try {
    await deleting;
  } catch (e) {
    // The text is still on the server. The pointer goes back, so the card
    // still shows the copy and it can be removed again.
    await updateItem(item.id, (current) => {
      if (current?.type !== 'bookmark' || current.articlePath) return null;
      const { articleChecked: _checked, ...rest } = current;
      return { ...rest, ...copy };
    });
    throw e;
  }
  forgetSearchText(item.id);
  return true;
}

/**
 * The follow-up for a bookmark this app just created: its preview, then
 * its article. One after the other, so the two do not write the bookmark
 * at the same moment. Never rejects: a capture must not fail because of
 * what is fetched for it afterwards.
 */
export function fillNewBookmark(
  item: BookmarkItem,
  preview = true,
): Promise<void> {
  if (isSaveDataEnabled() || getNetworkQuality() === 'offline') {
    return Promise.resolve();
  }
  // Claimed at once, so the catch-up below leaves it to this call.
  attempted.add(item.id);
  return (preview ? enrichBookmark(item) : Promise.resolve())
    .catch(() => {})
    .then(() => keepBookmarkArticle(item))
    .then(
      () => {},
      (e) => console.warn('Keeping the article failed:', item.url, e),
    );
}

// ---- Bookmarks that arrive without a copy ----

/**
 * How far back the catch-up looks. Older links are for the person to
 * decide on (Settings → Link previews): fetching the text of every link
 * ever saved is not something to start unasked.
 */
const CATCH_UP_DAYS = 30;
const CATCH_UP_SETTLE_MS = 3000;

/** True when background article fetches should yield to Save-Data or 2G links. */
function isPausedForNetwork(): boolean {
  if (isSaveDataEnabled()) return true;
  const effectiveType = getEffectiveConnectionType();
  return effectiveType === 'slow-2g' || effectiveType === '2g';
}

function getSyncingStore() {
  try {
    return syncing;
  } catch {
    return undefined;
  }
}

function isRsSyncing(): boolean {
  const store = getSyncingStore();
  return store ? get(store) : false;
}

/** True for a bookmark nobody has looked at for an article yet. */
export function lacksArticleCheck(item: InboxItem): item is BookmarkItem {
  return item.type === 'bookmark' && !item.articlePath && !item.articleChecked;
}

function isRecent(item: BookmarkItem, now: number): boolean {
  const created = Date.parse(item.createdAt);
  return (
    !Number.isNaN(created) && now - created < CATCH_UP_DAYS * 24 * 3600 * 1000
  );
}

async function catchUp(stopped: () => boolean): Promise<void> {
  // Not before this session has synced: the opt-out may have been set on
  // another device, and this one would act on what it last knew. Also yield
  // while RS sync is active or when the user is on Save-Data / 2G.
  if (get(restoring) || !get(syncedThisSession) || isRsSyncing()) return;
  if (!articleCopiesEnabled() || !navigator.onLine || isPausedForNetwork()) {
    return;
  }
  const now = Date.now();
  const waiting = Object.values(get(items)).filter(
    (item): item is BookmarkItem =>
      lacksArticleCheck(item) && isRecent(item, now) && !attempted.has(item.id),
  );
  // The link preview service is only asked what it offers once a link is
  // waiting: an app with nothing to fetch contacts nobody.
  if (waiting.length === 0 || !(await canKeepArticles())) return;
  for (const item of waiting) {
    // The snapshot may be stale by now; act on the live bookmark.
    const live = get(items)[item.id];
    if (!live || !lacksArticleCheck(live) || attempted.has(live.id)) continue;
    if (
      stopped() ||
      isRsSyncing() ||
      !articleCopiesEnabled() ||
      !navigator.onLine ||
      isPausedForNetwork()
    ) {
      return;
    }
    await keepBookmarkArticle(live).catch((e) => {
      console.warn('Keeping the article failed:', live.url, e);
    });
  }
}

/**
 * Keep the article of recent bookmarks that arrive without one: a link
 * shared from a phone or saved by the extension's right-click menu is
 * stored by a client that fetches nothing. Runs while the app is open,
 * a few seconds after the items last changed. Returns a function that
 * stops it.
 */
export function startArticleCatchUp(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let stopped = false;
  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await catchUp(() => stopped);
    } finally {
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => void run(), CATCH_UP_SETTLE_MS);
  };
  const syncingStore = getSyncingStore();
  const stops = [
    items.subscribe(schedule),
    restoring.subscribe(schedule),
    syncedThisSession.subscribe(schedule),
    userSettings.subscribe(schedule),
    ...(syncingStore ? [syncingStore.subscribe(schedule)] : []),
  ];
  window.addEventListener('online', schedule);
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const stop of stops) stop();
    window.removeEventListener('online', schedule);
  };
}

// ---- Older links, from Settings ----

/** Non-null while a pass over older links is running. */
export const bulkArticleProgress = writable<{
  done: number;
  total: number;
} | null>(null);

/** Bookmarks a "Save article text" pass would look at. */
export function articleCandidates(
  all: Record<string, InboxItem>,
): BookmarkItem[] {
  return Object.values(all).filter(lacksArticleCheck);
}

/** What a "Save article text" pass did, by outcome. */
export interface ArticleCopySummary {
  saved: number;
  /** The page has no article to keep, or will not hand it over. */
  none: number;
  /** Failed in a way that may pass; still a candidate next time. */
  failed: number;
  total: number;
}

/**
 * Keep the article of every bookmark nobody has looked at yet. Returns a
 * summary for the completion toast, or null when a pass is already running
 * or articles cannot be fetched. Safe to interrupt and run again: a
 * bookmark that got its copy, or has none to give, is no longer a
 * candidate.
 */
export async function saveAllBookmarkArticles(): Promise<ArticleCopySummary | null> {
  if (get(bulkArticleProgress)) return null;
  // Claimed before the first wait, so a second press cannot start another.
  bulkArticleProgress.set({ done: 0, total: 0 });
  const summary: ArticleCopySummary = {
    saved: 0,
    none: 0,
    failed: 0,
    total: 0,
  };
  try {
    if (!(await canKeepArticles())) return null;
    const candidates = articleCandidates(get(items));
    summary.total = candidates.length;
    bulkArticleProgress.set({ done: 0, total: candidates.length });
    for (const item of candidates) {
      try {
        const live = get(items)[item.id];
        const result =
          live && lacksArticleCheck(live)
            ? await keepBookmarkArticle(live)
            : 'gone';
        if (result === 'saved') summary.saved++;
        else if (result === 'unavailable') summary.failed++;
        else if (result === 'unsure') summary.none++;
        // 'gone': deleted, or given a copy, during the pass. Not counted.
      } catch (e) {
        console.warn('Keeping the article failed:', item.url, e);
        if (SETTLED.has(failureOf(e))) summary.none++;
        else summary.failed++;
      } finally {
        bulkArticleProgress.update((p) => (p ? { ...p, done: p.done + 1 } : p));
      }
    }
  } finally {
    bulkArticleProgress.set(null);
  }
  return summary;
}

// ---- Reading and searching ----

/**
 * An article copy without the `#` title it may start with: the reading
 * view shows the bookmark's title above the text.
 */
export function articleBody(markdown: string): string {
  return markdown.replace(/^\s*#[ \t]+[^\n]*(?:\n+|$)/, '');
}

/**
 * The text of saved articles, ready to search, by bookmark id. The files
 * are not part of the items, so they are read when search is opened: from
 * this device's own copies where it has them, otherwise from the server.
 */
export const articleSearchText = writable<Record<string, string>>({});

/** Which copy each entry above was read from, to notice a replaced one. */
const searchTextOf = new Map<string, string>();
/** Longest text kept per article; a search needs no more of a book. */
const MAX_SEARCH_CHARS = 200_000;
const SEARCH_READS_AT_ONCE = 4;

const copyKey = (item: BookmarkItem) =>
  `${item.articlePath}|${item.articleSavedAt ?? ''}`;

function rememberSearchText(item: BookmarkItem, markdown: string): void {
  searchTextOf.set(item.id, copyKey(item));
  const text = normalize(markdown.slice(0, MAX_SEARCH_CHARS));
  articleSearchText.update((current) => ({ ...current, [item.id]: text }));
}

function forgetSearchText(id: string): void {
  if (!searchTextOf.delete(id)) return;
  articleSearchText.update(({ [id]: _gone, ...rest }) => rest);
}

let searchLoad: Promise<void> | null = null;

async function readSearchText(): Promise<void> {
  const all = get(items);
  for (const id of [...searchTextOf.keys()]) {
    const item = all[id];
    if (item?.type !== 'bookmark' || !item.articlePath) forgetSearchText(id);
  }
  const wanted = Object.values(all).filter(
    (item): item is BookmarkItem =>
      item.type === 'bookmark' &&
      !!item.articlePath &&
      searchTextOf.get(item.id) !== copyKey(item),
  );
  const worker = async () => {
    for (let item = wanted.shift(); item; item = wanted.shift()) {
      const path = item.articlePath as string;
      const text =
        (await cachedArticleText(path)) ??
        (await cachedArticleText(path, true));
      // Unreadable for now (offline, not on this device): asked again the
      // next time search is opened. So is a copy replaced during the read:
      // what was read may be the text it had before.
      const live = get(items)[item.id];
      if (
        text !== null &&
        live?.type === 'bookmark' &&
        copyKey(live) === copyKey(item)
      ) {
        rememberSearchText(item, text);
      }
    }
  };
  await Promise.all(Array.from({ length: SEARCH_READS_AT_ONCE }, worker));
}

/**
 * Read the saved articles not yet in {@link articleSearchText}. Calls made
 * while a read is running share it, then look once more for what changed.
 */
export function loadArticleSearchText(): Promise<void> {
  if (!searchLoad) {
    searchLoad = readSearchText().finally(() => {
      searchLoad = null;
    });
    return searchLoad;
  }
  return searchLoad.then(() => loadArticleSearchText());
}
