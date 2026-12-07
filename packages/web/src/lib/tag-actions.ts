import type { InboxItem } from '@inbox-rs/rs-module';
import { derived, get } from 'svelte/store';
import { items, updateItem } from './stores';
import { itemTags, normalizeTag, tagCounts, withTags } from './tags';

/** Every tag in use, with how many items carry it. */
export const allTags = derived(items, ($items) =>
  tagCounts(Object.values($items)),
);

/**
 * Change an item's tags. `change` gets the tags the stored item has at the
 * moment of the write (inside its queue), not the ones on screen: two quick
 * edits each build on the other, and neither is lost.
 */
export function changeItemTags(
  id: string,
  change: (tags: string[]) => readonly string[],
): Promise<InboxItem | null> {
  return updateItem(id, (current) => {
    if (!current) return null;
    const next = withTags(current, change(itemTags(current)));
    return sameTags(itemTags(current), itemTags(next)) ? null : next;
  });
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, i) => tag === b[i]);
}

/**
 * Rewrite every item that carries `from`: with `to` in its place, or
 * without it when `to` is null. Tags are stored by name on each item, so
 * this is one write per item, each to its own document. Renaming to a tag
 * that already exists merges the two. Returns how many items changed.
 */
async function rewriteTag(from: string, to: string | null): Promise<number> {
  const carriers = Object.values(get(items)).filter((item) =>
    itemTags(item).includes(from),
  );
  let changed = 0;
  for (const { id } of carriers) {
    const written = await updateItem(id, (current) => {
      if (!current || !itemTags(current).includes(from)) return null;
      const tags = itemTags(current).flatMap((tag) =>
        tag === from ? (to ? [to] : []) : [tag],
      );
      return withTags(current, tags);
    });
    if (written) changed += 1;
  }
  return changed;
}

export function renameTag(from: string, to: string): Promise<number> {
  const name = normalizeTag(to);
  if (!name || name === from) return Promise.resolve(0);
  return rewriteTag(from, name);
}

export function deleteTag(tag: string): Promise<number> {
  return rewriteTag(tag, null);
}
