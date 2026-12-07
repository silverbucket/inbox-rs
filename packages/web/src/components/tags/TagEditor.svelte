<script lang="ts">
  /**
   * The Tags row on an open card: the tags it has, each with a remove
   * button, and a field to add another. The field suggests the tags already
   * in use (most used first) through the browser's own list.
   */
  import { allTags } from '../../lib/tag-actions';
  import { normalizeTag } from '../../lib/tags';

  let {
    tags,
    onadd,
    onremove,
  }: {
    tags: readonly string[];
    /** One tag at a time: the owner applies each edit to the stored card. */
    onadd: (tag: string) => void;
    onremove: (tag: string) => void;
  } = $props();

  const listId = `tag-options-${Math.random().toString(36).slice(2, 9)}`;
  let draft = $state('');

  const options = $derived($allTags.filter((t) => !tags.includes(t.tag)));

  function add() {
    const tag = normalizeTag(draft);
    draft = '';
    if (!tag || tags.includes(tag)) return;
    onadd(tag);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
      if (!draft.trim()) {
        // Nothing typed: Enter and Space have nothing to add.
        if (e.key !== 'Enter') e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      add();
    } else if (e.key === 'Backspace' && !draft && tags.length) {
      onremove(tags[tags.length - 1]);
    }
  }
</script>

<div class="tag-editor">
  <span class="label" id="{listId}-label">Tags</span>
  <ul class="current" aria-labelledby="{listId}-label">
    {#each tags as tag (tag)}
      <li class="tag">
        #{tag}
        <button type="button" aria-label="Remove tag {tag}" title="Remove" onclick={() => onremove(tag)}>
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>
        </button>
      </li>
    {/each}
  </ul>
  <input
    type="text"
    class="add"
    list={listId}
    bind:value={draft}
    placeholder={tags.length ? 'Add another…' : 'Add a tag…'}
    aria-label="Add a tag"
    autocapitalize="none"
    autocomplete="off"
    spellcheck="false"
    {onkeydown}
    onchange={add}
  />
  <datalist id={listId}>
    {#each options as option (option.tag)}
      <option value={option.tag}></option>
    {/each}
  </datalist>
</div>

<style>
  .tag-editor {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.82rem;
  }

  .label {
    font-size: 0.78rem;
    color: var(--text-muted);
  }

  .current {
    display: contents;
    list-style: none;
  }

  .tag {
    display: inline-flex;
    align-items: center;
    gap: 0.15rem;
    padding: 0.1rem 0.15rem 0.1rem 0.55rem;
    border-radius: 999px;
    background: var(--surface-tint);
    color: var(--text);
    font-weight: 600;
  }

  .tag button {
    display: grid;
    place-items: center;
    width: 1.35rem;
    height: 1.35rem;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
  }

  .tag button:hover {
    background: var(--surface-tint-hover);
    color: var(--text);
  }

  .add {
    flex: 1;
    min-width: 7rem;
    padding: 0.3rem 0.5rem;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text);
    font: inherit;
    /* >= 1rem keeps iOS Safari from zooming on focus. */
    font-size: 1rem;
  }

  .add:hover {
    border-color: var(--border);
  }

  .add:focus {
    outline: none;
    border-color: var(--accent);
    background: var(--bg);
  }

  @media (hover: none) {
    .tag button {
      width: 2rem;
      height: 2rem;
    }

    .add {
      min-height: 2.5rem;
    }
  }
</style>
