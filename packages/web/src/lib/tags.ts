import type { InboxItem, TagCount } from '@inbox-rs/rs-module';
import { cleanTags, normalizeTag, readsAsTitleTag } from '@inbox-rs/rs-module';

/**
 * Tags: free-form labels an item carries, stored on the item as their names
 * (`InboxItemBase.tags`). A name is lowercase, has no spaces and no leading
 * `#`; the `#` is only how a tag is written and shown.
 *
 * What a tag is called, and how `#words` are read out of a title, is
 * defined once in `@inbox-rs/rs-module` (the extension and the Thunderbird
 * add-on use the same rules) and passed through here.
 *
 * This module is pure. Writes live in `tag-actions.ts`.
 */

export {
  cleanTags,
  normalizeTag,
  parseTagList,
  readsAsTitleTag,
  splitTitleTags,
} from '@inbox-rs/rs-module';

export function itemTags(item: InboxItem): string[] {
  return Array.isArray(item.tags) ? item.tags : [];
}

/** The item with exactly these tags; no `tags` field at all when empty. */
export function withTags<T extends InboxItem>(
  item: T,
  tags: readonly string[],
): T {
  const next = { ...item };
  const clean = cleanTags(tags);
  if (clean.length) next.tags = clean;
  else delete next.tags;
  return next;
}

/**
 * The `#word` being typed at the caret, if any: where it starts and ends in
 * `text`, and what has been typed of it so far (without the `#`).
 */
export function tagAtCaret(
  text: string,
  caret: number,
): { start: number; end: number; fragment: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)#([\p{L}\p{M}\p{N}_-]*)$/u.exec(before);
  if (!match) return null;
  const rest = /^[\p{L}\p{M}\p{N}_-]*/u.exec(text.slice(caret))?.[0] ?? '';
  return {
    start: caret - match[1].length - 1,
    end: caret + rest.length,
    fragment: match[1].toLowerCase(),
  };
}

export type { TagCount };

/** Every tag on `items` with how many carry it: most used first, then A–Z. */
export function tagCounts(items: Iterable<InboxItem>): TagCount[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const tag of itemTags(item)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * Known tags that start with what was typed, leaving out `exclude`. For
 * title fields: a tag `#name` would not be read back as (a number alone,
 * which a title keeps as text) is not offered.
 */
export function suggestTags(
  known: readonly TagCount[],
  fragment: string,
  exclude: readonly string[] = [],
  limit = 5,
): TagCount[] {
  const typed = normalizeTag(fragment);
  return known
    .filter(
      (k) =>
        k.tag.startsWith(typed) &&
        readsAsTitleTag(k.tag) &&
        !exclude.includes(k.tag),
    )
    .slice(0, limit);
}

/**
 * What a list is narrowed to. Several tags narrow together (an item needs
 * all of them); `untagged` asks for items with no tag and stands alone.
 */
export interface TagFilter {
  tags: string[];
  untagged: boolean;
}

export const NO_TAG_FILTER: TagFilter = { tags: [], untagged: false };

export function isFiltering(filter: TagFilter): boolean {
  return filter.untagged || filter.tags.length > 0;
}

export function matchesTagFilter(item: InboxItem, filter: TagFilter): boolean {
  const tags = itemTags(item);
  if (filter.untagged) return tags.length === 0;
  return filter.tags.every((tag) => tags.includes(tag));
}

/** Turn one tag on or off. Picking a tag leaves "No tag", and the reverse. */
export function toggleTag(filter: TagFilter, tag: string): TagFilter {
  return {
    untagged: false,
    tags: filter.tags.includes(tag)
      ? filter.tags.filter((t) => t !== tag)
      : [...filter.tags, tag],
  };
}

export function toggleUntagged(filter: TagFilter): TagFilter {
  return { tags: [], untagged: !filter.untagged };
}

export interface TagChoice extends TagCount {
  on: boolean;
}

/**
 * The tags to offer as filter choices, each with the number of items that
 * would be left if it were added to the filter. A tag that would leave
 * nothing has a count of 0, so the caller can show it as unavailable.
 */
export function tagChoices(
  items: readonly InboxItem[],
  filter: TagFilter,
): TagChoice[] {
  const overallCounts = new Map<string, number>();
  const coCounts = new Map<string, number>();
  const active = new Set(filter.tags);
  let baseMatchCount = 0;

  for (const item of items) {
    const tags = itemTags(item);
    if (tags.length === 0) {
      if (active.size === 0) baseMatchCount++;
      continue;
    }

    let seen: Set<string> | null = null;
    let matchedActive = 0;
    for (const tag of tags) {
      overallCounts.set(tag, (overallCounts.get(tag) ?? 0) + 1);
      if (tags.length > 1) {
        if (!seen) seen = new Set<string>();
        if (seen.has(tag)) continue;
        seen.add(tag);
      }
      if (active.size > 0 && active.has(tag)) {
        matchedActive++;
      }
    }

    if (matchedActive === active.size) {
      baseMatchCount++;
      const uniqueTags = seen ?? tags;
      for (const tag of uniqueTags) {
        coCounts.set(tag, (coCounts.get(tag) ?? 0) + 1);
      }
    }
  }

  return [...overallCounts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => {
      const on = !filter.untagged && active.has(tag);
      return {
        tag,
        on,
        count: on ? baseMatchCount : (coCounts.get(tag) ?? 0),
      };
    });
}

/**
 * Drop what the list no longer has, so a stale filter can't hide
 * everything: tags no item carries, and "No tag" once every item has one.
 */
export function pruneFilter(
  filter: TagFilter,
  items: readonly InboxItem[],
): TagFilter {
  if (filter.untagged) {
    return items.some((item) => itemTags(item).length === 0)
      ? filter
      : NO_TAG_FILTER;
  }
  if (!filter.tags.length) return filter;
  const present = new Set(items.flatMap(itemTags));
  const tags = filter.tags.filter((tag) => present.has(tag));
  return tags.length === filter.tags.length ? filter : { ...filter, tags };
}
