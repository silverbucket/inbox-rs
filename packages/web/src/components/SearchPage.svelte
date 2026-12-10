<script lang="ts">
  import type { InboxItem } from '@inbox-rs/rs-module';
  import { onDestroy, tick, untrack } from 'svelte';
  import { inview } from '../lib/actions';
  import { articleSearchText, loadArticleSearchText } from '../lib/article-copy';
  import { isClosed, isTodoLike, parseQuery, searchItemsWithTerms } from '../lib/search';
  import { collections, groups, items } from '../lib/stores';
  import InboxCard from './InboxCard.svelte';
  import TodoRow from './TodoRow.svelte';

  let {
    query,
    onquerychange,
    onclose,
    onselect,
    onfocuscollection,
    focusOnMount = false,
    focusNonce = 0,
  }: {
    /** Search text from the route (`#/search?q=`). */
    query: string;
    /** Called on every edit so the URL tracks the text (shareable, survives reload). */
    onquerychange: (query: string) => void;
    /** Leave search and return to the inbox. */
    onclose: () => void;
    onselect: (item: InboxItem) => void;
    /** Open a result's collection in focus mode. */
    onfocuscollection: (collectionId: string) => void;
    /** Focus the field on mount. Off on touch, where the keyboard would cover the results. */
    focusOnMount?: boolean;
    /** Bump to re-focus the field while the page is already showing (the shortcut). */
    focusNonce?: number;
  } = $props();

  // Seeded from the route once; the effect below keeps it in step afterwards.
  // svelte-ignore state_referenced_locally
  let text = $state(query);
  // Debounced query that drives the search pass and result DOM so rapid typing
  // on large mobile stores never stalls the input.
  // svelte-ignore state_referenced_locally
  let committedText = $state(query);
  let inputEl = $state<HTMLInputElement | null>(null);
  let formEl = $state<HTMLFormElement | null>(null);

  const SEARCH_DEBOUNCE_MS = 90;
  const SEARCH_DEBOUNCE_THRESHOLD = 60;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function cancelDebounce() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  onDestroy(cancelDebounce);

  // Incremental rendering, as in InboxGrid: a broad term can match most of
  // the store, and mounting every card at once is what the paging avoids.
  // Each new query starts a fresh window from the top.
  const PAGE = 60;
  const firstPage = () => ({ todos: PAGE, cards: PAGE, closedTodos: PAGE, closedCards: PAGE });
  let visible = $state(firstPage());

  function commitSearch(next: string) {
    cancelDebounce();
    committedText = next;
    visible = firstPage();
    // Results replace the hint, so the page may only now be tall enough.
    if (fieldFocused) void tick().then(pinFieldToTop);
  }

  // The route is the source of truth; when it changes underneath us (a
  // pasted link, browser history), adopt its text. Edits flow the other way
  // through `onquerychange`, and App writes them back to the route
  // synchronously, so `text` and `query` only differ mid-navigation.
  $effect(() => {
    const fromRoute = query;
    untrack(() => {
      if (fromRoute !== text) {
        text = fromRoute;
        commitSearch(fromRoute);
      }
    });
  });

  $effect(() => {
    if (focusOnMount) inputEl?.focus();
  });

  $effect(() => {
    if (focusNonce > 0) {
      inputEl?.focus();
      inputEl?.select();
    }
  });

  const itemList = $derived(Object.values($items));

  function setText(next: string) {
    text = next;
    onquerychange(next);
    if (!next.trim() || itemList.length <= SEARCH_DEBOUNCE_THRESHOLD) {
      commitSearch(next);
      return;
    }
    cancelDebounce();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      commitSearch(next);
    }, SEARCH_DEBOUNCE_MS);
  }

  function clear() {
    setText('');
    inputEl?.focus();
  }

  // Phones: the software keyboard covers the lower half of the screen, so
  // the field has to get out of the way of its own results.
  const onPhone = () => window.matchMedia('(max-width: 600px)').matches;
  let fieldFocused = $state(false);

  /** Scroll the header away so the field sits at the top and results get the rest. */
  function pinFieldToTop() {
    if (!onPhone() || !formEl) return;
    const offset = formEl.getBoundingClientRect().top - stickyTop(formEl);
    if (offset > 1) window.scrollBy({ top: offset, behavior: 'instant' });
  }

  function stickyTop(el: HTMLElement): number {
    return Number.parseFloat(getComputedStyle(el).top) || 0;
  }

  async function handleFocus() {
    fieldFocused = true;
    // Wait for the focused min-height to apply, so there is room to scroll.
    await tick();
    pinFieldToTop();
  }

  /** The keyboard's Search key: run any pending query and dismiss the keyboard. */
  function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (committedText !== text) commitSearch(text);
    if (onPhone()) inputEl?.blur();
  }

  /** Dragging the results means reading them: put the keyboard away. */
  function handleResultsTouchMove() {
    if (document.activeElement === inputEl) inputEl?.blur();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    onclose();
  }

  const terms = $derived(parseQuery(committedText));
  const hasTerms = $derived(terms.length > 0);
  // Saved articles are files of their own, read once search is open and
  // again when a copy is added or replaced.
  const articleCopies = $derived(
    itemList
      .map((item) =>
        item.type === 'bookmark' && item.articlePath
          ? `${item.id}|${item.articleSavedAt ?? ''}`
          : '',
      )
      .filter(Boolean)
      .join('\n'),
  );
  $effect(() => {
    void articleCopies;
    void loadArticleSearchText();
  });

  const results = $derived(
    searchItemsWithTerms(
      itemList,
      terms,
      $collections,
      $articleSearchText,
    ),
  );
  const foundInArticle = $derived(
    new Set(results.filter((r) => r.inArticle).map((r) => r.item.id)),
  );
  // Completed todos and archived items still match, but they are rarely
  // what a search is after: they wait in a fold below the live results.
  const live = $derived(results.filter((r) => !isClosed(r.item)).map((r) => r.item));
  const closed = $derived(results.filter((r) => isClosed(r.item)).map((r) => r.item));
  const todos = $derived(live.filter(isTodoLike));
  const cards = $derived(live.filter((item) => !isTodoLike(item)));
  const closedTodos = $derived(closed.filter(isTodoLike));
  const closedCards = $derived(closed.filter((item) => !isTodoLike(item)));

  // Shut until asked for — unless nothing live matched, when the fold is
  // all there is to show.
  let closedToggled = $state<boolean | null>(null);
  const closedExpanded = $derived(closedToggled ?? live.length === 0);

  function lookupCollection(id: string | undefined) {
    return id ? ($collections[id] ?? null) : null;
  }

  function lookupGroup(collectionId: string | undefined) {
    const col = lookupCollection(collectionId);
    return col?.groupId ? ($groups[col.groupId] ?? null) : null;
  }

  /** Where a card lives, so a result can be placed without opening it. */
  function locationOf(item: InboxItem): { label: string; color?: string; collectionId?: string } {
    if (item.collectionId) {
      const col = $collections[item.collectionId];
      return col
        ? { label: col.name, color: col.color, collectionId: col.id }
        : { label: 'Missing collection' };
    }
    return { label: 'Inbox' };
  }
