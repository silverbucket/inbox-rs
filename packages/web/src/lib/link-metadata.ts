/**
 * Web-app wrapper around the shared Sockethub metadata client. The web build
 * may override the default relay through Vite; browser plugins use the same
 * shared protocol implementation with the repository default.
 */

import {
  type DownloadedImage,
  downloadLinkImage as downloadSharedLinkImage,
  type FetchedArticle,
  fetchArticle as fetchSharedArticle,
  fetchLinkMetadata as fetchSharedLinkMetadata,
  fetchSockethubInfo as fetchSharedSockethubInfo,
  type LinkMetadata,
  normalizeMetadata,
  DEFAULT_SOCKETHUB_ENDPOINT as SHARED_DEFAULT_SOCKETHUB_ENDPOINT,
  type SockethubInfo,
  supportsArticleFetch,
  supportsImageDownload,
} from '@inbox-rs/rs-module';

export type { DownloadedImage, FetchedArticle, LinkMetadata, SockethubInfo };
export { normalizeMetadata };

export const DEFAULT_SOCKETHUB_ENDPOINT: string =
  import.meta.env?.VITE_SOCKETHUB_URL || SHARED_DEFAULT_SOCKETHUB_ENDPOINT;

export function fetchSockethubInfo(
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<SockethubInfo | null> {
  return fetchSharedSockethubInfo(endpoint);
}

export function fetchLinkMetadata(
  url: string,
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<LinkMetadata | null> {
  return fetchSharedLinkMetadata(url, endpoint);
}

export function downloadLinkImage(
  pageUrl: string,
  imageUrl: string,
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<DownloadedImage> {
  return downloadSharedLinkImage(pageUrl, imageUrl, endpoint);
}

export function fetchArticle(
  url: string,
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<FetchedArticle> {
  return fetchSharedArticle(url, endpoint);
}

/** How long a server's answer about what it offers is trusted. */
const SERVER_INFO_MAX_AGE_MS = 60 * 60 * 1000;

const serverInfo = new Map<
  string,
  { asked: number; info: Promise<SockethubInfo | null> }
>();

/**
 * What this Sockethub server reports about itself, asked once per endpoint
 * and again after an hour: the app can stay open for days, and a server
 * gains platforms when it is upgraded. A server that is unreachable or
 * gives no usable answer is asked again next time, since that says nothing
 * about what it offers.
 */
function sockethubInfo(endpoint: string): Promise<SockethubInfo | null> {
  const known = serverInfo.get(endpoint);
  if (known && Date.now() - known.asked < SERVER_INFO_MAX_AGE_MS) {
    return known.info;
  }
  const forget = () => {
    if (serverInfo.get(endpoint)?.info === info) serverInfo.delete(endpoint);
  };
  const info: Promise<SockethubInfo | null> = fetchSockethubInfo(endpoint).then(
    (answer) => {
      // No usable answer (an error status, not a Sockethub reply) is not a
      // "no": only what the server actually reports is remembered.
      if (!answer) forget();
      return answer;
    },
  );
  serverInfo.set(endpoint, { asked: Date.now(), info });
  info.catch(forget);
  return info;
}

/** Whether this Sockethub server offers image downloads (its `media` platform). */
export function canDownloadImages(
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<boolean> {
  return sockethubInfo(endpoint)
    .then(supportsImageDownload)
    .catch(() => false);
}

/** Whether this Sockethub server can extract articles (its `article` platform). */
export function canFetchArticles(
  endpoint: string = DEFAULT_SOCKETHUB_ENDPOINT,
): Promise<boolean> {
  return sockethubInfo(endpoint)
    .then(supportsArticleFetch)
    .catch(() => false);
}
