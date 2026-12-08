/**
 * Link metadata fetching through Sockethub's stateless `metadata` platform.
 * Shared so the web app and browser extension normalize responses identically.
 */

export const DEFAULT_SOCKETHUB_ENDPOINT =
  'https://sockethub.silverbucket.net/sockethub-http';

const METADATA_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  'https://sockethub.org/ns/context/v1.jsonld',
  'https://sockethub.org/ns/context/platform/metadata/v1.jsonld',
];

const FETCH_TIMEOUT_MS = 30_000;

/** A schema.org Event the page declares (Luma, Meetup, Eventbrite, …). */
export interface LinkEvent {
  name: string;
  /** ISO 8601 as published; a date-only value means all-day. */
  startDate: string;
  endDate?: string;
  location?: string;
}

export interface LinkMetadata {
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
  favicon?: string;
  event?: LinkEvent;
}

/**
 * True for preview images that stand in for a page rather than show it: a
 * generic fallback (`/default/`, `placeholder`), Reddit's generated share
 * card, or Amazon's generic share icon. Such an image is treated as missing,
 * so the post's real image can replace it.
 */
export function isPlaceholderImage(url: string | undefined): boolean {
  if (!url) return false;
  if (url.includes('/default/') || url.includes('placeholder')) return true;
  try {
    const { hostname, pathname } = new URL(url);
    return (
      hostname === 'share.redd.it' ||
      (hostname === 'm.media-amazon.com' &&
        pathname.startsWith('/images/G/01/share-icons/'))
    );
  } catch {
    return false;
  }
}

export interface SockethubInfo {
  name: 'sockethub';
  apiVersion: number;
  platforms: Array<{ id: string; apiVersion: number }>;
}

export async function fetchSockethubInfo(
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<SockethubInfo | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) return null;

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object') return null;
  const info = payload as Record<string, unknown>;
  if (
    info.name !== 'sockethub' ||
    !Number.isInteger(info.apiVersion) ||
    (info.apiVersion as number) < 0 ||
    !Array.isArray(info.platforms)
  ) {
    return null;
  }
  const platforms = info.platforms.flatMap((platform) => {
    if (!platform || typeof platform !== 'object') return [];
    const entry = platform as Record<string, unknown>;
    return typeof entry.id === 'string' &&
      entry.id.trim() &&
      Number.isInteger(entry.apiVersion) &&
      (entry.apiVersion as number) >= 0
      ? [{ id: entry.id.trim(), apiVersion: entry.apiVersion as number }]
      : [];
  });
  return {
    name: 'sockethub',
    apiVersion: info.apiVersion as number,
    platforms,
  };
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return undefined;
}

function asHttpUrl(
  value: string | undefined,
  baseUrl?: string,
): string | undefined {
  if (!value) return undefined;
  try {
    const resolved = new URL(value, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.href;
    }
  } catch {
    // Unparseable even against the base — drop it.
  }
  return undefined;
}

function asIsoDate(value: unknown): string | undefined {
  const text = asNonEmptyString(value);
  if (!text || Number.isNaN(Date.parse(text))) return undefined;
  // Date.parse rolls 2026-02-30 over to March 2; a calendar date that does
  // not round-trip is bad data, not a schedule.
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (
    ymd &&
    new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])))
      .toISOString()
      .slice(0, 10) !== ymd[0]
  ) {
    return undefined;
  }
  return text;
}

function asEvent(value: unknown): LinkEvent | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const event = value as Record<string, unknown>;
  const name = asNonEmptyString(event.name);
  const startDate = asIsoDate(event.startDate);
  if (!name || !startDate) return undefined;
  return {
    name,
    startDate,
    endDate: asIsoDate(event.endDate),
    location: asNonEmptyString(event.location),
  };
}

export function normalizeMetadata(
  object: unknown,
  baseUrl?: string,
): LinkMetadata | null {
  if (!object || typeof object !== 'object') return null;
  const metadata = object as Record<string, unknown>;
  const rawImage = Array.isArray(metadata.image)
    ? metadata.image[0]
    : metadata.image;
  const image =
    asNonEmptyString(rawImage) ??
    asNonEmptyString((rawImage as Record<string, unknown> | undefined)?.url);
  const normalized: LinkMetadata = {
    title: asNonEmptyString(metadata.title),
    description:
      asNonEmptyString(metadata.description) ??
      asNonEmptyString(metadata.summary),
    image: asHttpUrl(image, baseUrl),
    siteName:
      asNonEmptyString(metadata.siteName) ??
      asNonEmptyString(metadata.site_name) ??
      asNonEmptyString(metadata.name),
    favicon: asHttpUrl(
      asNonEmptyString(metadata.favicon) ?? asNonEmptyString(metadata.icon),
      baseUrl,
    ),
    event: asEvent(metadata.event),
  };
  return normalized.title ||
    normalized.description ||
    normalized.image ||
    normalized.siteName ||
    normalized.favicon ||
    normalized.event
    ? normalized
    : null;
}

