<script lang="ts">
  /** Test harness: a textarea with the suggestion row under it. */
  import type { TagCount } from '../../lib/tags';
  import TagSuggest from './TagSuggest.svelte';

  let {
    known,
    enabled = true,
    inline = true,
  }: { known: readonly TagCount[]; enabled?: boolean; inline?: boolean } =
    $props();

  let field = $state<HTMLTextAreaElement>();
  let value = $state('');
</script>

<textarea bind:this={field} bind:value aria-label="Text"></textarea>
<TagSuggest {inline} input={field} bind:value {known} {enabled} />
