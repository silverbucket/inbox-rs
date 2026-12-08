<script lang="ts">
  import {
    type BookmarkItem,
    isPlaceholderImage,
    type LinkEvent,
    type LinkMetadata,
  } from '@inbox-rs/rs-module';
  import {
    browserTagNameStorage,
    loadTagNames,
    type TagCount,
  } from '@inbox-rs/rs-module/runtime';
  import browser from 'webextension-polyfill';
  import { DirectRS } from '../lib/rs';
  import { getConfig } from '../lib/storage';
  import { fetchPageMetadataForSave, pickPreviewImage } from './page-metadata';
  import { isImageUrl } from './save-logic';
  import { runSavePage, runSaveNote, runSavePageText } from './save-orchestrator';
  import TagOffers from './TagOffers.svelte';

  type Mode = 'page' | 'note';

  let connected = $state(false);
  let saving = $state(false);
  let saved = $state(false);
  let savedArticleWords = $state(0);
  // The bookmark just saved without text because its page does not read as
  // an article; the saved screen offers to keep that page's text anyway.
  let textDeclined = $state<BookmarkItem | null>(null);
  let savingText = $state(false);
  let textAsked = $state(false);
  let textError = $state('');
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let saveError = $state('');
  let rs: DirectRS | null = null;
  let tabId: number | null = null;
  let mode = $state<Mode>('page');

  // Page mode fields
  let pageTitle = $state('');
  let tabTitle = '';
  let tabUrl = '';
  let pageUrl = $state('');
  let ogImage = $state('');
  let favicon = $state('');
  let siteName = $state('');
  let pageDescription = $state('');
  let embeddedContent = $state('');
  let tweetImages = $state<string[]>([]);
  let isDirectImage = $state(false);
  let pageNote = $state('');
  let pageEvent: LinkEvent | undefined;

  // Note mode fields
  let noteTitle = $state('');
  let noteBody = $state('');

  // One Tags field for both modes: names separated by spaces or commas.
  let tags = $state('');
  let tagsField = $state<HTMLInputElement>();
  // The tags already in use, read from storage in the background.
  let knownTags = $state<TagCount[]>([]);

  $effect(() => {
    init();
  });

  async function init() {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]) {
      pageUrl = tabUrl = tabs[0].url || '';
      pageTitle = tabTitle = tabs[0].title || '';
      tabId = tabs[0].id ?? null;
    }

    const config = await getConfig();
    if (config?.token && config?.href) {
      rs = new DirectRS(config);
      connected = true;
      void loadTagNames(
        rs,
        config.href,
        browserTagNameStorage(browser.storage.local),
        (found) => (knownTags = found),
      );

      if (tabId) {
        try {
          const meta = await browser.tabs.sendMessage(tabId, { type: 'get-metadata' });
          if (meta) {
            if (meta.title) pageTitle = meta.title;
            if (meta.description) pageDescription = meta.description;
            if (meta.ogImage) ogImage = meta.ogImage;
            if (meta.favicon) favicon = meta.favicon;
            if (meta.siteName) siteName = meta.siteName;
            if (meta.embeddedContent) embeddedContent = meta.embeddedContent;
            if (meta.tweetImages?.length) tweetImages = meta.tweetImages;
            if (meta.contentType?.startsWith('image/')) isDirectImage = true;
          }
        } catch {
          // Content script not available on this page
        }
      }

      // Fallback: detect image pages by URL extension (content script may not inject on raw image pages)
      if (!isDirectImage && isImageUrl(pageUrl)) {
        isDirectImage = true;
      }
    }
  }

  function applyFetchedMetadata(meta: LinkMetadata | null) {
    if (!meta) return;
    // An event-only page still names its event, as in the web app.
    const title = meta.title || meta.event?.name;
    if (title && (!pageTitle || pageTitle === pageUrl)) pageTitle = title;
    if (meta.description && !pageDescription) pageDescription = meta.description;
    ogImage = pickPreviewImage(ogImage, meta.image);
    if (meta.favicon && !favicon) favicon = meta.favicon;
    if (meta.siteName && !siteName) siteName = meta.siteName;
    pageEvent = meta.event;
  }

  /**
   * The article on the open page, read when the page is saved. The page's
   * HTML goes from the tab to this popup and no further; only the text
   * found in it is stored, in the user's own storage. With `anyText` the
   * page does not have to read as an article.
   */
  async function readArticle(anyText = false) {
    if (!tabId) return null;
    const page = await browser.tabs.sendMessage(tabId, { type: 'get-page-html' });
    // No page to read (not a web page, or too large to hand over) is not
    // "a page with no article": nothing was learned about it.
    if (!page?.html) throw new Error('This page could not be read');
    // The tab can move on while the popup is open (a redirect, a
    // single-page app changing route). Text is kept only from the page the
    // popup opened on: that is the page whose address is being saved. This
    // is a failed read, not a page with no article: nothing was learned
    // about the saved address.
    if (page.url !== tabUrl) throw new Error('The tab has moved to another page');
    const { extractArticle } = await import('./article');
    return extractArticle(page.html, page.baseUrl || tabUrl, anyText);
  }

  /** Close the popup after `ms`, replacing any close already scheduled. */
  function closeAfter(ms: number) {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => window.close(), ms);
  }

  /** While there is a choice on screen, using the popup keeps it open. */
  function stayOpen() {
    if (textDeclined) clearTimeout(closeTimer);
  }

  async function keepPageText() {
    if (!rs || !textDeclined || savingText) return;
    clearTimeout(closeTimer);
    savingText = true;
    textError = '';
    try {
      const result = await runSavePageText({
        rs,
        bookmark: textDeclined,
        readText: () => readArticle(true),
      });
      if (result.ok) {
        savedArticleWords = result.words;
        textAsked = true;
        textDeclined = null;
        closeAfter(2000);
      } else {
        textError = result.error;
      }
    } finally {
      savingText = false;
    }
  }

  function openSetup() {
    browser.runtime.openOptionsPage();
    window.close();
  }

  async function savePage() {
    if (!rs || saving || !pageUrl) return;
    saving = true;
    saveError = '';
    // The URL field stays editable: what is saved is the URL as it was when
    // Save was pressed, and the open page is its article only if that URL
    // is still the tab's.
    const url = pageUrl;
    try {
      applyFetchedMetadata(await fetchPageMetadataForSave(rs, url));
      const result = await runSavePage({
        rs, pageUrl: url, pageTitle: pageTitle.trim() || tabTitle, pageNote, pageDescription,
        embeddedContent, tweetImages, ogImage, favicon, siteName, isDirectImage,
        event: pageEvent,
        tags,
        readArticle: url === tabUrl ? readArticle : undefined,
      });
      if (result.ok) {
        savedArticleWords = result.articleWords ?? 0;
        textDeclined = result.textDeclined ?? null;
        saved = true;
        // Long enough to read the offer and reach for it.
        closeAfter(textDeclined ? 8000 : 2000);
      } else {
        saveError = result.error;
      }
    } finally {
      saving = false;
    }
  }

  async function saveNote() {
    if (!rs || saving || !noteBody.trim()) return;
    saving = true;
    saveError = '';
    try {
      const result = await runSaveNote({ rs, noteTitle, noteBody, tags });
      if (result.ok) {
        saved = true;
        closeAfter(2000);
      } else {
        saveError = result.error;
      }
    } finally {
      saving = false;
    }
  }