export async function fetchLinkMetadata(
  url: string,
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
  signal: AbortSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS),
): Promise<LinkMetadata | null> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': crypto.randomUUID(),
    },
    body: JSON.stringify({
      '@context': METADATA_CONTEXT,
      type: 'fetch',
      actor: { id: url, type: 'website' },
    }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`Metadata server responded with ${response.status}`);
  }

  const text = await response.text();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      continue;
    }
    const result = payload as Record<string, unknown>;
    if (typeof result.error === 'string' && result.error) {
      throw new Error(result.error);
    }
    return normalizeMetadata(result.object, url);
  }
  return null;
}

const MEDIA_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  'https://sockethub.org/ns/context/v1.jsonld',
  'https://sockethub.org/ns/context/platform/media/v1.jsonld',
];

/** Sockethub's fixed failure codes for an image download. */
const IMAGE_DOWNLOAD_CODES = [
  'invalid-url',
  'not-found',
  'origin-refused',
  'origin-error',
  'timeout',
  'too-large',
  'not-image',
  'fetch-failed',
] as const;

/** Why an image could not be downloaded; `unknown` is any other failure. */
export type ImageDownloadCode =
  | (typeof IMAGE_DOWNLOAD_CODES)[number]
  | 'unknown';

export class ImageDownloadError extends Error {
  readonly code: ImageDownloadCode;
  constructor(code: ImageDownloadCode, message: string) {
    super(message);
    this.name = 'ImageDownloadError';
    this.code = code;
  }
}

export interface DownloadedImage {
  /** The image's URL after redirects. */
  url: string;
  /** Read from the bytes by Sockethub, not from the origin's header. */
  mimeType: string;
  data: ArrayBuffer;
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/vnd.microsoft.icon': 'ico',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
};

/** File extension for a downloaded image's type, without the dot. */
export function imageExtension(mimeType: string): string | undefined {
  return IMAGE_EXTENSIONS[mimeType.toLowerCase()];
}

/** True when this Sockethub server can download images for its clients. */
export function supportsImageDownload(info: SockethubInfo | null): boolean {
  return !!info?.platforms.some((platform) => platform.id === 'media');
}

function imageDownloadError(message: string): ImageDownloadError {
  const code = /^(?:Error: )?image download failed \(([a-z-]+)\)/.exec(
    message,
  )?.[1];
  return new ImageDownloadError(
    (IMAGE_DOWNLOAD_CODES as readonly string[]).includes(code ?? '')
      ? (code as ImageDownloadCode)
      : 'unknown',
    message,
  );
}

function decodeBase64(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Download an image's bytes through Sockethub's `media` platform, which a
 * web page cannot do itself when the image host sends no CORS headers.
 * `pageUrl` is the page that references the image; `imageUrl` may be
 * relative to it. Rejects with an {@link ImageDownloadError} when Sockethub
 * reports a failure.
 */
export async function downloadLinkImage(
  pageUrl: string,
  imageUrl: string,
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
  signal: AbortSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS),
): Promise<DownloadedImage> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // Always fresh: Sockethub does not replay a large response, so a
      // reused id would answer 410 instead of downloading again.
      'X-Request-Id': crypto.randomUUID(),
    },
    body: JSON.stringify({
      '@context': MEDIA_CONTEXT,
      type: 'download',
      actor: { id: pageUrl, type: 'website' },
      object: { type: 'image', url: imageUrl },
    }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`Media server responded with ${response.status}`);
  }

  const text = await response.text();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      continue;
    }
    const result = payload as Record<string, unknown>;
    if (typeof result.error === 'string' && result.error) {
      throw imageDownloadError(result.error);
    }
    const object = (result.object ?? {}) as Record<string, unknown>;
    const mimeType = asNonEmptyString(object.mediaType)?.toLowerCase();
    const data = asNonEmptyString(object.data);
    if (!mimeType?.startsWith('image/') || !data) break;
    let bytes: ArrayBuffer;
    try {
      bytes = decodeBase64(data);
    } catch {
      break;
    }
    return {
      url: asNonEmptyString(object.url) ?? imageUrl,
      mimeType,
      data: bytes,
    };
  }
  throw new ImageDownloadError('unknown', 'Media server sent no image');
}

