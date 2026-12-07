import {
  applySchedule,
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
  let article: Pick<
    BookmarkItem,
    'articlePath' | 'articleWords' | 'articleSavedAt'
  > = {};
  // On unless turned off, but only once the settings have been read: a
  // failed request must not upload page text for someone who turned it off.
  if (readArticle && settingsRead && settings.saveArticleText !== false) {
    try {
      const extracted = await readArticle();
      if (extracted) {
        const articlePath = `files/${id}.article.md`;
        await rs.storeFile(
          articlePath,
          new TextEncoder().encode(extracted.markdown).buffer as ArrayBuffer,
          'text/markdown; charset=utf-8',
        );
        article = {
          articlePath,
          articleWords: extracted.words,
          articleSavedAt: createdAt,
        };
      }
    } catch {
      // The bookmark is saved without its article.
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

/** Markdown blockquote of `text`, every line prefixed. */
function quote(text: string): string {
  return text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}
