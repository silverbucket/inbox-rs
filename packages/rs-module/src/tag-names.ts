/**
 * The tags already in use, for clients that do not keep the items: the
 * browser extension, the Thunderbird add-on and the quick capture app.
 *
 * Tags are stored by name on each item, so the names are found by reading
 * the items. The folder listing gives every item's ETag, and what was read
 * before is remembered with the ETag it was read at: after the first run
 * only new and changed items are fetched. The first run is one request per
 * item, so progress is saved as it goes and an interrupted read (a popup
 * that closes) continues where it stopped.
 */

import type { BrowserStorageArea, DirectRS } from './runtime.js';
import { cleanTags, type TagCount } from './tags.js';

/** What is remembered between runs. */
export interface TagNameCache {
  /** Whose storage this was read from: another account starts over. */
  account: string;
  /** Item id → the ETag it was read at and its tags (left out when none). */
  items: Record<string, { etag: string; tags?: string[] }>;
}

/** Where a client keeps its {@link TagNameCache}. */
export interface TagNameStorage {
  read(): Promise<unknown>;
  write(cache: TagNameCache): Promise<void>;
}

/** Default storage key used by {@link browserTagNameStorage}. */
export const TAG_NAMES_STORAGE_KEY = 'inbox-rs-tag-names';

/** Keep the cache in a `browser.storage.local`-shaped area. */
export function browserTagNameStorage(
  area: BrowserStorageArea,
  key: string = TAG_NAMES_STORAGE_KEY,
): TagNameStorage {
  return {
    read: async () => (await area.get(key))?.[key],
    write: (cache) => area.set({ [key]: cache }),
  };
}

/** A stored value as a cache for `account`, or an empty one. */
function cacheFor(account: string, stored: unknown): TagNameCache {
  const empty: TagNameCache = { account, items: {} };
  if (!stored || typeof stored !== 'object') return empty;
  const { account: owner, items } = stored as Partial<TagNameCache>;
  if (owner !== account || !items || typeof items !== 'object') return empty;
  return { account, items };
}

/** Every tag in the cache with how many items carry it: most used first, then A–Z. */
export function countTagNames(cache: TagNameCache): TagCount[] {
  const counts = new Map<string, number>();
  for (const { tags } of Object.values(cache.items)) {
    for (const tag of tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export interface RefreshTagNamesOptions {
  /** Item requests in flight at once. */
  concurrency?: number;
  /** Called with the cache so far after every `saveEvery` items read, and at the end. */
  save?: (cache: TagNameCache) => Promise<void>;
  saveEvery?: number;
}

/**
 * Bring a cache up to date with the items on the server. Items whose ETag
 * is unchanged are not fetched; items no longer listed are dropped. An item
 * that cannot be read is left out and tried again on the next run.
 */
export async function refreshTagNames(
  rs: Pick<DirectRS, 'listFolder' | 'getObject'>,
  cache: TagNameCache,
  options: RefreshTagNamesOptions = {},
): Promise<TagNameCache> {
  const { concurrency = 6, save, saveEvery = 40 } = options;
  const listing = await rs.listFolder('items/');
  const next: TagNameCache = { account: cache.account, items: {} };
  const stale: string[] = [];
  for (const [id, etag] of Object.entries(listing)) {
    const known = cache.items[id];
    if (known && etag && known.etag === etag) next.items[id] = known;
    else stale.push(id);
  }
  const dropped = Object.keys(cache.items).some((id) => !(id in listing));
  if (!stale.length) {
    if (dropped) await save?.(next);
    return next;
  }

  let unsaved = 0;
  let at = 0;
  const worker = async () => {
    while (at < stale.length) {
      const id = stale[at++];
      try {
        const item = await rs.getObject<{ tags?: unknown }>(`items/${id}`);
        if (!item) continue;
        const tags = Array.isArray(item.tags)
          ? cleanTags(item.tags.filter((t) => typeof t === 'string'))
          : [];
        next.items[id] = tags.length
          ? { etag: listing[id], tags }
          : { etag: listing[id] };
      } catch {
        continue;
      }
      if (save && ++unsaved >= saveEvery) {
        unsaved = 0;
        await save(next);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, stale.length) }, worker),
  );
  await save?.(next);
  return next;
}

/**
 * Hand `onTags` the tags in use: at once from what is remembered, then
 * again after reading what changed on the server. Suggestions are a
 * convenience, so a failed read keeps what there was and is not an error.
 */
export async function loadTagNames(
  rs: Pick<DirectRS, 'listFolder' | 'getObject'>,
  account: string,
  storage: TagNameStorage,
  onTags: (tags: TagCount[]) => void,
): Promise<void> {
  try {
    const cache = cacheFor(account, await storage.read());
    if (Object.keys(cache.items).length) onTags(countTagNames(cache));
    const fresh = await refreshTagNames(rs, cache, {
      save: async (partial) => {
        await storage.write(partial);
        onTags(countTagNames(partial));
      },
    });
    onTags(countTagNames(fresh));
  } catch {
    // Offline, or the server said no: the field works without suggestions.
  }
}
