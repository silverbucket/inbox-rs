import {
  ARTICLE_MIME_TYPE,
  type ArticleCopyFields,
  applySchedule,
  articleFilePath,
  type BookmarkItem,
  eventSchedule,
  type ImageItem,
  isPlaceholderImage,
  type LinkEvent,
  type UserSettings,
} from '@inbox-rs/rs-module';
import browser from 'webextension-polyfill';
import type { DirectRS } from '../lib/rs';
import { recognisableTitle } from '../lib/title';
import type { ExtractedArticle } from './article';

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

/** Check if a URL points directly to an image file */
export function isImageUrl(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico|tiff?)$/.test(pathname);
  } catch {
    return false;
  }
}

/** Determine if the page is a direct image based on contentType and URL */
export function isDirectImagePage(
  contentType: string | undefined,
  url: string,
): boolean {
  if (contentType?.startsWith('image/')) return true;
  return isImageUrl(url);
}

export interface SaveImageParams {
  rs: DirectRS;
  id: string;
  pageUrl: string;
  pageTitle: string;
  pageNote: string;
  /** Tag names (already cleaned) to put on the saved item. */
  tags?: readonly string[];
  createdAt: string;
}

/** Save the current page as an ImageItem (for direct image pages) */
export async function saveAsImage(
  params: SaveImageParams,
): Promise<ImageItem | null> {
  const { rs, id, pageUrl, pageTitle, pageNote, tags, createdAt } = params;
  const guessedExt =
    pageUrl.match(/\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|tiff?)/i)?.[1] ||
    'jpg';
  const filePath = `files/${id}.${guessedExt}`;

  const result = await browser.runtime.sendMessage({
    type: 'download-and-store-image',
    url: pageUrl,
    filePath,
  });

  if (!result?.ok) return null;

  const item: ImageItem = {
    id,
    type: 'image',
    title: pageTitle || pageUrl.split('/').pop() || 'Saved image',
    filePath,
    mimeType:
      result.mimeType || EXT_TO_MIME[guessedExt.toLowerCase()] || 'image/jpeg',
    sourceUrl: pageUrl,
    createdAt,
    ...(pageNote ? { description: pageNote } : {}),
    ...(tags?.length ? { tags: [...tags] } : {}),
  };
  await rs.store(item);
  return item;
}

export interface SavePageParams {
  rs: DirectRS;
  id: string;
  pageUrl: string;
  pageTitle: string;
  pageNote: string;
  pageDescription: string;
  embeddedContent: string;
  tweetImages: string[];
  ogImage: string;
  favicon: string;
  siteName: string;
  /** The page's declared event, from the fetched link metadata. */
  event?: LinkEvent;
  /**
   * Reads the article out of the open page, or null when it has none.
   * Called only when the user's settings allow a text copy to be kept.
   */
  readArticle?: () => Promise<ExtractedArticle | null>;
  /** Tag names (already cleaned) to put on the saved item. */
  tags?: readonly string[];
  createdAt: string;
}

