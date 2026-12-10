<script lang="ts">
  import type { InboxItem, Collection } from '@inbox-rs/rs-module';
  import { fade, scale } from 'svelte/transition';
  import {
    collections, groups, collectionItems,
    storeCollection, deleteCollection, moveCollectionToGroup,
    setCollectionArchived,
  } from '../lib/stores';
  import CollectionView from './CollectionView.svelte';
  import CollectionFormModal from './CollectionFormModal.svelte';
  import type { CollectionViewMode } from '@inbox-rs/rs-module';
  import { collectionViews, columnSets, setCollectionView, viewFor } from '../lib/board-actions';
  import { showToast } from '../lib/toast';
  import BoardColumns from './boards/BoardColumns.svelte';
  import BoardSettingsSheet from './boards/BoardSettingsSheet.svelte';
  import CollectionListView from './boards/CollectionListView.svelte';
  import { NO_TAG_FILTER, type TagFilter } from '../lib/tags';

  let { collectionId, onselect, onexit }: {
    collectionId: string;
    onselect: (item: InboxItem) => void;
    /** Leave focus mode (back to wherever the user was). */
    onexit: () => void;
  } = $props();

  // Live lookups so a rename/recolor from another device shows up, and a
  // deletion collapses to the missing-collection state instead of a crash.
  const collection = $derived($collections[collectionId]);
  const group = $derived(
    collection?.groupId ? ($groups[collection.groupId] ?? null) : null,
  );

  // One tag filter for the grid, the list and the board, so switching
  // views keeps it. View state: never stored or synced, and a different
  // collection starts unfiltered.
  let tagFilter = $state<TagFilter>(NO_TAG_FILTER);
  $effect(() => {
    void collectionId;
    tagFilter = NO_TAG_FILTER;
  });

  let editing = $state(false);
  let panelEl = $state<HTMLElement>();
  let boardSettings = $state(false);

  const view = $derived<CollectionViewMode>(collection ? viewFor(collection, $collectionViews, $columnSets) : 'grid');
  const set = $derived($columnSets.find((s) => s.id === collection?.boardSetId));
  const ownItems = $derived($collectionItems[collectionId] ?? []);
  const lookupCollection = (id: string | undefined) => (id ? ($collections[id] ?? null) : null);
  const VIEWS: Array<{ id: CollectionViewMode; label: string }> = [
    { id: 'grid', label: 'Grid' },
    { id: 'list', label: 'List' },
    { id: 'board', label: 'Board' },
  ];

  async function chooseView(next: CollectionViewMode) {
    // A board needs a column set first: pick or create one.
    if (next === 'board' && !set) {
      boardSettings = true;
      return;
    }
    try {
      await setCollectionView(collectionId, next);
    } catch (error) {
      console.error('Failed to switch view', error);
      showToast('Couldn’t switch the view');
    }
  }

  let isTouchDevice = $state(
    typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches ?? false),
  );
  $effect(() => {
    const mql = window.matchMedia?.('(pointer: coarse)');
    if (!mql) return;
    isTouchDevice = mql.matches;
    const handler = (e: MediaQueryListEvent) => { isTouchDevice = e.matches; };
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  });

  async function handleEditCollection(col: Collection) {
    const previousGroupId = collection?.groupId;
    try {
      if (!col.groupId || !$groups[col.groupId]) throw new Error('Collection must have a real group');
      if (col.groupId !== previousGroupId) {
        await moveCollectionToGroup(col.id, col.groupId);
      }
      await storeCollection(col);
      editing = false;
    } catch (error) {
      console.error('Failed to update collection', error);
      throw error; // the form shows it and stays open to retry
    }
  }

  async function handleDeleteCollection() {
    editing = false;
    try {
      // `deleteCollection` refuses (returns false) when items still reference
      // the collection — possible despite the empty check below if another
      // device filed something in the meantime. Stay in the overlay so the
      // user sees the collection that still exists.
      if (await deleteCollection(collectionId)) onexit();
    } catch (error) {
      console.error('Failed to delete collection', error);
    }
  }

  async function handleArchiveCollection() {
    editing = false;
    try {
      await setCollectionArchived(collectionId, true);
      onexit();
    } catch (error) {
      console.error('Failed to archive collection', error);
    }
  }

  // Same emptiness rule as the store-level delete guard: live item placement,
  // not `Collection.itemIds`, which can drift after interrupted writes.
  const collectionIsEmpty = $derived(
    ($collectionItems[collectionId] ?? []).length === 0,
  );

  /**
   * Escape leaves focus mode — but only when it isn't already spoken for.
   * `<svelte:window>` listeners fire in registration order and this popup
   * mounts before any overlay it can summon, so the overlay is already in
   * the DOM when this runs: any aria-modal element *other than this panel*
   * (the app-wide modal convention) means Escape belongs to that layer.
   * Form fields keep their Escape too (capture bars and quick-adds use it
   * to clear/dismiss).
   */
  function handleWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (editing || boardSettings) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    for (const el of document.querySelectorAll('[aria-modal="true"]')) {
      if (el !== panelEl) return;
    }
    onexit();
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<!-- The dimmed page underneath is where the user still "is" — clicking it,
     like Escape or Back, returns there. Transitions are |global because the
     whole component is added/removed by the route branch in App. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="focus-overlay"
  transition:fade|global={{ duration: isTouchDevice ? 0 : 160 }}
  onclick={onexit}
