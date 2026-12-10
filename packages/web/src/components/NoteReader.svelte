<script lang="ts">
  import { onMount } from 'svelte';
  import 'highlight.js/styles/github-dark.min.css';
  import { liveItemLinks } from '../lib/item-link-live';
  import { renderMarkdown } from '../lib/markdown';
  import {
    READER_SCALES,
    readReaderPrefs,
    stepScale,
    writeReaderPrefs,
  } from '../lib/reader-prefs';
  import { createScreenWakeLock, wakeLockSupported } from '../lib/wake-lock';

  /**
   * A card's text and nothing else, filling the screen: lyrics on a music
   * stand, a recipe on the counter. Read-only — the card underneath stays
   * the place to edit.
   */
  let {
    title,
    body,
    onclose,
  }: {
    title: string;
    body: string;
    onclose: () => void;
  } = $props();

  const prefs = readReaderPrefs(localStorage);
  let scale = $state(prefs.scale);
  // The hint shows until the controls have been hidden once, and only for a
  // few seconds each time: nobody is there to dismiss it mid-song.
  let hintSeen = $state(prefs.hintSeen);
  let hintUp = $state(!prefs.hintSeen);
  let controlsHidden = $state(false);

  let root = $state<HTMLDivElement>();
  let scroller = $state<HTMLDivElement>();
  let html = $state('');

  $effect(() => {
    const source = body;
    let stale = false;
    renderMarkdown(source)
      .then((rendered) => {
        if (!stale) html = rendered;
      })
      .catch(() => {
        // Fall back to the plain text rather than leave an older render up.
        if (!stale) html = '';
      });
    return () => {
      stale = true;
    };
  });

  // ── Text size ───────────────────────────────────────────────────────────

  const canShrink = $derived(scale > READER_SCALES[0]);
  const canGrow = $derived(scale < READER_SCALES[READER_SCALES.length - 1]);

  function resize(direction: 1 | -1) {
    scale = stepScale(scale, direction);
    writeReaderPrefs({ scale }, localStorage);
  }

  // ── Keep the screen on ──────────────────────────────────────────────────
  // Opt-in every time, never remembered: a screen that stays on is a phone
  // that doesn't lock. It starts off, and closing this view — or anything
  // else that takes the page away — hands the lock screen back.

  const canKeepAwake = wakeLockSupported();
  let awake = $state(false);
  let notice = $state('');
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  // Toasts sit outside this view (and outside the browser's full screen), so
  // the one thing worth saying is said in here.
  function reportAsleep() {
    awake = false;
    notice = 'This device won’t keep the screen on right now';
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = ''), 5000);
  }

  const wakeLock = createScreenWakeLock(reportAsleep);

  async function keepAwake(on: boolean) {
    if (!on) {
      awake = false;
      await wakeLock.set(false);
      return;
    }
    if (await wakeLock.set(true)) awake = true;
    else reportAsleep();
  }

  function toggleAwake() {
    void keepAwake(!awake);
  }

  // ── Open and close ──────────────────────────────────────────────────────

  // Marks this view's own history entry (see onMount).
  const historyMark = `reader-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ownsHistoryEntry = () => window.history.state?.reader === historyMark;

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    onclose();
  }

  onMount(() => {
    const el = root;
    // Focus lands on the text so Space, the arrows and Page Up/Down — which
    // is what a page-turner pedal sends — scroll it straight away.
    scroller?.focus({ preventScroll: true });

    const hintTimer = setTimeout(() => (hintUp = false), 4000);

    // A history entry of its own, so the phone's Back — button, gesture, edge
    // swipe — returns to the card like the Back button here does, instead of
    // leaving the page with the card and all. Same URL, so routing never
    // sees it; the existing state rides along for the card's own bookkeeping.
    window.history.pushState(
      { ...window.history.state, reader: historyMark },
      '',
    );
    const handlePopState = () => {
      if (!ownsHistoryEntry()) close();
    };
    window.addEventListener('popstate', handlePopState);

    // Take the browser's own full screen where there is one: it drops the
    // address bar and system bars. iPhones have none; there the view simply
    // covers the page.
    let fullscreen = false;
    if (el?.requestFullscreen && document.fullscreenEnabled) {
      el.requestFullscreen({ navigationUI: 'hide' })
        .then(() => (fullscreen = true))
        .catch(() => {});
    }
    // Leaving full screen by the browser's own means (Esc, the Android back
    // gesture) leaves the reading view with it.
    const handleFullscreenChange = () => {
      if (fullscreen && document.fullscreenElement !== el) close();
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      // Closing in place consumes the reader's Back step. A followed link
      // can already have moved history past it or replaced it.
      if (ownsHistoryEntry()) window.history.back();
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      clearTimeout(noticeTimer);
      clearTimeout(hintTimer);
      wakeLock.destroy();
      if (el && document.fullscreenElement === el) {
        void document.exitFullscreen().catch(() => {});
      }
    };
  });

  // ── Controls ────────────────────────────────────────────────────────────

  function setControlsHidden(hidden: boolean) {
    controlsHidden = hidden;
    if (hidden && !hintSeen) {
      hintSeen = true;
      writeReaderPrefs({ hintSeen: true }, localStorage);
    }
  }

  /** A tap on the text hides the controls, the next one brings them back. */
  function handleTextClick(e: MouseEvent) {
    if ((e.target as Element).closest('a, button')) return;
    // The click that ends a text selection isn't a tap.
    if (!window.getSelection()?.isCollapsed) return;
    setControlsHidden(!controlsHidden);
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'Tab') {
      keepFocusInside(e);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'PageDown' || e.key === 'ArrowRight') turnPage(e, 1);
    else if (e.key === 'PageUp' || e.key === 'ArrowLeft') turnPage(e, -1);
  }

  /**
   * Tab stays within this view: it covers the whole screen, so focus moving
   * on to the page underneath would simply vanish.
   */
  function keepFocusInside(e: KeyboardEvent) {
    if (!root) return;
    // Hidden controls can't take focus; the first Tab brings them back.
    if (controlsHidden) {
      e.preventDefault();
      setControlsHidden(false);
      return;
    }
    // The text comes first in tab order and the controls last.
    const first = scroller;
    const buttons = root.querySelectorAll<HTMLElement>(
      '.reader-bar button:not(:disabled)',
    );
    const last = buttons[buttons.length - 1];
    const active = document.activeElement;
    const leaving = e.shiftKey ? active === first : active === last;
    if (!leaving && root.contains(active)) return;
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }

  /**
   * Page turns are handled here rather than left to the browser, so they
   * work wherever focus sits (a tap on a control moves it off the text) and
   * for page-turner pedals, which send Page Up/Down or the left/right arrows.
   * A little of the last screen stays in view to keep the reader's place.
   */
  function turnPage(e: KeyboardEvent, direction: 1 | -1) {
    if (!scroller) return;
    e.preventDefault();
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollBy({
      top: direction * scroller.clientHeight * 0.85,
      behavior: calm ? 'auto' : 'smooth',
    });
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class="reader"
  class:controls-hidden={controlsHidden}
  bind:this={root}
  role="dialog"
  aria-modal="true"
  aria-label="Reading view"
  style="--reader-scale: {scale}"
>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="reader-scroll"
    bind:this={scroller}
    role="document"
    tabindex="0"
    onclick={handleTextClick}
  >
    <article class="reader-page">
      {#if title.trim()}
        <h1 class="reader-title">{title}</h1>
      {/if}
      {#if html}
        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
        <div class="reader-prose" use:liveItemLinks>{@html html}</div>
      {:else}
        <div class="reader-prose reader-plain">{body}</div>
      {/if}
    </article>
  </div>

  <div class="reader-bar" inert={controlsHidden}>
    <button type="button" class="reader-back" title="Back (Esc)" onclick={close}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <line x1="19" y1="12" x2="5" y2="12"></line>
        <polyline points="12 19 5 12 12 5"></polyline>
      </svg>
      <span class="reader-label">Back</span>
    </button>
    <div class="reader-tools">
      <div class="reader-size" role="group" aria-label="Text size">
        <button type="button" class="reader-btn" aria-label="Smaller text" title="Smaller text" disabled={!canShrink} onclick={() => resize(-1)}>
          <span class="size-small" aria-hidden="true">A</span>
        </button>
        <button type="button" class="reader-btn" aria-label="Larger text" title="Larger text" disabled={!canGrow} onclick={() => resize(1)}>
          <span class="size-large" aria-hidden="true">A</span>
        </button>
      </div>
      {#if canKeepAwake}
        <button
          type="button"
          class="reader-awake"
          role="switch"
          aria-checked={awake}
          title={awake ? 'The screen stays on until you leave this view' : 'Keep the screen on while this note is open'}
          onclick={toggleAwake}
        >
          <span class="reader-label awake-label">Keep screen on</span>
          <span class="awake-track" aria-hidden="true"><span class="awake-thumb"></span></span>
        </button>
      {/if}
    </div>
  </div>

  {#if notice}
    <p class="reader-note" role="status">{notice}</p>
  {:else if hintUp && !hintSeen && !controlsHidden}
    <p class="reader-note" aria-hidden="true">
      <span class="hint-touch">Tap</span><span class="hint-mouse">Click</span> the text to hide the controls
    </p>
  {/if}
</div>

<style>
  .reader {
    position: fixed;
    inset: 0;
    /* Above the card it was opened from and that card's own sheets. */
    z-index: 400;
    background: var(--bg);
    color: var(--text);
  }

  .reader-scroll {
    position: absolute;
    inset: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    /* The bar floats over the text instead of pushing it down, so hiding it
       never moves the line being read. This padding only clears it at the
       very top. */
    padding: calc(3.75rem + env(safe-area-inset-top))
      calc(1rem + env(safe-area-inset-right))
      calc(2.5rem + env(safe-area-inset-bottom))
      calc(1rem + env(safe-area-inset-left));
  }

  .reader-scroll:focus {
    outline: none;
  }

  .reader-page {
    /* In ems, so the column widens with the text instead of wrapping more. */
    max-width: 46em;
    margin: 0 auto;
    font-size: calc(1rem * var(--reader-scale, 1));
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .reader-title {
    margin: 0 0 0.6em;
    font-size: 1.3em;
    font-weight: 650;
    line-height: 1.25;
  }

  .reader-plain {
    white-space: pre-wrap;
  }

  /* ── Controls ─────────────────────────── */

  .reader-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: calc(0.4rem + env(safe-area-inset-top))
      calc(0.75rem + env(safe-area-inset-right)) 0.4rem
      calc(0.75rem + env(safe-area-inset-left));
    border-bottom: 1px solid var(--border);
    background: color-mix(in srgb, var(--bg) 86%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    transition:
      transform 0.2s ease,
      opacity 0.2s ease;
  }

  .controls-hidden .reader-bar {
    transform: translateY(-100%);
    opacity: 0;
    pointer-events: none;
  }

  .reader-tools {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  .reader-size {
    display: flex;
    gap: 0.25rem;
  }

  .reader-back,
  .reader-btn,
  .reader-awake {
    min-height: 44px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--text);
    font-family: inherit;
    cursor: pointer;
  }

  .reader-back {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
    padding: 0.35rem 0.85rem;
    color: var(--text-muted);
    font-size: 0.78rem;
    font-weight: 600;
  }

  .reader-back:hover {
    color: var(--text);
    border-color: var(--text-muted);
  }

  .reader-btn {
    display: grid;
    width: 44px;
    place-items: center;
    padding: 0;
    font-weight: 600;
  }

  .reader-btn:hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .reader-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .size-small {
    font-size: 0.8rem;
  }

  .size-large {
    font-size: 1.25rem;
  }

  .reader-awake {
    display: inline-flex;
    align-items: center;
    gap: 0.55rem;
    min-width: 0;
    padding: 0.35rem 0.7rem;
    font-size: 0.82rem;
    white-space: nowrap;
  }

  .awake-track {
    display: block;
    flex-shrink: 0;
    width: 34px;
    height: 20px;
    border-radius: 999px;
    background: var(--border);
    padding: 2px;
    transition: background 0.15s;
  }

  .awake-thumb {
    display: block;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
    transition: transform 0.15s;
  }

  .reader-awake[aria-checked='true'] .awake-track {
    background: var(--accent);
  }

  .reader-awake[aria-checked='true'] .awake-thumb {
    transform: translateX(14px);
  }

  .reader-back:focus-visible,
  .reader-btn:focus-visible,
  .reader-awake:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }

  /* The narrowest phones: Back shrinks to its arrow and the switch's label
     takes two lines, so the label that needs reading stays readable. */
  @media (max-width: 350px) {
    .reader-back .reader-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }

    .reader-back {
      padding: 0.35rem 0.8rem;
    }

    .reader-awake {
      padding: 0.2rem 0.55rem;
      line-height: 1.15;
      text-align: left;
      white-space: normal;
    }

    .awake-label {
      max-width: 4.6em;
    }
  }

  /* ── Hint / notice ────────────────────── */

  .reader-note {
    position: absolute;
    left: 50%;
    bottom: calc(1rem + env(safe-area-inset-bottom));
    transform: translateX(-50%);
    max-width: calc(100% - 2rem);
    margin: 0;
    padding: 0.45rem 0.85rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface);
    box-shadow: 0 6px 20px var(--shadow);
    color: var(--text-muted);
    font-size: 0.8rem;
    text-align: center;
    pointer-events: none;
  }

  .hint-touch {
    display: none;
  }

  @media (pointer: coarse) {
    .hint-touch {
      display: inline;
    }

    .hint-mouse {
      display: none;
    }
  }

  @media (pointer: coarse), (max-width: 768px), (prefers-reduced-motion: reduce) {
    .reader-bar {
      background: var(--surface);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .reader-bar,
    .awake-track,
    .awake-thumb {
      transition: none;
    }
  }

  /* ── Rendered text ────────────────────────
     Sized in ems throughout so one variable scales the whole note. */

  .reader-prose :global(p) {
    margin: 0 0 0.8em;
  }

  .reader-prose > :global(:last-child) {
    margin-bottom: 0;
  }

  .reader-prose :global(h1),
  .reader-prose :global(h2),
  .reader-prose :global(h3),
  .reader-prose :global(h4),
  .reader-prose :global(h5),
  .reader-prose :global(h6) {
    margin: 1em 0 0.4em;
    font-weight: 650;
    line-height: 1.25;
  }

  .reader-prose :global(h1) {
    font-size: 1.25em;
  }

  .reader-prose :global(h2) {
    font-size: 1.15em;
  }

  .reader-prose :global(h3),
  .reader-prose :global(h4),
  .reader-prose :global(h5),
  .reader-prose :global(h6) {
    font-size: 1.05em;
  }

  .reader-prose > :global(:first-child) {
    margin-top: 0;
  }

  .reader-prose :global(ul),
  .reader-prose :global(ol) {
    margin: 0 0 0.8em;
    padding-left: 1.5em;
  }

  .reader-prose :global(ul) {
    list-style: disc;
  }

  .reader-prose :global(ol) {
    list-style: decimal;
  }

  .reader-prose :global(li > ul),
  .reader-prose :global(li > ol) {
    margin-bottom: 0;
  }

  .reader-prose :global(blockquote) {
    margin: 0 0 0.8em;
    padding-left: 0.8em;
    border-left: 3px solid var(--accent);
    color: var(--text-muted);
  }

  .reader-prose :global(a) {
    color: var(--accent-text);
  }

  .reader-prose :global(strong) {
    font-weight: 650;
  }

  .reader-prose :global(em) {
    font-style: italic;
  }

  .reader-prose :global(hr) {
    margin: 1em 0;
    border: none;
    border-top: 1px solid var(--border);
  }

  .reader-prose :global(code) {
    border-radius: 3px;
    background: var(--surface-hover);
    padding: 0.1em 0.3em;
    font-family: 'SF Mono', 'Fira Code', 'Fira Mono', 'Roboto Mono', monospace;
    font-size: 0.9em;
  }

  /* Chord charts and tabs live in code blocks: full height, never clipped,
     scrolling sideways rather than wrapping out of alignment. */
  .reader-prose :global(pre) {
    margin: 0 0 0.8em;
    border-radius: var(--radius-sm);
    background: #0d1117;
    padding: 0.75em;
    overflow-x: auto;
  }

  .reader-prose :global(pre code) {
    background: none;
    padding: 0;
    color: #e6edf3;
    font-size: 0.85em;
    line-height: 1.45;
  }

  .reader-prose :global(pre .hljs) {
    background: transparent;
    padding: 0;
  }

  .reader-prose :global(table) {
    width: 100%;
    margin: 0 0 0.8em;
    border-collapse: collapse;
    font-size: 0.95em;
  }

  .reader-prose :global(th),
  .reader-prose :global(td) {
    border: 1px solid var(--border);
    padding: 0.35em 0.6em;
    text-align: left;
  }

  .reader-prose :global(th) {
    font-weight: 650;
  }
</style>