</script>

{#snippet loadMore(key: keyof typeof visible, total: number)}
  {#if visible[key] < total}
    {#key visible[key]}
      <div
        class="load-sentinel"
        aria-hidden="true"
        use:inview={() => {
          visible[key] = Math.min(visible[key] + PAGE, total);
        }}
      ></div>
    {/key}
  {/if}
{/snippet}

{#snippet todoRows(list: InboxItem[], key: keyof typeof visible)}
  <ul class="todo-list" role="list">
    {#each list.slice(0, visible[key]) as todo (todo.id)}
      <TodoRow
        {todo}
        collection={lookupCollection(todo.collectionId)}
        group={lookupGroup(todo.collectionId)}
        readonly={!!todo.archived}
        {onselect}
      />
    {/each}
  </ul>
  {@render loadMore(key, list.length)}
{/snippet}

{#snippet cardGrid(list: InboxItem[], key: keyof typeof visible)}
  <div class="grid-wrap">
    <div class="grid">
      {#each list.slice(0, visible[key]) as item (item.id)}
        {@const where = locationOf(item)}
        {@const collectionId = where.collectionId}
        <div class="result" class:archived={!!item.archived}>
          <div class="result-where">
            {#if collectionId}
              <button
                type="button"
                class="where-chip where-link"
                title="Open {where.label}"
                onclick={() => onfocuscollection(collectionId)}
              >
                <span class="where-dot" style="background: {where.color || 'var(--accent)'}"></span>
                {where.label}
              </button>
            {:else}
              <span class="where-chip">{where.label}</span>
            {/if}
            {#if item.archived}
              <span class="where-chip where-muted">Archived</span>
            {/if}
            {#if foundInArticle.has(item.id)}
              <span class="where-chip where-muted">In the saved article</span>
            {/if}
          </div>
          <InboxCard {item} {onselect} />
        </div>
      {/each}
    </div>
    {@render loadMore(key, list.length)}
  </div>
{/snippet}

<div class="search-page" class:field-focused={fieldFocused}>
  <form bind:this={formEl} class="search-form" role="search" onsubmit={handleSubmit}>
    <div class="search-box">
      <svg aria-hidden="true" class="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="11" cy="11" r="8"></circle>
        <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
      </svg>
      <input
        bind:this={inputEl}
        value={text}
        type="search"
        class="search-input"
        placeholder="Search everything…"
        aria-label="Search"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="search"
        oninput={(e) => setText(e.currentTarget.value)}
        onkeydown={handleKeydown}
        onfocus={handleFocus}
        onblur={() => (fieldFocused = false)}
      />
      {#if text}
        <button type="button" class="search-clear" aria-label="Clear search" onclick={clear}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      {/if}
    </div>
  </form>

  {#if !hasTerms}
    <p class="page-hint">
      Searches titles, notes, links, saved articles, transcripts, senders and
      collection names across your inbox, todos and collections. Wrap words in quotes to match a phrase.
    </p>
  {:else if results.length === 0}
    <div class="empty-state" role="status">
      <p class="empty-title">Nothing matches “{committedText.trim()}”</p>
      <p class="empty-sub">Try fewer words, or check the spelling.</p>
    </div>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="results" ontouchmove={handleResultsTouchMove}>
    <div class="status-bar" role="status">
      <span class="status-count">{results.length}</span>
      {results.length === 1 ? 'result' : 'results'} for “{committedText.trim()}”
    </div>

    {#if todos.length > 0}
      <section class="result-section" aria-label="Matching todos">
        <h2 class="section-head">Todos <span class="section-count">{todos.length}</span></h2>
        {@render todoRows(todos, 'todos')}
      </section>
    {/if}

    {#if cards.length > 0}
      <section class="result-section" aria-label="Matching cards">
        <h2 class="section-head">Cards <span class="section-count">{cards.length}</span></h2>
        {@render cardGrid(cards, 'cards')}
      </section>
    {/if}

    {#if closed.length > 0}
      <section class="closed-section" aria-label="Completed or archived matches">
        <button
          type="button"
          class="closed-toggle"
          aria-expanded={closedExpanded}
          onclick={() => (closedToggled = !closedExpanded)}
        >
          <svg aria-hidden="true" class="chevron" class:open={closedExpanded} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
          {closed.length} completed or archived
        </button>
        {#if closedExpanded}
          {#if closedTodos.length > 0}
            {@render todoRows(closedTodos, 'closedTodos')}
          {/if}
          {#if closedCards.length > 0}
            {@render cardGrid(closedCards, 'closedCards')}
          {/if}
        {/if}
      </section>
    {/if}
    </div>
  {/if}
</div>

<style>
  .search-page {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .search-form {
    display: flex;
    justify-content: center;
  }

  .results {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  @media (max-width: 600px) {
    /* The field stays put while results scroll beneath it. Full-bleed and
       opaque so cards don't show through beside the pill. */
    .search-form {
      position: sticky;
      top: env(safe-area-inset-top, 0px);
      z-index: 5;
      margin: -0.5rem -1rem;
      padding: 0.5rem 1rem;
      background: var(--bg);
    }

    /* Tall enough that the header can always scroll off above the field,
       however few results there are. */
    .search-page.field-focused {
      min-height: 100dvh;
    }

    .results {
      gap: 0.6rem;
    }
  }

  .search-box {
    position: relative;
    width: 100%;
    max-width: 640px;
  }

  .search-icon {
    position: absolute;
    left: 1rem;
    top: 50%;
    transform: translateY(-50%);
    color: var(--text-muted);
    pointer-events: none;
  }

  .search-input {
    width: 100%;
    box-sizing: border-box;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--text);
    padding: 0.7rem 2.6rem 0.7rem 2.7rem;
    /* >=1rem avoids the iOS Safari focus-zoom on touch devices. */
    font-size: 1.05rem;
    font-family: inherit;
    -webkit-appearance: none;
    appearance: none;
    transition: border-color 150ms ease, box-shadow 150ms ease;
  }

  .search-input::placeholder {
    color: var(--text-muted);
  }

  /* One clear control, ours, so it looks the same in every engine. */
  .search-input::-webkit-search-cancel-button,
  .search-input::-webkit-search-decoration {
    -webkit-appearance: none;
    appearance: none;
  }

  .search-input:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-subtler);
  }

  .search-clear {
    position: absolute;
    right: 0.6rem;
    top: 50%;
    transform: translateY(-50%);
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
  }

  .search-clear:hover {
    background: var(--surface-tint-hover);
    color: var(--text);
  }

  .search-clear:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 1px;
  }

  .page-hint {
    max-width: 520px;
    margin: 1.5rem auto 0;
    text-align: center;
    font-size: 0.92rem;
    line-height: 1.5;
    color: var(--text-muted);
  }

  .empty-state {
    text-align: center;
    padding: 3rem 1rem;
  }

  .empty-title {
    font-size: 1.1rem;
    font-weight: 600;
    color: var(--text);
    margin: 0 0 0.35rem;
  }

  .empty-sub {
    font-size: 0.9rem;
    color: var(--text-muted);
    margin: 0;
  }

  /* Mirrors InboxGrid's "N items to sort" bar. */
  .status-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    font-size: 0.9rem;
    color: var(--text-muted);
  }

  .status-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 0.85rem;
    font-weight: 700;
    color: white;
    background: var(--accent);
    min-width: 26px;
    height: 26px;
    border-radius: 999px;
    padding: 0 8px;
    line-height: 1;
  }

  .result-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .section-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .section-count {
    font-weight: 600;
    letter-spacing: 0;
    color: var(--text-muted);
    background: var(--surface-tint);
    border-radius: 999px;
    padding: 0.05rem 0.5rem;
  }

  /* Same fold as the Todos page's "N completed". */
  .closed-section {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.75rem;
    padding-top: 0.75rem;
    border-top: 1px dashed var(--border);
  }

  .closed-toggle {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    background: none;
    border: none;
    color: var(--text-muted);
    font-size: 0.8rem;
    font-family: inherit;
    padding: 0.35rem 0.5rem;
    cursor: pointer;
    border-radius: var(--radius-sm);
    transition: color 150ms, background 150ms;
  }

  .closed-toggle:hover {
    color: var(--text);
    background: var(--surface-tint);
  }

  .closed-toggle:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 1px;
  }

  .chevron {
    transition: transform 200ms cubic-bezier(0.4, 0, 0.2, 1);
    transform: rotate(-90deg);
    flex-shrink: 0;
  }

  .chevron.open {
    transform: rotate(0);
  }

  .todo-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  /* Same container-query masonry as InboxGrid so the two look alike. */
  .grid-wrap {
    container-type: inline-size;
  }

  .grid {
    column-count: 3;
    column-gap: 1rem;
  }

  .grid > :global(*) {
    break-inside: avoid;
    margin-bottom: 1rem;
  }

  .result {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .result.archived :global(.card) {
    opacity: 0.7;
  }

  .result.archived :global(.card:hover) {
    opacity: 1;
  }

  .result-where {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0 0.25rem;
  }

  .where-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.72rem;
    font-weight: 600;
    color: var(--text-muted);
    border: 1px solid transparent;
    border-radius: 999px;
    padding: 0.1rem 0.5rem;
    background: var(--surface-tint);
    font-family: inherit;
  }

  .where-link {
    cursor: pointer;
  }

  .where-link:hover {
    color: var(--text);
    border-color: var(--border);
  }

  .where-link:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 1px;
  }

  .where-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .where-muted {
    background: none;
    border-color: var(--border);
  }

  .load-sentinel {
    height: 1px;
  }

  @container (max-width: 760px) {
    .grid { column-count: 2; }
  }

  @container (max-width: 480px) {
    .grid { column-count: 1; }
  }
</style>
