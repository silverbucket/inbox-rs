<script lang="ts">
  import type { BookmarkItem } from '@inbox-rs/rs-module';
  import { convertBookmarkToImage } from '../../lib/bookmark-image';
  import {
    describeLinkPreviewError,
    imageCopyFailures,
    imageIsGone,
    keepBookmarkImage,
    keepLinkImagesEnabled,
    LINK_PREVIEW_ERROR,
    lacksImageCopy,
    linkPreviewsEnabled,
    needsEnrichment,
    refreshBookmark,
    replaceBookmarkImage,
    resolveSockethubEndpoint,
  } from '../../lib/enrich';
  import { bookmarkImageSrc } from '../../lib/item-utils';
  import { canDownloadImages } from '../../lib/link-metadata';
  import {
    blobLoadFailures,
    blobUrls,
    connected,
    loadArticleText,
    loadFileBlobUrl,
    userSettings,
  } from '../../lib/stores';
  import { liveItemLinks } from '../../lib/item-link-live';
  import { linkPreviews } from '../../lib/link-preview';
  import { renderMarkdown } from '../../lib/markdown';
  import Lightbox from '../Lightbox.svelte';

  let {
    item,
    titleId,
    showTitle = true,
    beforeAction = async () => {},
    onread,
  }: {
    item: BookmarkItem;
    titleId: string;
    showTitle?: boolean;
    beforeAction?: () => Promise<void>;
    /** Opens the saved article in the reading view. */
    onread?: (text: { title: string; body: string }) => void;
  } = $props();

  let showLightbox = $state(false);
  let fetchingPreview = $state(false);
  let previewStatus = $state<'' | 'none' | 'current' | 'offline' | 'image-kept'>('');
  let previewError = $state('');
  // A different image the page now has. Shown beside the saved one for the
  // user to pick: the saved image may be the only copy of a page that has
  // since changed or died, so a re-fetch never replaces it on its own.
  let imageOffer = $state('');
  let applyingImage = $state(false);
  let renderedBody = $state('');

  $effect(() => {
    const currentItem = item;
    const currentBody = currentItem.body;
    renderedBody = '';
    if (!currentBody) return;
    renderMarkdown(currentBody).then((html) => {
      if (item.id === currentItem.id && item.body === currentBody) {
        renderedBody = html;
      }
    });
  });

  // Fetch the page's metadata on demand: to fill what is missing, or to
  // check a preview that looks complete but is wrong. Mirrors AudioView's
  // transcribe flow — the parent's `{#key item.id}` remount makes state
  // resets and stale-promise guards unnecessary.
  async function handleFetchPreview() {
    try {
      await beforeAction();
    } catch {
      return;
    }
    if (!navigator.onLine) {
      previewStatus = 'offline';
      return;
    }
    const incomplete = needsEnrichment(item);
    fetchingPreview = true;
    previewStatus = '';
    previewError = '';
    imageOffer = '';
    try {
      if (await convertBookmarkToImage(item)) return;
      const result = await refreshBookmark(item);
      imageOffer = result.image ?? '';
      // The enriched fields flow back reactively through the items store;
      // only "nothing new" needs an explicit signal.
      if (result.status === 'skipped') {
        previewStatus = 'none';
      } else if (result.status === 'none' && !imageOffer) {
        previewStatus = incomplete ? 'none' : 'current';
      }
    } catch (e) {
      console.warn('Metadata fetch failed:', e);
      previewError = describeLinkPreviewError(e);
    } finally {
      fetchingPreview = false;
    }
  }

  // An offer belongs to the link it was fetched for: editing the URL in
  // this same card must not let it land on a different page's bookmark.
  // Derived, so that saving other fields of the same link keeps the offer.
  const offerUrl = $derived(item.url);
  $effect(() => {
    void offerUrl;
    imageOffer = '';
  });

  async function useOfferedImage() {
    applyingImage = true;
    try {
      const result = await replaceBookmarkImage(item, imageOffer);
      imageOffer = '';
      if (result === 'kept') previewStatus = 'image-kept';
    } catch (e) {
      console.warn('Replacing the preview image failed:', e);
      previewError = describeLinkPreviewError(e);
    } finally {
      applyingImage = false;
    }
  }

  // A bookmark that still shows its image from the original site loses it
  // when that site goes away. Say so, and offer the copy, but only where a
  // copy is wanted and possible: copies are on and the service can download.
  const wantsCopy = $derived.by(() => {
    void $userSettings;
    return lacksImageCopy(item) && linkPreviewsEnabled() && keepLinkImagesEnabled();
  });
  let canKeep = $state(false);
  $effect(() => {
    void $userSettings.sockethubUrl;
    if (!wantsCopy) return;
    let current = true;
    void canDownloadImages(resolveSockethubEndpoint()).then((can) => {
      if (current) canKeep = can;
    });
    return () => {
      current = false;
    };
  });
  let savingCopy = $state(false);
  const copyFailure = $derived.by(() => {
    const failure = $imageCopyFailures[item.id];
    return failure && failure.image === item.ogImage ? failure.code : null;
  });
  const copyFailureText = $derived(
    copyFailure === 'origin-refused'
      ? 'The image’s site refused the download.'
      : copyFailure === 'too-large'
        ? 'The image is too large to save.'
        : copyFailure === 'timeout'
          ? 'Saving the image timed out.'
          : 'Couldn’t save a copy of the image.',
  );

  async function saveImageCopy() {
    try {
      await beforeAction();
    } catch {
      return;
    }
    savingCopy = true;
    try {
      await keepBookmarkImage(item);
    } catch (e) {
      // The reason reaches the card through imageCopyFailures, or through
      // the bookmark itself when the image is gone.
      console.warn('Saving the preview image failed:', item.url, e);
    } finally {
      savingCopy = false;
    }
  }

  // The saved article copy is a file of its own, read only when asked for.
  let articleState = $state<'' | 'loading' | 'failed'>('');
  const articleSummary = $derived.by(() => {
    const parts = ['Article text saved'];
    if (item.articleWords) {
      parts.push(`${item.articleWords.toLocaleString()} words`);
    }
    const saved = item.articleSavedAt ? new Date(item.articleSavedAt) : null;
    if (saved && !Number.isNaN(saved.getTime())) {
      parts.push(
        saved.toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }),
      );
    }
    return parts.join(' · ');
  });

  async function readArticle() {
    if (!item.articlePath || !onread || articleState === 'loading') return;
    articleState = 'loading';
    const text = await loadArticleText(item.articlePath);
    if (text === null) {
      articleState = 'failed';
      return;
    }
    articleState = '';
    onread({ title: item.title, body: text });
  }

  function getDomain(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  }

  // The locally-stored copy of the OG image when the bookmark has one
  // (fetched via Authorization header so it works on all RS servers);
  // otherwise the live ogImage URL it was originally tagged with.
  const savedSrc = $derived(
    bookmarkImageSrc(item, $blobUrls, $blobLoadFailures),
  );
  // The image that failed to load, if any. Remembered by source rather than
  // by hiding the element, which would keep a replacement hidden too.
  let failedSrc = $state('');
  const imageSrc = $derived(savedSrc === failedSrc ? null : savedSrc);

  // Pass mimeType so the blob is tagged with the clean type from item
  // metadata rather than the server's Content-Type. Older uploads may still
  // carry a `; charset=binary` suffix that the server echoes back, and Chrome
  // won't render an <img> whose Blob type carries that suffix.
  $effect(() => {
    // Load from the remote when connected, otherwise the local cache, so
    // offline-captured files still render; retries on reconnect.
    void $connected;
    // Read this path's URL so the effect also reruns when the blob cache
    // evicts it: a stored copy has no remote fallback to show meanwhile.
    void (item.filePath && $blobUrls[item.filePath]);
    if (item.filePath) loadFileBlobUrl(item.filePath, item.mimeType);
  });
