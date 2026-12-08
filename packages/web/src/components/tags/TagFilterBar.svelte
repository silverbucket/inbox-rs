<script lang="ts">
  /**
   * Narrow a list (a board, the Todos page, a collection, the Inbox) to the
   * items carrying certain tags. Wide screens get a row of tag chips; phones
   * get one button that opens a sheet, so a board's column strip stays the
   * only row of chips there.
   *
   * The filter is view state: it lives in the list that renders this and is
   * never stored or synced.
   */
  import type { InboxItem } from '@inbox-rs/rs-module';
  import {
    isFiltering,
    itemTags,
    NO_TAG_FILTER,
    type TagFilter,
    tagChoices,
    toggleTag,
    toggleUntagged,
  } from '../../lib/tags';
  import Sheet from '../boards/Sheet.svelte';
  import '../boards/boards.css';

  let {
    items,
    filter,
    shown,
    onchange,
    nouns = ['card', 'cards'],
  }: {
    /** Everything in the list, filtered or not. */
    items: InboxItem[];
    filter: TagFilter;
    /** How many of them the filter leaves. */
    shown: number;
    onchange: (next: TagFilter) => void;
    /** What the list calls its items: one, and several. */
    nouns?: readonly [string, string];
  } = $props();

  const noun = (n: number) => (n === 1 ? nouns[0] : nouns[1]);

  const choices = $derived(tagChoices(items, filter));
  const untagged = $derived(items.filter((i) => itemTags(i).length === 0).length);
  const filtering = $derived(isFiltering(filter));
  const activeCount = $derived(filter.untagged ? 1 : filter.tags.length);
  const summary = $derived(`${shown} of ${items.length} ${noun(items.length)}`);

  let sheetOpen = $state(false);
</script>

{#snippet filterIcon()}
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M3 6h18M7 12h10M10 18h4"></path></svg>
{/snippet}

<div class="tag-filter" role="group" aria-label="Filter by tag">
  <!-- Wide screens: every tag is one click away. -->
  <div class="chips">
    <span class="lead">{@render filterIcon()}Tags</span>
    {#each choices as choice (choice.tag)}
      <button
        type="button"
        class="bx-chip"
        aria-pressed={choice.on}
        disabled={!choice.on && choice.count === 0}
        title={!choice.on && choice.count === 0 ? `No ${nouns[0]} has this tag as well` : undefined}
        onclick={() => onchange(toggleTag(filter, choice.tag))}
      >#{choice.tag} <span class="n">{choice.count}</span></button>
    {/each}
    {#if untagged > 0}
      <button
        type="button"
        class="bx-chip quiet"
        aria-pressed={filter.untagged}
        onclick={() => onchange(toggleUntagged(filter))}
      >No tag <span class="n">{untagged}</span></button>
    {/if}
  </div>

  <!-- Phones: one button, and the tags you picked. -->
  <div class="compact">
    <button
      type="button"
      class="bx-chip open-sheet"
      class:bx-on={filtering}
      aria-haspopup="dialog"
      onclick={() => (sheetOpen = true)}
    >
      {@render filterIcon()}Tags{#if activeCount > 0}<span class="badge">{activeCount}</span>{/if}
    </button>
    {#each filter.tags as tag (tag)}
      <button type="button" class="picked" aria-label="Stop filtering by #{tag}" onclick={() => onchange(toggleTag(filter, tag))}>
        #{tag} <span aria-hidden="true">✕</span>
      </button>
    {/each}
    {#if filter.untagged}
      <button type="button" class="picked" aria-label="Stop filtering by no tag" onclick={() => onchange(NO_TAG_FILTER)}>
        No tag <span aria-hidden="true">✕</span>
      </button>
    {/if}
  </div>

  {#if filtering}
    <p class="status" role="status">
      <span><span class="wide-only">Showing{' '}</span><strong>{summary}</strong></span>
      <button type="button" class="bx-link wide-only" onclick={() => onchange(NO_TAG_FILTER)}>Clear filter</button>
    </p>
  {/if}
</div>

{#if sheetOpen}
  <Sheet title="Filter by tag" subtitle="Counts show what is left if you add that tag." onclose={() => (sheetOpen = false)} width="24rem">
    <ul class="options">
      {#each choices as choice (choice.tag)}
        <li>
          <label class:off={!choice.on && choice.count === 0}>
            <input
              type="checkbox"
              checked={choice.on}
              disabled={!choice.on && choice.count === 0}
              onchange={() => onchange(toggleTag(filter, choice.tag))}
            />
            <span class="grow">#{choice.tag}</span>
            <span class="n">{choice.count}</span>
          </label>
        </li>
      {/each}
      {#if untagged > 0}
        <li>
          <label>
            <input type="checkbox" checked={filter.untagged} onchange={() => onchange(toggleUntagged(filter))} />
            <span class="grow">No tag</span>
            <span class="n">{untagged}</span>
          </label>
        </li>
      {/if}
    </ul>
    {#snippet footer()}
      <button type="button" class="bx-btn" disabled={!filtering} onclick={() => onchange(NO_TAG_FILTER)}>Clear</button>
      <button type="button" class="bx-btn bx-primary" onclick={() => (sheetOpen = false)}>
        Show {shown} {noun(shown)}
      </button>
    {/snippet}
  </Sheet>
{/if}

<style>
  .tag-filter {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.75rem;
  }

  .chips,
  .compact {
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
  }

  .chips {
    display: flex;
  }

  .compact {
    display: none;
  }

  @media (max-width: 768px) {
    .chips {
      display: none;
    }

    .compact {
      display: flex;
    }

    /* Each picked tag has its own ✕ here, so the count is all that's left
       to say, and it sits on the same line. */
    .wide-only {
      display: none;
    }

    .status {
      margin-left: 0;
    }
  }

  .lead {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--text-muted);
  }

  .bx-chip {
    min-height: 1.75rem;
    font-size: 0.8rem;
  }

  .bx-chip[aria-pressed='true'] {
    /* A 1px inset ring instead of a thicker border, so a chip doesn't
       change size (and nudge its neighbours) when switched on. */
    border: 1px solid var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .bx-chip:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .bx-chip.quiet {
    border-style: dashed;
    color: var(--text-muted);
  }

  .bx-chip.quiet[aria-pressed='true'] {
    border-style: solid;
    color: var(--accent-text);
  }

  .n {
    font-weight: 500;
    color: var(--text-muted);
  }

  .bx-chip[aria-pressed='true'] .n {
    color: inherit;
    opacity: 0.75;
  }

  .open-sheet {
    min-height: 2.25rem;
  }

  .open-sheet.bx-on {
    border: 1px solid var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .badge {
    min-width: 1.1rem;
    padding: 0 0.3rem;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font-size: 0.68rem;
    font-weight: 700;
    line-height: 1.1rem;
    text-align: center;
  }

  .picked {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    min-height: 2.25rem;
    padding: 0 0.65rem;
    border: 0;
    border-radius: 999px;
    background: var(--accent-subtle);
    color: var(--accent-text);
    font: inherit;
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
  }

  .status {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin: 0 0 0 auto;
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .status strong {
    color: var(--text);
  }

  .status .bx-link {
    font-size: 0.8rem;
  }

  .options {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .options li + li {
    border-top: 1px solid var(--border);
  }

  .options label {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    min-height: 2.75rem;
    font-size: 0.92rem;
    font-weight: 600;
    cursor: pointer;
  }

  .options label.off {
    opacity: 0.45;
    cursor: default;
  }

  .options input {
    width: 1.15rem;
    height: 1.15rem;
    accent-color: var(--accent);
  }

  .grow {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
