<script lang="ts">
  /**
   * The tags already in use, offered under the popup's Tags field so a tag
   * is picked rather than retyped (and `#gardn` does not end up next to
   * `#garden`). Before a name is started it shows the most used tags; while
   * one is typed, the tags that start with it. A click puts the tag in the
   * field and hands the caret back.
   *
   * The browser extension's popup has a copy of this file: keep the two the same.
   */
  import {
    completeTagList,
    suggestForTagList,
    type TagCount,
  } from '@inbox-rs/rs-module/runtime';

  let {
    value = $bindable(''),
    known,
    field,
  }: {
    /** The Tags field's text. */
    value: string;
    known: readonly TagCount[];
    /** The Tags field, to return to after a click. */
    field: HTMLInputElement | undefined;
  } = $props();

  const offered = $derived(suggestForTagList(value, known));

  function take(tag: string) {
    value = completeTagList(value, tag);
    field?.focus();
  }
</script>

{#if offered.length}
  <div class="offers" role="group" aria-label="Tags in use">
    {#each offered as { tag } (tag)}
      <button type="button" onclick={() => take(tag)}>#{tag}</button>
    {/each}
  </div>
{/if}

<style>
  .offers {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    /* Belongs to the field above it, not to the next row of the form. */
    margin-top: -0.2rem;
  }

  button {
    border: 1px solid var(--border);
    border-radius: 999px;
    background: none;
    color: var(--text-muted);
    font: inherit;
    font-size: 0.78rem;
    line-height: 1.2;
    padding: 0.2rem 0.55rem;
    cursor: pointer;
  }

  button:hover,
  button:focus-visible {
    border-color: var(--accent);
    color: var(--text);
  }
</style>