const ARTICLE_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  'https://sockethub.org/ns/context/v1.jsonld',
  'https://sockethub.org/ns/context/platform/article/v1.jsonld',
];

/** Sockethub's fixed failure codes for an article fetch. */
const ARTICLE_FETCH_CODES = [
  'invalid-url',
  'not-found',
  'origin-refused',
  'origin-error',
  'timeout',
  'too-large',
  'not-html',
  'no-article',
  'fetch-failed',
] as const;

/** Why an article could not be fetched; `unknown` is any other failure. */
export type ArticleFetchCode = (typeof ARTICLE_FETCH_CODES)[number] | 'unknown';

export class ArticleFetchError extends Error {
  readonly code: ArticleFetchCode;
  constructor(code: ArticleFetchCode, message: string) {
    super(message);
    this.name = 'ArticleFetchError';
    this.code = code;
  }
}

/** A page's article, as Sockethub's `article` platform extracted it. */
export interface FetchedArticle {
  /** The page's URL after redirects. */
  url: string;
  title: string;
  /** The article as markdown, starting with its title as a `#` heading. */
  markdown: string;
  words: number;
  /**
   * `high` when the page reads as one article. `low` is any other page
   * with text (a listing, a stub): worth keeping only when asked for.
   */
  confidence: 'high' | 'low';
  /** Set when the text is a Wayback Machine snapshot, not the live page. */
  archived?: { url: string; time: string };
  /** The page says it is paywalled, so the text may be only its preview. */
  partial: boolean;
}

/** True when this Sockethub server can extract articles for its clients. */
export function supportsArticleFetch(info: SockethubInfo | null): boolean {
  return !!info?.platforms.some((platform) => platform.id === 'article');
}

/**
 * Control characters have no place in text, and one of them makes
 * remoteStorage clients treat the stored file as binary.
 */
const CONTROL_CHARACTERS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function articleFetchError(message: string): ArticleFetchError {
  const code = /^(?:Error: )?article fetch failed \(([a-z-]+)\)/.exec(
    message,
  )?.[1];
  return new ArticleFetchError(
    (ARTICLE_FETCH_CODES as readonly string[]).includes(code ?? '')
      ? (code as ArticleFetchCode)
      : 'unknown',
    message,
  );
}

function asArchived(value: unknown): FetchedArticle['archived'] {
  if (!value || typeof value !== 'object') return undefined;
  const archived = value as Record<string, unknown>;
  const url = asHttpUrl(asNonEmptyString(archived.url));
  const time = asIsoDate(archived.time);
  return url && time ? { url, time } : undefined;
}

/**
 * Fetch a page's article through Sockethub's `article` platform, which a
 * web page cannot do itself: it cannot read another site's page. With
 * `archive` (the default) a page that cannot be read is looked up in the
 * Wayback Machine instead. Rejects with an {@link ArticleFetchError} when
 * Sockethub reports a failure.
 */
export async function fetchArticle(
  url: string,
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
  signal: AbortSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS),
  archive = true,
): Promise<FetchedArticle> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': crypto.randomUUID(),
    },
    body: JSON.stringify({
      '@context': ARTICLE_CONTEXT,
      type: 'fetch',
      actor: { id: url, type: 'website' },
      object: { type: 'article', archive },
    }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`Article server responded with ${response.status}`);
  }

  const text = await response.text();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      continue;
    }
    const result = payload as Record<string, unknown>;
    if (typeof result.error === 'string' && result.error) {
      throw articleFetchError(result.error);
    }
    const object = (result.object ?? {}) as Record<string, unknown>;
    const markdown =
      typeof object.content === 'string'
        ? object.content.replace(CONTROL_CHARACTERS, '').trim()
        : '';
    // An archived copy without its snapshot is not one: where the text
    // came from is part of what the person is told.
    const archived = asArchived(object.archived);
    if (
      object.type !== 'article' ||
      !markdown ||
      (object.source === 'archive' && !archived)
    ) {
      break;
    }
    return {
      url: asHttpUrl(asNonEmptyString(object.url)) ?? url,
      title: asNonEmptyString(object.title) ?? '',
      markdown,
      words:
        typeof object.wordCount === 'number' && object.wordCount >= 0
          ? Math.round(object.wordCount)
          : 0,
      // Anything but an explicit `high` is treated as not vouched for.
      confidence: object.confidence === 'high' ? 'high' : 'low',
      ...(object.source === 'archive' && archived ? { archived } : {}),
      partial: object.partial === true,
    };
  }
  throw new ArticleFetchError('unknown', 'Article server sent no article');
}
