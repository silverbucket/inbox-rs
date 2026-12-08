/**
 * Tag names: what a tag is called, and how one is read out of typed text.
 * Shared by every client that writes items (web app, quick capture, browser
 * extension, Thunderbird add-on), so they all agree on what `#Garden`, or
 * `garden, buy` typed in a Tags field, is stored as.
 *
 * A tag's stored name is lowercase, has no spaces and no leading `#`; the
 * `#` is only how a tag is written and shown. Items carry their tags as
 * names (`InboxItemBase.tags`).
 */

const MAX_TAG_LENGTH = 40;

/** A tag's stored name for whatever was typed, or '' when nothing is left. */
export function normalizeTag(raw: string): string {
  return (
    raw
      .normalize('NFC')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/\s+/g, '-')
      // Marks too: many scripts write their vowels as marks on a letter.
      .replace(/[^\p{L}\p{M}\p{N}_-]/gu, '')
      .slice(0, MAX_TAG_LENGTH)
  );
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

/**
 * The tags typed in a field that holds nothing else: separated by spaces or
 * commas, each with or without its `#` (`garden, #buy weekend`).
 */
export function parseTagList(text: string): string[] {
  return cleanTags(text.split(/[\s,]+/));
}

/** A tag in use and how many items carry it. */
export interface TagCount {
  tag: string;
  count: number;
}

// The name being typed at the end of a Tags field.
const LAST_NAME = /[^\s,]*$/;

/**
 * Tags to offer under a Tags field (the kind {@link parseTagList} reads):
 * the ones in use that start with the name being typed at the end of the
 * field, or the most used ones when no name has been started. Tags already
 * in the field are not offered again.
 */
export function suggestForTagList(
  text: string,
  known: readonly TagCount[],
  limit = 6,
): TagCount[] {
  const last = LAST_NAME.exec(text)?.[0] ?? '';
  const typed = normalizeTag(last);
  // Something typed that no tag name can hold (`#`, `!!`) offers nothing.
  if (last.replace(/^#+/, '') && !typed) return [];
  const taken = parseTagList(text.slice(0, text.length - last.length));
  return known
    .filter(
      (k) =>
        k.tag.startsWith(typed) && k.tag !== typed && !taken.includes(k.tag),
    )
    .slice(0, limit);
}

/** The field's text with the name being typed replaced by `tag`. */
export function completeTagList(text: string, tag: string): string {
  const last = LAST_NAME.exec(text)?.[0] ?? '';
  return `${text.slice(0, text.length - last.length)}${tag} `;
}

// A `#word` at the start or after whitespace, made of the characters a
// tag name can hold. `C#`, a URL's `#fragment` and a markdown heading
// (`# Title`) are not tags.
const TITLE_TAG = /(^|\s)#([\p{L}\p{M}\p{N}_-]+)/gu;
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
