<script lang="ts">
  /**
   * A collection as a compact list: one row per item, in the collection's
   * order, with its board column when the collection has a board.
   */
  import type { Collection, InboxItem } from '@inbox-rs/rs-module';
  import { columnSets } from '../../lib/board-actions';
  import { columnOf } from '../../lib/boards';
  import { kindOf } from '../../lib/kinds';
  import { linkNote } from '../../lib/link-note';
  import { now } from '../../lib/now';
  import { setItemCompleted } from '../../lib/schedule-sync';
  import { showToast } from '../../lib/toast';
  import { relativeAge } from '../../lib/triage';
  import {
    isFiltering,
    itemTags,
    matchesTagFilter,
    NO_TAG_FILTER,
    pruneFilter,
    type TagFilter,
    toggleTag,
  } from '../../lib/tags';
  import TagChips from '../tags/TagChips.svelte';
  import TagFilterBar from '../tags/TagFilterBar.svelte';

  let {
    collection,
    items,
    onselect,
    tagFilter: picked = $bindable(NO_TAG_FILTER),
  }: {
    collection: Collection;
    items: InboxItem[];
    onselect: (item: InboxItem) => void;
    /** The tags the list is narrowed to. Bind it to share one filter with
        the collection's other views; left alone, the list keeps its own. */
    tagFilter?: TagFilter;
  } = $props();

  // ── Tag filter: this device's view of the list, never stored ──
  // A tag that has left the collection stops filtering, for good.
  const filter = $derived(pruneFilter(picked, items));
  $effect(() => {
    if (filter !== picked) picked = filter;
  });
  const filtering = $derived(isFiltering(filter));
  const hasTags = $derived(items.some((i) => itemTags(i).length > 0));
  const visible = $derived(filtering ? items.filter((i) => matchesTagFilter(i, filter)) : items);

  const set = $derived($columnSets.find((s) => s.id === collection.boardSetId));
  const isTodo = (i: InboxItem) => !!i.isTodo || i.type === 'todo';

  async function toggle(item: InboxItem) {
    // On a calendar: the calendar owns it now (read-only, as in CollectionView).
    if (item.archived) return;
    try {
      await setItemCompleted(item, !item.completed);
    } catch (error) {
      console.error('Failed to update todo', error);
      showToast('Couldn’t update that todo');
    }
  }
</script>

{#if hasTags}
  <div class="filter">
    <TagFilterBar {items} {filter} shown={visible.length} nouns={['item', 'items']} onchange={(next) => (picked = next)} />
  </div>
{/if}
{#if items.length === 0}
  <p class="empty">Nothing in {collection.name} yet.</p>
{:else if visible.length === 0}
  <p class="empty">Nothing here matches.</p>
{:else}
  <ul class="list">
    {#each visible as item (item.id)}
      {@const kind = kindOf(item.type)}
      {@const column = set ? set.columns.find((c) => c.id === columnOf(item, set)) : undefined}
      {@const note = linkNote(item)}
      <li class="row" class:completed={isTodo(item) && item.completed}>
        {#if isTodo(item) && !item.archived}
          <button
            type="button"
            class="check"
            class:on={item.completed}
            aria-label="{item.completed ? 'Reopen' : 'Complete'} {item.title}"
            aria-pressed={!!item.completed}
            onclick={() => toggle(item)}
          ></button>
        {:else}
          <span class="glyph" style="--kc: {kind.color}" aria-hidden="true">{kind.label[0]}</span>
        {/if}
        <div class="main">
          <button type="button" class="open" onclick={() => onselect(item)}>
            <span class="head">
              <span class="title">{item.title || 'Untitled'}</span>
              <span class="kind">{isTodo(item) ? 'Todo' : kind.label}</span>
            </span>
            {#if note}<span class="note">{note}</span>{/if}
          </button>
          <!-- Beside the open button, not inside it: each tag is its own
               button that filters the list. -->
          <TagChips tags={itemTags(item)} active={filter.tags} onpick={(tag) => (picked = toggleTag(filter, tag))} />
        </div>
        {#if column}
          <span class="col"><span class="sw" style="background: {column.color}"></span>{column.name}</span>
        {/if}
        <span class="age">{relativeAge(item.createdAt, $now)}</span>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .empty {
    color: var(--text-muted);
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.5rem 0.8rem;
  }

  .row + .row {
    border-top: 1px solid var(--border);
  }

  .glyph {
    flex-shrink: 0;
    width: 1.35rem;
    height: 1.35rem;
    border-radius: 6px;
    display: grid;
    place-items: center;
    font-size: 0.68rem;
    font-weight: 800;
    color: var(--kc);
    background: color-mix(in srgb, var(--kc) 15%, var(--surface));
  }

  .check {
    flex-shrink: 0;
    width: 1.2rem;
    height: 1.2rem;
    border: 2px solid var(--text-muted);
    border-radius: 999px;
    background: transparent;
    padding: 0;
    cursor: pointer;
  }

  .check.on {
    border-color: var(--success, #0f766e);
    background: var(--success, #0f766e);
  }

  .filter {
    margin-bottom: 0.75rem;
  }

  /* The open button with the item's tags under it. */
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.25rem;
  }

  .open {
    align-self: stretch;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .title {
    font-weight: 600;
    font-size: 0.9rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .head {
    min-width: 0;
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
  }

  /* A link's own note: one quiet line under its title. */
  .note {
    font-size: 0.8rem;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .kind,
  .age {
    flex-shrink: 0;
    font-size: 0.76rem;
    color: var(--text-muted);
  }

  .col {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--text-muted);
  }

  .sw {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 2px;
  }

  .row.completed .title {
    color: var(--text-muted);
    text-decoration: line-through;
  }

  @media (max-width: 600px) {
    .kind {
      display: none;
    }
  }
</style>