>
  <div
    class="focus-panel"
    role="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-label={collection ? collection.name : 'Collection'}
    bind:this={panelEl}
    transition:scale|global={{ duration: isTouchDevice ? 0 : 200, start: 0.96 }}
    onclick={(e) => e.stopPropagation()}
  >
    {#if collection}
      <div class="focus-toolbar">
        <button type="button" class="btn-back" onclick={onexit} aria-label="Back" title="Back (Esc)">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
          <span class="back-label">Back</span>
        </button>
        {#if group}
          <span class="crumb-group">
            <span class="crumb-dot" style="background: {group.color || 'var(--accent)'}"></span>
            {group.name}
          </span>
        {/if}
        <span class="toolbar-spacer"></span>
        <div class="view-switch" role="group" aria-label="View">
          {#each VIEWS as v (v.id)}
            <button type="button" aria-pressed={view === v.id} onclick={() => chooseView(v.id)}>
              {#if v.id === 'grid'}
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>
              {:else if v.id === 'list'}
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"></path></svg>
              {:else}
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="5" height="16" rx="1"></rect><rect x="10" y="4" width="5" height="11" rx="1"></rect><rect x="17" y="4" width="4" height="7" rx="1"></rect></svg>
              {/if}
              {v.label}
            </button>
          {/each}
        </div>
        <!-- Only once there is a board to set up: without one, choosing the
             Board view is the way in. -->
        {#if set}
          <button type="button" class="btn-back btn-settings" onclick={() => (boardSettings = true)} aria-label="Board settings" title="Board settings">
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4"></path><circle cx="16" cy="6" r="2"></circle><circle cx="8" cy="12" r="2"></circle><circle cx="14" cy="18" r="2"></circle></svg>
            <span class="settings-label">Board settings</span>
          </button>
        {/if}
      </div>
      <!-- The card is pinned open; collapsing it (header click / ontoggle) is
           how you leave, mirroring what collapse means on the Collections
           page. Expansion is forced by prop, never written to the synced
           `expandedCollections` set, so focusing here doesn't churn the
           accordion state on other devices. -->
      <!-- Give the collection its own constrained scrollport. Keeping scroll
           off the flex panel avoids shrinking CollectionView to the viewport,
           where its desktop overflow clipping would hide the remaining cards. -->
      <div class="focus-scroll" class:has-board={view === 'board' && !!set}>
        {#if view === 'board' && set}
          <div class="alt-view">
            <div class="board-head">
              <h2 class="alt-title">{collection.name}</h2>
              <span class="alt-sub">{ownItems.length} {ownItems.length === 1 ? 'item' : 'items'}</span>
              <button type="button" class="board-chip" onclick={() => (boardSettings = true)} title="Board settings">
                <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="4" width="5" height="16" rx="1"></rect><rect x="10" y="4" width="5" height="11" rx="1"></rect><rect x="17" y="4" width="4" height="7" rx="1"></rect></svg>
                Board: {set.name}
              </button>
            </div>
            <BoardColumns {set} items={ownItems} {lookupCollection} addTargets={[collection]} canAddColumns {onselect} bind:tagFilter />
            <p class="alt-note">
              {isTouchDevice ? 'Move a card with its ↔ button.' : 'Drag a card to another column to move it.'}
              {#if set.columns.some((c) => c.done)}Ticking a todo moves it to {set.columns.find((c) => c.done)?.name}.{/if}
            </p>
          </div>
        {:else if view === 'list'}
          <div class="alt-view">
            <h2 class="alt-title">{collection.name} <span class="alt-sub">{ownItems.length} {ownItems.length === 1 ? 'item' : 'items'}</span></h2>
            <CollectionListView {collection} items={ownItems} {onselect} bind:tagFilter />
          </div>
        {:else}
        <CollectionView
          {collection}
          expanded
          {onselect}
          {isTouchDevice}
          onedit={() => editing = true}
          ontoggle={onexit}
          bind:tagFilter
        />
        {/if}
      </div>
    {:else}
      <div class="focus-missing">
        <p>This collection doesn't exist — it may have been deleted.</p>
        <button type="button" class="btn-back" onclick={onexit}>Back to collections</button>
      </div>
    {/if}
  </div>
</div>

{#if boardSettings && collection}
  <BoardSettingsSheet {collectionId} onclose={() => (boardSettings = false)} />
{/if}

{#if editing && collection}
  <CollectionFormModal
    {collection}
    onclose={() => editing = false}
    onsave={handleEditCollection}
    ondelete={collectionIsEmpty ? handleDeleteCollection : undefined}
    onarchive={handleArchiveCollection}
  />
{/if}

<style>
  /* Above the shell header (z 100), below every modal the popup can summon
     (AddEntry/ViewCard/forms at 200, settings at 300). */
  .focus-overlay {
    position: fixed;
    inset: 0;
    z-index: 140;
    display: flex;
    overflow: hidden;
    overscroll-behavior: none;
    background: var(--overlay);
    /* The rim of page peeking out says "you haven't left", but it shouldn't
       compete for attention — blur it into context, not content. */
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    padding: 1.25rem;
  }

  .focus-panel {
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: 0 24px 70px -12px var(--shadow);
    padding: 0.85rem 1rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  /* Stays reachable while the collection scrolls in the region below it. */
  .focus-toolbar {
    z-index: 5;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin: -0.85rem -1rem 0;
    padding: 0.7rem 1rem;
    background: color-mix(in srgb, var(--bg) 94%, transparent);
    backdrop-filter: blur(10px);
  }

  .focus-scroll {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }

  .btn-back {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    background: none;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.35rem 0.7rem;
    color: var(--text-muted);
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    transition: color 0.15s, border-color 0.15s;
  }

  .btn-back:hover {
    color: var(--text);
    border-color: var(--text-muted);
  }

  .toolbar-spacer {
    flex: 1;
  }

  .view-switch {
    display: inline-flex;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-tint);
  }

  .view-switch button {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.28rem 0.65rem;
    border: 0;
    border-radius: calc(var(--radius-sm) - 2px);
    background: none;
    color: var(--text-muted);
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
  }

  .view-switch button[aria-pressed='true'] {
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 1px 2px var(--shadow);
  }

  .alt-view {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    padding-top: 0.5rem;
  }

  /* A board fills the height that is left and scrolls inside itself (see
     BoardColumns), so its column headers stay put. */
  @media (min-width: 769px) {
    .focus-scroll.has-board {
      display: flex;
      flex-direction: column;
    }

    .focus-scroll.has-board > .alt-view {
      flex: 1 1 auto;
      min-height: 0;
    }
  }

  .alt-title {
    margin: 0;
    font-size: 1.3rem;
    letter-spacing: -0.015em;
  }

  .alt-sub {
    font-size: 0.85rem;
    font-weight: 500;
    color: var(--text-muted);
  }

  .alt-title .alt-sub {
    margin-left: 0.4rem;
  }

  .board-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.3rem 0.65rem;
  }

  /* Names the board this collection is on, and opens its settings. */
  .board-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    align-self: center;
    padding: 0.2rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface);
    color: var(--text-muted);
    font: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }

  .board-chip:hover {
    color: var(--text);
    border-color: var(--text-muted);
  }

  .alt-note {
    margin: 0;
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .crumb-group {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.82rem;
    font-weight: 600;
    color: var(--text-muted);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .crumb-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .focus-missing {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    padding: 3rem 1rem;
    color: var(--text-muted);
    font-size: 0.9rem;
    text-align: center;
  }

  /* Full-bleed sheet on small screens — the popup framing costs too much
     width there, and the backdrop rim serves no purpose. */
  @media (max-width: 768px) {
    .focus-overlay {
      padding: 0;
    }

    .focus-panel {
      border: none;
      border-radius: 0;
    }

    /* Everything must fit one row of a phone: the group crumb and the
       settings button's label give way, the controls stay. */
    .crumb-group,
    .settings-label {
      display: none;
    }

    .focus-toolbar {
      gap: 0.45rem;
    }

    .btn-settings {
      padding: 0.35rem 0.55rem;
    }

    .view-switch button {
      padding: 0.35rem 0.6rem;
    }
  }

  /* Phones: Back is its arrow alone. The row was exactly full with some
     system fonts, which pushed the settings button to the screen's edge. */
  @media (max-width: 480px) {
    .back-label {
      display: none;
    }

    .focus-toolbar .btn-back:first-child {
      padding: 0.45rem 0.6rem;
    }

    .view-switch {
      min-width: 0;
    }
  }

  /* Touch: the two small toolbar buttons keep their look but take a
     finger-sized tap (44px), through an invisible area around them. */
  @media (hover: none) {
    .focus-toolbar .btn-back {
      position: relative;
    }

    .focus-toolbar .btn-back::after {
      content: '';
      position: absolute;
      inset: -8px -5px;
    }
  }

  @media (pointer: coarse), (max-width: 768px), (prefers-reduced-motion: reduce) {
    .focus-overlay {
      background: color-mix(in srgb, var(--overlay) 70%, rgba(0, 0, 0, 0.85));
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }

    .focus-toolbar {
      background: var(--surface);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
  }

  /* The narrowest phones: the view names alone. */
  @media (max-width: 360px) {
    .view-switch svg {
      display: none;
    }
  }
</style>