</script>

<div class="popup">
  <header>
    <h1>Inbox <span class="accent">RS</span></h1>
    {#if connected}
      <button type="button" class="btn-text" onclick={openSetup} title="Settings" aria-label="Settings">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </button>
    {/if}
  </header>

  {#if !connected}
    <div class="not-connected">
      <p>Connect your remoteStorage to get started.</p>
      <button type="button" class="btn-primary" onclick={openSetup}>Connect storage</button>
    </div>
  {:else if saved}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="saved" onpointermove={stayOpen} onfocusin={stayOpen}>
      <span class="check">&#10003;</span> Saved to inbox
      {#if savedArticleWords}
        <span class="saved-detail">{textAsked ? 'Page' : 'Article'} text saved ({savedArticleWords.toLocaleString()} words)</span>
      {:else if textDeclined}
        <span class="saved-detail">This page doesn’t read as an article, so its text was not kept.</span>
        <button type="button" class="btn-secondary" disabled={savingText} onclick={keepPageText}>
          {savingText ? 'Saving…' : 'Keep its text anyway'}
        </button>
        {#if textError}
          <p class="error" role="alert">{textError}</p>
        {/if}
      {/if}
      <a class="open-inbox" href="https://inbox.5apps.com" target="_blank" rel="noopener">Open inbox</a>
    </div>
  {:else}
    <div class="tabs">
      <button type="button" class="tab" class:active={mode === 'page'} onclick={() => mode = 'page'}>
        Save Page
      </button>
      <button type="button" class="tab" class:active={mode === 'note'} onclick={() => mode = 'note'}>
        Quick Note
      </button>
    </div>

    {#if mode === 'page'}
      <form class="save-form" onsubmit={(e) => { e.preventDefault(); savePage(); }}>
        {#if isDirectImage}
          <img class="preview-image" src={pageUrl} alt="" />
        {:else if tweetImages[0]}
          <img class="preview-image" src={tweetImages[0]} alt="" />
        {:else if ogImage && !isPlaceholderImage(ogImage)}
          <img class="preview-image" src={ogImage} alt="" />
        {/if}
        <input type="text" bind:value={pageTitle} placeholder="Title" />
        <input type="url" bind:value={pageUrl} placeholder="URL" />
        {#if embeddedContent}
          <div class="embedded-preview">{embeddedContent.length > 200 ? `${embeddedContent.slice(0, 200)}...` : embeddedContent}</div>
        {/if}
        {#if tweetImages.length > 0}
          <div class="tweet-images-note">{tweetImages.length} image{tweetImages.length > 1 ? 's' : ''} will be saved</div>
        {/if}
        <textarea bind:value={pageNote} placeholder="Add a note (optional)" rows="2"></textarea>
        <input type="text" bind:this={tagsField} bind:value={tags} placeholder="Tags (optional), e.g. garden buy" aria-label="Tags" autocapitalize="none" autocomplete="off" spellcheck="false" />
        <TagOffers bind:value={tags} known={knownTags} field={tagsField} />
        <button type="submit" class="btn-primary" disabled={saving || !pageUrl}>
          {saving ? 'Saving...' : isDirectImage ? 'Save Image' : 'Save Page'}
        </button>
        {#if saveError}
          <p class="error" role="alert">{saveError}</p>
        {/if}
      </form>
    {:else}
      <form class="save-form" onsubmit={(e) => { e.preventDefault(); saveNote(); }}>
        <input type="text" bind:value={noteTitle} placeholder="Title (optional)" />
        <textarea bind:value={noteBody} placeholder="What's on your mind?" rows="5"></textarea>
        <input type="text" bind:this={tagsField} bind:value={tags} placeholder="Tags (optional), e.g. garden buy" aria-label="Tags" autocapitalize="none" autocomplete="off" spellcheck="false" />
        <TagOffers bind:value={tags} known={knownTags} field={tagsField} />
        <button type="submit" class="btn-primary" disabled={saving || !noteBody.trim()}>
          {saving ? 'Saving...' : 'Save Note'}
        </button>
        {#if saveError}
          <p class="error" role="alert">{saveError}</p>
        {/if}
      </form>
    {/if}
  {/if}
</div>

<style>
  .popup {
    padding: 1rem;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 1rem;
  }

  h1 {
    font-size: 1rem;
    font-weight: 700;
  }

  .accent {
    color: var(--accent-text);
  }

  .btn-text {
    background: none;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    padding: 0.25rem;
    display: flex;
  }

  .btn-text:hover {
    color: var(--text);
  }

  .not-connected {
    text-align: center;
    padding: 1rem 0;
  }

  .not-connected p {
    color: var(--text-muted);
    font-size: 0.85rem;
    margin-bottom: 0.75rem;
  }

  .tabs {
    display: flex;
    gap: 0;
    margin-bottom: 0.75rem;
    border-radius: var(--radius);
    overflow: hidden;
    border: 1px solid var(--border);
  }

  .tab {
    flex: 1;
    background: transparent;
    border: none;
    color: var(--text-muted);
    padding: 0.4rem 0.5rem;
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s;
  }

  .tab:first-child {
    border-right: 1px solid var(--border);
  }

  .tab.active {
    background: var(--accent);
    color: white;
  }

  .tab:hover:not(.active) {
    color: var(--text);
    background: var(--surface);
  }

  .save-form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  input, textarea {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.5rem 0.75rem;
    color: var(--text);
    font-family: inherit;
    /* Keep at >=1rem to avoid iOS Safari focus-zoom on touch devices. */
    font-size: 1rem;
    outline: none;
    resize: vertical;
  }

  input:focus, textarea:focus {
    border-color: var(--accent);
  }

  input::placeholder, textarea::placeholder {
    color: var(--text-muted);
  }

  .btn-primary {
    background: var(--accent);
    color: white;
    border: none;
    border-radius: var(--radius);
    padding: 0.5rem 1rem;
    font-size: 0.85rem;
    font-weight: 500;
    cursor: pointer;
  }

  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  .btn-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .embedded-preview {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.5rem 0.75rem;
    font-size: 0.8rem;
    color: var(--text-muted);
    line-height: 1.4;
    white-space: pre-wrap;
    max-height: 80px;
    overflow: hidden;
  }

  .tweet-images-note {
    font-size: 0.75rem;
    color: var(--accent-text);
    font-weight: 500;
  }

  .preview-image {
    width: 100%;
    max-height: 120px;
    object-fit: cover;
    border-radius: var(--radius);
    border: 1px solid var(--border);
  }

  .saved {
    text-align: center;
    padding: 2rem 0;
    color: var(--success);
    font-size: 1.1rem;
    font-weight: 500;
  }

  .saved-detail {
    display: block;
    margin-top: 0.35rem;
    font-size: 0.85rem;
    font-weight: 400;
    color: var(--text-muted);
  }

  .btn-secondary {
    margin-top: 0.6rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 0.4rem 0.9rem;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .btn-secondary:hover:not(:disabled) {
    background: var(--surface);
  }

  .btn-secondary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .open-inbox {
    display: block;
    margin-top: 0.75rem;
    font-size: 0.9rem;
    color: var(--accent-text);
  }

  .error {
    color: var(--danger);
    font-size: 0.8rem;
    margin: 0.25rem 0 0;
  }

  .check {
    font-size: 1.5rem;
  }
</style>
