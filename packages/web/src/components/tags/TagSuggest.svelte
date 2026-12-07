<script lang="ts">
  /**
   * Suggests the tags you already use while a `#word` is being typed in a
   * title field. Attach it to the input; it draws a small list under it.
   *
   * Tab completes with the first suggestion; the arrow keys choose one and
   * Enter then takes it; Escape puts the list away. Until a suggestion is
   * chosen, Enter does what it always did in the field, so a new tag that
   * happens to start like an existing one is kept as typed.
   */
  import { tick } from 'svelte';
  import { allTags } from '../../lib/tag-actions';
  import { splitTitleTags, suggestTags, tagAtCaret } from '../../lib/tags';

  let {
    input,
    value = $bindable(),
  }: {
    input: HTMLInputElement | undefined;
    value: string;
  } = $props();

  const listId = `tag-suggest-${Math.random().toString(36).slice(2, 9)}`;

  let caret = $state(0);
  let focused = $state(false);
  let dismissed = $state(false);
  /** The suggestion an arrow key chose, by name: the list can change
   *  under it (a sync adds a tag), and the choice must stay the same tag. */
  let chosen = $state<string | null>(null);
  let position = $state({ top: 0, left: 0, width: 0 });

  const typing = $derived(focused && !dismissed ? tagAtCaret(value, caret) : null);
  const suggestions = $derived.by(() => {
    if (!typing) return [];
    // Tags already written elsewhere in the title aren't offered twice.
    const rest = value.slice(0, typing.start) + value.slice(typing.end);
    const found = suggestTags($allTags, typing.fragment, splitTitleTags(`x ${rest}`).tags);
    // Nothing to add when the only match is what's already typed.
    return found.length === 1 && found[0].tag === typing.fragment ? [] : found;
  });
  const open = $derived(suggestions.length > 0);
  /** Where the chosen tag is in the list now; -1 with nothing chosen. */
  const highlighted = $derived(chosen ? suggestions.findIndex((s) => s.tag === chosen) : -1);

  function place() {
    if (!input) return;
    const r = input.getBoundingClientRect();
    position = { top: r.bottom + 4, left: r.left, width: r.width };
  }

  function sync() {
    if (!input) return;
    caret = input.selectionStart ?? input.value.length;
    place();
  }

  // A different word being typed starts the choice over. Not on every key
  // release: letting go of an arrow key must not undo what it chose.
  const word = $derived(typing ? `${typing.start}:${typing.fragment}` : '');
  $effect(() => {
    void word;
    chosen = null;
  });

  async function accept(tag: string) {
    if (!typing || !input) return;
    const before = value.slice(0, typing.start);
    const after = value.slice(typing.end).replace(/^\s+/, '');
    const inserted = `#${tag} `;
    value = before + inserted + after;
    const at = before.length + inserted.length;
    await tick();
    input.focus();
    input.setSelectionRange(at, at);
    caret = at;
  }

  function onKeydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const n = suggestions.length;
      const next =
        highlighted < 0
          ? e.key === 'ArrowDown'
            ? 0
            : n - 1
          : (highlighted + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      chosen = suggestions[next].tag;
    } else if (e.key === 'Tab' || (e.key === 'Enter' && highlighted >= 0)) {
      // Before the field's own handling, which would save the title.
      e.preventDefault();
      e.stopPropagation();
      void accept(suggestions[Math.max(highlighted, 0)].tag);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      dismissed = true;
    }
  }

  $effect(() => {
    const el = input;
    if (!el) return;
    const onInput = () => {
      dismissed = false;
      sync();
    };
    const onFocus = () => {
      focused = true;
      sync();
    };
    // Deferred: removing a focused field from the page blurs it in the
    // middle of a render, where state must not change.
    const onBlur = () => {
      queueMicrotask(() => {
        focused = document.activeElement === el;
      });
    };
    focused = document.activeElement === el;
    // Capture, on the field itself: ahead of the field's own key handling.
    el.addEventListener('keydown', onKeydown, true);
    el.addEventListener('input', onInput);
    el.addEventListener('keyup', sync);
    el.addEventListener('click', sync);
    el.addEventListener('focus', onFocus);
    el.addEventListener('blur', onBlur);
    return () => {
      el.removeEventListener('keydown', onKeydown, true);
      el.removeEventListener('input', onInput);
      el.removeEventListener('keyup', sync);
      el.removeEventListener('click', sync);
      el.removeEventListener('focus', onFocus);
      el.removeEventListener('blur', onBlur);
    };
  });

  // Say which field owns the list, and which option is highlighted.
  $effect(() => {
    const el = input;
    if (!el || !open) return;
    el.setAttribute('aria-controls', listId);
    if (highlighted >= 0) {
      el.setAttribute('aria-activedescendant', `${listId}-${highlighted}`);
    }
    return () => {
      el.removeAttribute('aria-controls');
      el.removeAttribute('aria-activedescendant');
    };
  });

  // The list is fixed to the field; if the page moves under it, put it away.
  $effect(() => {
    if (!open) return;
    // The field's own text scrolling as a long title is typed doesn't count.
    const close = (e: Event) => {
      if (e.target !== input) dismissed = true;
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  });
</script>

{#if open}
  <ul
    class="suggest"
    id={listId}
    role="listbox"
    aria-label="Tags"
    style="top: {position.top}px; left: {position.left}px; min-width: min({position.width}px, 14rem)"
  >
    {#each suggestions as s, i (s.tag)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        id="{listId}-{i}"
        role="option"
        aria-selected={i === highlighted}
        class:hi={i === highlighted}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => void accept(s.tag)}
      >
        <span>#{s.tag}</span><span class="n">{s.count}</span>
      </li>
    {/each}
    <li class="hint" role="presentation">Tab to complete</li>
  </ul>
{/if}

<style>
  .suggest {
    position: fixed;
    z-index: 260;
    max-width: calc(100vw - 16px);
    margin: 0;
    padding: 0.25rem;
    list-style: none;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    box-shadow: 0 12px 32px -8px var(--shadow);
    font-size: 0.86rem;
  }

  li {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.4rem 0.6rem;
    border-radius: 6px;
    cursor: pointer;
  }

  li.hi {
    background: var(--surface-tint-hover);
  }

  .n {
    color: var(--text-muted);
  }

  li.hint {
    color: var(--text-muted);
    font-size: 0.76rem;
    cursor: default;
  }

  @media (hover: none) {
    /* No Tab key to speak of: a tap takes a suggestion. */
    li.hint {
      display: none;
    }
  }

  @media (hover: none) {
    li {
      min-height: 2.75rem;
      align-items: center;
    }
  }
</style>
