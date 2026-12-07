<script lang="ts">
  /**
   * An item's tags as small ink-only chips. Tags have no colour of their
   * own: colour already means a collection (its dot) or a board column.
   *
   * With `onpick` each chip is a button (a board filters by it); without,
   * the chips are plain text.
   */
  let {
    tags,
    active = [],
    onpick = undefined,
  }: {
    tags: readonly string[];
    /** Tags to draw as switched on (the ones being filtered by). */
    active?: readonly string[];
    onpick?: (tag: string) => void;
  } = $props();
</script>

{#if tags.length}
  <span class="tags">
    {#each tags as tag (tag)}
      {#if onpick}
        <button
          type="button"
          class="tag"
          class:on={active.includes(tag)}
          aria-pressed={active.includes(tag)}
          title={active.includes(tag) ? `Stop filtering by #${tag}` : `Show only #${tag}`}
          onclick={(e) => {
            e.stopPropagation();
            onpick(tag);
          }}
        >#{tag}</button>
      {:else}
        <span class="tag" class:on={active.includes(tag)}>#{tag}</span>
      {/if}
    {/each}
  </span>
{/if}

<style>
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    min-width: 0;
  }

  .tag {
    max-width: 100%;
    padding: 0.05rem 0.45rem;
    border: 0;
    border-radius: 999px;
    background: var(--surface-tint);
    color: var(--text-muted);
    font: inherit;
    font-size: 0.72rem;
    font-weight: 600;
    line-height: 1.5;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  button.tag {
    cursor: pointer;
  }

  button.tag:hover {
    color: var(--text);
    background: var(--surface-tint-hover);
  }

  button.tag:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 1px;
  }

  .tag.on {
    background: var(--accent-subtle);
    color: var(--accent-text);
  }

  /* Fingers need more to aim at than a hairline chip. */
  @media (hover: none) {
    button.tag {
      min-height: 1.5rem;
      padding: 0.1rem 0.55rem;
    }
  }
</style>