/** Save the current page as a BookmarkItem (for normal pages) */
export async function saveAsBookmark(
  params: SavePageParams,
): Promise<BookmarkItem> {
  const {
    rs,
    id,
    pageUrl,
    pageTitle,
    pageNote,
    pageDescription,
    embeddedContent,
    tweetImages,
    ogImage,
    favicon,
    siteName,
    event,
    readArticle,
    tags,
    createdAt,
  } = params;

  // The user's note goes in `body` (the web app's bookmark "Notes" field);
  // `description` stays the page's own. Embedded content (tweet text,
  // article excerpt) follows the note as a blockquote so the two stay distinct.
  const note = pageNote.trim();
  const body =
    note && embeddedContent
      ? `${note}\n\n${quote(embeddedContent)}`
      : note || embeddedContent;

  // Download + store image via service worker.
  // For tweets: only save actual tweet images, not the generic Twitter og:image.
  // For other sites: save the og:image.
  const pageHost = (() => {
    try {
      return new URL(pageUrl).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  const isTweetPage = pageHost === 'twitter.com' || pageHost === 'x.com';
  // A generic share card (Reddit's share.redd.it, Amazon's share icon) is
  // not the page's image: neither keep a copy nor link it.
  const isUsefulOgImage = !!ogImage && !isPlaceholderImage(ogImage);
  const imageToSave = isTweetPage
    ? tweetImages[0] || ''
    : isUsefulOgImage
      ? ogImage
      : '';
  let filePath: string | undefined;
  let mimeType: string | undefined;

  // The user can turn image copies and article copies off (Settings → Links
  // in the web app), to spend no storage on them.
  let settings: UserSettings = {};
  let settingsRead = false;
  if (imageToSave || readArticle) {
    try {
      settings = await rs.getUserSettings();
      settingsRead = true;
    } catch {
      // Settings unreadable: images keep their default. The article does
      // not: see below.
    }
  }
  const keepImages = settings.keepLinkImages !== false;

  if (imageToSave && keepImages) {
    const guessedExt =
      imageToSave.match(/\.(png|jpg|jpeg|gif|webp|avif)/i)?.[1] || 'jpg';
    const candidatePath = `files/${id}.${guessedExt}`;
    try {
      const result = await browser.runtime.sendMessage({
        type: 'download-and-store-image',
        url: imageToSave,
        filePath: candidatePath,
      });
      if (result?.ok) {
        filePath = candidatePath;
        mimeType =
          result.mimeType ||
          EXT_TO_MIME[guessedExt.toLowerCase()] ||
          'image/jpeg';
      }
    } catch {
      // Image save failed, bookmark will still be saved without local image
    }
  }

  // A text copy of the article, stored as a file of its own before the
  // bookmark that points at it. Like the image, it is a bonus: a page with
  // no article, or a failed upload, still saves the bookmark.
  let article: ArticleCopyFields & Pick<BookmarkItem, 'articleChecked'> = {};
  // On unless turned off, but only once the settings have been read: a
  // failed request must not upload page text for someone who turned it off.
  if (readArticle && settingsRead && settings.saveArticleText !== false) {
    try {
      const extracted = await readArticle();
      article = extracted
        ? await storeArticleCopy(rs, id, extracted, createdAt)
        : // The page was read and is not an article. Said on the bookmark,
          // so the web app does not fetch the page to ask again.
          { articleChecked: createdAt };
    } catch {
      // The bookmark is saved without its article. Nothing is known about
      // the page, so the web app may still fetch it.
    }
  }

  let item: BookmarkItem = {
    id,
    type: 'bookmark',
    title: recognisableTitle(pageUrl, pageTitle),
    url: pageUrl,
    createdAt,
    ...(pageDescription ? { description: pageDescription } : {}),
    ...(body ? { body } : {}),
    ...(filePath ? { filePath, mimeType } : {}),
    // A tweet's photo is not its og:image, so without a stored copy the
    // photo's own URL is what the card shows.
    ...(!keepImages && imageToSave
      ? { ogImage: imageToSave }
      : isUsefulOgImage
        ? { ogImage }
        : {}),
    ...(favicon ? { favicon } : {}),
    ...(siteName ? { siteName } : {}),
    ...article,
    ...(tags?.length ? { tags: [...tags] } : {}),
  };
  // Same as the web app's applyLinkMetadata: the page's event time (and
  // venue, as `location`) schedules the new bookmark.
  const schedule = event && eventSchedule(event);
  if (schedule) item = applySchedule(item, schedule);
  await rs.store(item);
  return item;
}

/** Upload `extracted` as the article copy of bookmark `id`. */
async function storeArticleCopy(
  rs: DirectRS,
  id: string,
  extracted: ExtractedArticle,
  savedAt: string,
): Promise<ArticleCopyFields> {
  const articlePath = articleFilePath(id);
  await rs.storeFile(
    articlePath,
    new TextEncoder().encode(extracted.markdown).buffer as ArrayBuffer,
    ARTICLE_MIME_TYPE,
  );
  return {
    articlePath,
    articleWords: extracted.words,
    articleSavedAt: savedAt,
  };
}

export interface SavePageTextParams {
  rs: DirectRS;
  /** The bookmark as it was saved a moment ago. */
  bookmark: BookmarkItem;
  /** Reads the open page's text, article or not; null when it has none. */
  readText: () => Promise<ExtractedArticle | null>;
  savedAt: string;
}

/**
 * Keep the text of a page that was saved without it, because the person
 * asked for it after the page was turned down as an article. Returns how
 * many words the bookmark's copy has, 0 when the page has no text to keep.
 *
 * The bookmark is read before the upload and again after it. Reading the
 * page and storing its text takes long enough for another device to edit
 * or delete the bookmark, and the write must land on that later copy. A
 * bookmark deleted meanwhile must not come back.
 */
export async function savePageText(
  params: SavePageTextParams,
): Promise<number> {
  const { rs, bookmark, readText, savedAt } = params;
  const extracted = await readText();
  if (!extracted) return 0;
  const before = await rs.getObject<BookmarkItem>(`items/${bookmark.id}`);
  if (!sameSavedBookmark(before, bookmark)) {
    throw new Error('This bookmark has changed since it was saved');
  }
  // Another client got there first: its copy stands.
  if (before.articlePath) return before.articleWords ?? extracted.words;
  const copy = await storeArticleCopy(rs, bookmark.id, extracted, savedAt);
  const current = await rs.getObject<BookmarkItem>(`items/${bookmark.id}`);
  if (!sameSavedBookmark(current, bookmark)) {
    await discardUploadedCopy(rs, copy.articlePath);
    throw new Error('This bookmark has changed since it was saved');
  }
  if (current.articlePath) return current.articleWords ?? extracted.words;
  const { articleChecked: _checked, ...rest } = current;
  await rs.store({ ...rest, ...copy });
  return extracted.words;
}

function sameSavedBookmark(
  current: BookmarkItem | undefined,
  bookmark: BookmarkItem,
): current is BookmarkItem {
  return current?.type === 'bookmark' && current.url === bookmark.url;
}

/** The text was stored, then the bookmark was no longer there to point at it. */
async function discardUploadedCopy(
  rs: DirectRS,
  path: string | undefined,
): Promise<void> {
  if (!path) return;
  try {
    await rs.deleteFile(path);
  } catch {
    // A leftover file is invisible. Writing the bookmark back is not.
  }
}

/** Markdown blockquote of `text`, every line prefixed. */
function quote(text: string): string {
  return text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}
