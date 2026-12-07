<script lang="ts">
  /**
   * Every tag in use, with how many cards carry it. Rename one (renaming to
   * a tag that exists merges the two) or remove it from all its cards.
   * There is nothing to create here: a tag exists once a card has it.
   */
  import { autofocus } from '../../lib/actions';
  import { allTags, deleteTag, renameTag } from '../../lib/tag-actions';
  import { normalizeTag } from '../../lib/tags';
  import { showToast } from '../../lib/toast';

  let renaming = $state<{ tag: string; value: string } | null>(null);
  let removing = $state<string | null>(null);
  let busy = $state<string | null>(null);

  const cards = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`;

  const renameTarget = $derived(renaming ? normalizeTag(renaming.value) : '');
  /** The tag a rename would merge into, when its new name is already one. */
  const mergeInto = $derived(
    renaming && renameTarget !== renaming.tag
      ? $allTags.find((t) => t.tag === renameTarget)
      : undefined,
  );

  async function commitRename() {
    const r = renaming;
    const to = renameTarget;
    renaming = null;
    if (!r || !to || to === r.tag) return;
    const merging = $allTags.some((t) => t.tag === to);
    busy = r.tag;
    try {
      const changed = await renameTag(r.tag, to);
      showToast(
        merging
          ? `Merged #${r.tag} into #${to} on ${cards(changed)}`
          : `Renamed #${r.tag} to #${to} on ${cards(changed)}`,
      );
    } catch (error) {
      console.error('Failed to rename tag', error);
      showToast('Couldn’t rename that tag on every card. Try again.');
    } finally {
      busy = null;
    }
  }

  async function commitRemove(tag: string) {
    removing = null;
    busy = tag;
    try {
      const changed = await deleteTag(tag);
      showToast(`Removed #${tag} from ${cards(changed)}`);
    } catch (error) {
      console.error('Failed to remove tag', error);
      showToast('Couldn’t remove that tag from every card. Try again.');
    } finally {
      busy = null;
    }
  }
</script>

<div class="settings-section">
  {#if $allTags.length === 0}
    <p class="none">
      No tags yet. Type <strong>#word</strong> in a todo’s title, or use the Tags row on an open card.
    </p>
  {:else}
    <ul class="tag-list">
      {#each $allTags as { tag, count } (tag)}
        <li class="row">
          {#if renaming?.tag === tag}
            <form
              class="rename"
              onsubmit={(e) => {
                e.preventDefault();
                void commitRename();
              }}
            >
              <div class="rename-line">
                <span class="hash" aria-hidden="true">#</span>
                <input
                  use:autofocus
                  class="field"
                  aria-label="New name for #{tag}"
                  autocapitalize="none"
                  autocomplete="off"
                  spellcheck="false"
                  bind:value={renaming.value}
                  onkeydown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      renaming = null;
                    }
                  }}
                />
                <button type="submit" class="btn primary" disabled={!renameTarget || renameTarget === tag}>
                  {mergeInto ? 'Merge' : 'Save'}
                </button>
                <button type="button" class="btn" onclick={() => (renaming = null)}>Cancel</button>
              </div>
              {#if mergeInto}
                <p class="row-desc">
                  #{mergeInto.tag} already exists on {cards(mergeInto.count)}. The two become one tag.
                </p>
              {/if}
            </form>
          {:else if removing === tag}
            <div class="row-main">
              <div class="row-label">Remove #{tag} from {cards(count)}?</div>
              <div class="row-desc">The cards themselves stay.</div>
            </div>
            <div class="row-ctl">
              <button type="button" class="btn danger" onclick={() => void commitRemove(tag)}>Remove</button>
              <button type="button" class="btn" onclick={() => (removing = null)}>Cancel</button>
            </div>
          {:else}
            <div class="row-main">
              <div class="row-label">#{tag}</div>
              <div class="row-desc">{busy === tag ? 'Updating…' : cards(count)}</div>
            </div>
            <div class="row-ctl">
              <button type="button" class="btn" disabled={busy !== null} aria-label="Rename #{tag}" onclick={() => { removing = null; renaming = { tag, value: tag }; }}>Rename</button>
              <button type="button" class="btn danger" disabled={busy !== null} aria-label="Remove #{tag}" onclick={() => { renaming = null; removing = tag; }}>Remove</button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .none {
    margin: 0;
    padding: 0.4rem 0 0.2rem;
    font-size: 0.88rem;
    color: var(--text-muted);
  }

  .tag-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .row-label {
    overflow-wrap: anywhere;
  }

  .rename {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .rename-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .rename-line .field {
    flex: 1;
    min-width: 8rem;
    width: auto;
  }

  .hash {
    font-weight: 700;
    color: var(--text-muted);
  }
</style>
