/**
 * Decide what a capture-bar input should become: a bookmark (a single
 * http/https URL or bare dotted host), a note (anything else, including text
 * that merely contains a URL), or empty. Pure — the single source of truth
 * shared by CaptureBar (desktop) and CaptureSheet (mobile).
 */
import { splitTitleTags } from '@inbox-rs/rs-module';

export type CaptureKind =
  | { kind: 'bookmark'; url: string }
  | { kind: 'note'; body: string }
  | { kind: 'empty' };

/** Classify raw quick-capture input while preserving non-URL note content. */
export function detectCaptureKind(raw: string): CaptureKind {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };
  const url = bookmarkUrlFromText(text);
  if (url) return { kind: 'bookmark', url };
  return { kind: 'note', body: raw };
}

/**
 * The `#words` of a note typed on one line, taken out of it as tags. Text
 * with a line break is left whole: several lines are writing, and a `#` in
 * them is content. So is anything pasted, which the caller never sends here
 * (a pasted sentence or tweet has hashtags of its own).
 */
export function splitNoteTags(body: string): { body: string; tags: string[] } {
  if (/[\r\n]/.test(body.trim())) return { body, tags: [] };
  const { title, tags } = splitTitleTags(body);
  return tags.length ? { body: title, tags } : { body, tags: [] };
}

/**
 * The `#words` typed in the caption of a file being captured, taken out of
 * it as tags. Unlike a note, the file has a name of its own, so a caption
 * that is nothing but tags leaves no title behind.
 */
export function splitCaptionTags(caption: string): {
  title: string;
  tags: string[];
} {
  // `splitTitleTags` keeps a title made only of tags whole; the stand-in
  // word gives it something to keep, and is taken off again.
  const { title, tags } = splitTitleTags(`. ${caption}`);
  return tags.length
    ? { title: title.slice(1).trim(), tags }
    : { title: caption.trim(), tags: [] };
}

/** Return a normalized URL only when the complete value is a single bookmark URL. */
export function bookmarkUrlFromText(text: string): string | null {
  if (/\s/.test(text)) return null; // multi-token => note
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    // Has an explicit scheme: only http/https qualify.
    if (!/^https?:\/\//i.test(text)) return null;
    return isHttpUrl(text) ? text : null;
  }
  // No scheme: require a dotted host whose last label looks like a TLD.
  const host = text.split(/[/?#]/, 1)[0];
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) return null;
  const lastLabel = host.split('.').pop() ?? '';
  if (!/^[a-z]{2,}$/i.test(lastLabel)) return null;
  const candidate = `https://${text}`;
  return isHttpUrl(candidate) ? candidate : null;
}

/** Recover a URL-only note after a Markdown editor has wrapped the URL. */
export function bookmarkUrlFromNoteBody(body: string): string | null {
  const text = body.trim();
  const direct = bookmarkUrlFromText(text);
  if (direct) return direct;

  const markdownLink = text.match(/^\[[^\]]*\]\((https?:\/\/.+)\)$/i);
  if (markdownLink) return bookmarkUrlFromText(markdownLink[1]);

  const autolink = text.match(/^<(https?:\/\/[^\s>]+)>$/i);
  if (autolink) return bookmarkUrlFromText(autolink[1]);

  const htmlLink = text.match(
    /^(?:<p>)?<a\s+[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>.*<\/a>(?:<\/p>)?$/i,
  );
  return htmlLink ? bookmarkUrlFromText(htmlLink[1]) : null;
}

/** Check that a complete value is an absolute HTTP(S) URL with a host. */
function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}