</script>

<section class="bookmark-preview" aria-label="Link preview">
{#if showTitle}
  <h2 class="title" id={titleId}>
    <a href={item.url} target="_blank" rel="noopener noreferrer"
      >{item.title}<svg
      aria-hidden="true"
      class="link-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      ><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"
      ></path><polyline points="15 3 21 3 21 9"></polyline><line
        x1="10"
        y1="14"
        x2="21"
        y2="3"
      ></line></svg
      ></a
    >
  </h2>
{/if}

<div class="meta-row">
  {#if item.favicon}
    <img
      class="favicon"
      src={item.favicon}
      alt=""
      width="16"
      height="16"
      onerror={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')}
    />
  {/if}
  <span class="domain">{item.siteName || getDomain(item.url)}</span>
  {#if fetchingPreview}
    <span class="status-text">Fetching preview…</span>
  {:else if previewError}
    <span class="status-text error-text">{LINK_PREVIEW_ERROR}</span>
    <button type="button" class="btn-action" onclick={handleFetchPreview}
      >Retry</button
    >
    <details class="error-details">
      <summary>More details</summary>
      <p>{previewError}</p>
    </details>
  {:else}
    {#if previewStatus === 'none'}
      <span class="status-text">No preview available</span>
    {:else if previewStatus === 'current'}
      <span class="status-text">Preview is up to date</span>
    {:else if previewStatus === 'image-kept'}
      <span class="status-text">Couldn’t save the new image — kept the saved one</span>
    {:else if previewStatus === 'offline'}
      <span class="status-text">You’re offline — try again when connected</span>
    {/if}
    <!-- While the image choice below is open, it is the only control. The
         outcome of a fetch never takes the button away: the page may have
         changed again, or the connection come back. -->
    {#if imageOffer || $userSettings.linkPreviews === false}
      <!-- nothing to offer -->
    {:else if needsEnrichment(item) && !previewStatus}
      <button type="button" class="btn-action" onclick={handleFetchPreview}
        >Fetch preview</button
      >
    {:else}
      <button type="button" class="btn-link refresh-preview" onclick={handleFetchPreview}
        >Refresh preview</button
      >
    {/if}
  {/if}
</div>

{#if imageOffer}
  <div class="image-offer" role="group" aria-label="Choose the preview image">
    <p class="offer-text">
      The page has a different image. Yours stays unless you switch.
    </p>
    <div class="offer-choices">
      <figure>
        {#if imageSrc}
          <img src={imageSrc} alt="Saved preview" />
        {/if}
        <figcaption>Saved</figcaption>
      </figure>
      <figure>
        <!-- An image that will not load is not worth offering. -->
        <img
          src={imageOffer}
          alt="Preview from the page"
          onerror={() => {
            imageOffer = '';
            previewStatus = 'current';
          }}
        />
        <figcaption>From the page</figcaption>
      </figure>
    </div>
    <div class="offer-actions">
      <button
        type="button"
        class="btn-action"
        disabled={applyingImage}
        onclick={() => (imageOffer = '')}>Keep saved image</button
      >
      <button
        type="button"
        class="btn-action"
        disabled={applyingImage}
        onclick={useOfferedImage}>Use new image</button
      >
    </div>
  </div>
{:else if imageSrc}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="view-image-link" onclick={() => (showLightbox = true)}>
    <img
      class="view-image"
      src={imageSrc}
      alt=""
      onerror={() => (failedSrc = imageSrc ?? '')}
    />
  </div>
{/if}
{#if wantsCopy && canKeep && !imageOffer}
  <div class="image-copy" role="status">
    {#if savingCopy}
      <span class="status-text">Saving a copy of the image…</span>
    {:else if imageIsGone(item)}
      <span class="status-text"
        >Image not saved locally: it is gone from its site.</span
      >
    {:else if copyFailure}
      <span class="status-text">Image not saved locally. {copyFailureText}</span>
      <button type="button" class="btn-link" onclick={saveImageCopy}
        >Try again</button
      >
    {:else}
      <span class="status-text">Image not saved locally</span>
      <button type="button" class="btn-link" onclick={saveImageCopy}
        >Save a copy</button
      >
    {/if}
  </div>
{/if}
{#if showLightbox && imageSrc}
  <Lightbox
    src={imageSrc}
    alt={item.title}
    onclose={() => (showLightbox = false)}
    filePath={item.filePath}
    mimeType={item.mimeType}
    filename={item.title || undefined}
  />
{/if}

{#if item.articlePath && onread}
  <div class="article-copy" role="group" aria-label="Saved article">
    <span class="status-text">{articleSummary}</span>
    <!-- Never disabled: a disabled button drops focus, and the reading view
         hands focus back to this button when it closes. -->
    <button
      type="button"
      class="btn-action"
      aria-busy={articleState === 'loading'}
      onclick={readArticle}
      >{articleState === 'loading' ? 'Opening…' : 'Read article'}</button
    >
    {#if articleState === 'failed'}
      <span class="status-text error-text" role="alert"
        >{$connected
          ? 'Couldn’t open the saved article.'
          : 'You’re offline, and this article isn’t on this device yet.'}</span
      >
    {/if}
  </div>
{/if}

{#if item.body}
  <div class="content-block">
    <span class="content-label">Notes</span>
    {#if renderedBody}
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      <div class="markdown-body" use:liveItemLinks use:linkPreviews>{@html renderedBody}</div>
    {:else}
      <p class="content-text">{item.body}</p>
    {/if}
  </div>
{/if}
</section>

<style>
  .bookmark-preview {
    display: flex;
    min-width: 0;
    flex-direction: column;
  }

  .error-text {
    color: var(--danger-text);
  }

  /* Sits at the end of the row: there when wanted, out of the way otherwise. */
  .meta-row .refresh-preview {
    margin: 0 0 0 auto;
  }

  .image-copy,
  .article-copy {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.6rem;
    margin-bottom: 0.75rem;
  }

  .image-copy .btn-link {
    margin: 0;
  }

  .image-offer {
    margin-bottom: 0.75rem;
    padding: 0.75rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  .offer-text {
    margin: 0 0 0.6rem;
    font-size: 0.85rem;
  }

  .offer-choices {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.75rem;
  }

  .offer-choices figure {
    display: flex;
    min-width: 0;
    margin: 0;
    flex-direction: column;
    gap: 0.3rem;
  }

  .offer-choices img {
    width: 100%;
    height: 9rem;
    object-fit: contain;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  .offer-choices figcaption {
    font-size: 0.75rem;
    color: var(--text-muted);
  }

  .offer-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.6rem;
  }

  .image-offer .offer-actions .btn-action {
    margin-bottom: 0;
  }

  /* The details wrap onto their own line under the message. */
  .meta-row:has(.error-details) {
    flex-wrap: wrap;
  }

  .error-details {
    flex-basis: 100%;
    font-size: 0.75rem;
    color: var(--text-muted);
  }

  .error-details summary {
    cursor: pointer;
  }

  .error-details p {
    margin: 0.25rem 0 0;
  }
</style>
