import type { InboxItem } from '@inbox-rs/rs-module';

/**
 * Tags: free-form labels an item carries, stored on the item as their names
 * (`InboxItemBase.tags`). A name is lowercase, has no spaces and no leading
 * `#`; the `#` is only how a tag is written and shown.
 *
 * This module is pure. Writes live in `tag-actions.ts`.
 */

const MAX_TAG_LENGTH = 40;

/** A tag's stored name for whatever was typed, or '' when nothing is left. */
export function normalizeTag(raw: string): string {
  return raw
    .normalize('NFC')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .slice(0, MAX_TAG_LENGTH);
}

/** Normalized, without blanks or repeats, in the order given. */
export function cleanTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = normalizeTag(raw);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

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

// A `#word` at the start or after whitespace, made of the characters a
// tag name can hold. `C#`, a URL's `#fragment` and a markdown heading
// (`# Title`) are not tags.
const TITLE_TAG = /(^|\s)#([\p{L}\p{N}_-]+)/gu;
const HAS_LETTER = /\p{L}/u;

/** Whether `#name` typed in a title is read as this tag (it needs a letter). */
export function readsAsTitleTag(name: string): boolean {
  return HAS_LETTER.test(name);
}

/**
 * Take the `#words` out of a typed title. A number alone (`#123`) stays in
 * the title: that is an issue or a house number, not a tag. A title made of
 * nothing but tags is kept whole, so there is still something to call it.
 */
export function splitTitleTags(text: string): {
  title: string;
  tags: string[];
} {
  const tags: string[] = [];
  // Composed first, so an accent typed as a separate mark stays in its word.
  const title = text
    .normalize('NFC')
    .replace(TITLE_TAG, (whole, lead: string, word: string) => {
      if (!readsAsTitleTag(word)) return whole;
      tags.push(word);
      return lead;
    })
    .replace(/\s+/g, ' ')
    .trim();
  // Nothing taken out: the title is left exactly as typed.
  if (!title || !tags.length) return { title: text.trim(), tags: [] };
  return { title, tags: cleanTags(tags) };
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
  const match = /(?:^|\s)#([\p{L}\p{N}_-]*)$/u.exec(before);
  if (!match) return null;
  const rest = /^[\p{L}\p{N}_-]*/u.exec(text.slice(caret))?.[0] ?? '';
  return {
    start: caret - match[1].length - 1,
    end: caret + rest.length,
    fragment: match[1].toLowerCase(),
  };
}

export interface TagCount {
  tag: string;
  count: number;
}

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
  const base: TagFilter = { tags: filter.tags, untagged: false };
  return tagCounts(items).map(({ tag }) => {
    const on = !filter.untagged && filter.tags.includes(tag);
    const next = on ? base : { ...base, tags: [...base.tags, tag] };
    return {
      tag,
      on,
      count: items.filter((item) => matchesTagFilter(item, next)).length,
    };
  });
}

/** Drop tags the list no longer has, so a stale filter can't hide everything. */
export function pruneFilter(
  filter: TagFilter,
  items: readonly InboxItem[],
): TagFilter {
  if (!filter.tags.length) return filter;
  const present = new Set(items.flatMap(itemTags));
  const tags = filter.tags.filter((tag) => present.has(tag));
  return tags.length === filter.tags.length ? filter : { ...filter, tags };
}
