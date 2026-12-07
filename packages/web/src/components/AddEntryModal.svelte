<script lang="ts">
  import type { InboxItem, InboxItemType } from '@inbox-rs/rs-module';
  import {
    storeItem,
    moveItemToCollection,
    removeFile,
    sortedGroups,
    groupCollections,
  } from '../lib/stores';
  import {
    type BuildItemFn,
    initialDestination,
    shouldShowCollectionPicker,
    shouldSubmitAddEntryForm,
    shouldUseRecentDestination,
  } from '../lib/add-entry-modal';
  import { get } from 'svelte/store';
  import {
    collections,
    hiddenCollectionIds,
    keepTodoVisible,
    sessionPinGeneration,
  } from '../lib/stores';
  import { todoDestinationDefault } from '../lib/todo-destination';
  import { enrichBookmark, needsEnrichment } from '../lib/enrich';
  import {
    recordCollectionUse,
    type FilingSubject,
  } from '../lib/collection-suggest';
  import { formatScheduled, type PendingSchedule } from '../lib/schedule';
  import { applyPendingSchedule } from '../lib/schedule-sync';
  import { showToast } from '../lib/toast';
  import CollectionPicker from './CollectionPicker.svelte';
  import ScheduleSheet from './ScheduleSheet.svelte';
  import { applyPlan, type Plan, planLabel } from '../lib/plan';
  import { todayStart } from '../lib/now';
  import BookmarkForm from './add-entry/BookmarkForm.svelte';
  import NoteForm from './add-entry/NoteForm.svelte';
  import ImageForm from './add-entry/ImageForm.svelte';
  import AudioForm from './add-entry/AudioForm.svelte';
  import DocumentForm from './add-entry/DocumentForm.svelte';
  import EmailForm from './add-entry/EmailForm.svelte';
  import TodoForm from './add-entry/TodoForm.svelte';
  import TagEditor from './tags/TagEditor.svelte';
  import { cleanTags, itemTags, splitTitleTags, withTags } from '../lib/tags';

  let {
    type,
    editItem = undefined,
    collectionId = undefined,
    prefillTitle = '',
    prefillTags = [],
    prefillPlan = null,
    prefillFile = undefined,
    onclose,
    ondelete,
  }: {
    type: InboxItemType;
    editItem?: InboxItem;
    /** Where the add originated: a collection id targets it, `null` means the
        caller deliberately chose no collection, `undefined` means no context.
        See `initialDestination`. */
    collectionId?: string | null;
    prefillTitle?: string;
    /** Tags the new item starts with: typed where it was opened from, or
        the ones that list is filtered by. */
    prefillTags?: readonly string[];
    /** Soft plan picked before opening (Todos quick-add), applied on save. */
    prefillPlan?: Plan | null;
    prefillFile?: File;
    onclose: () => void;
    ondelete?: (item: InboxItem) => void;
  } = $props();

  const isEdit = !!editItem;
  // A todo title sent here from a quick-add brings its `#words` as tags,
  // as it would have had it been added there. The form has a Tags row, so
  // nothing typed in its own title field is read for tags.
  // svelte-ignore state_referenced_locally
  const prefill =
    type === 'todo' && !isEdit
      ? splitTitleTags(prefillTitle)
      : { title: prefillTitle, tags: [] };
  // svelte-ignore state_referenced_locally
  let tags = $state(
    cleanTags([
      ...(editItem ? itemTags(editItem) : []),
      ...prefillTags,
      ...prefill.tags,
    ]),
  );
  let saving = $state(false);
  let error = $state('');

  // Each per-type form sets these via $bindable. The shell stays unaware
  // of how the item is constructed — it just calls `buildItem` on Save and
  // reads `formCanSubmit` to gate the action button.
  let formCanSubmit = $state(false);
  let formBuildItem = $state<BuildItemFn | undefined>(undefined);
  // Live draft fields mirrored up from the per-type forms — they feed the
  // filing picker's content-match suggestions before the item exists.
  let draftTitle = $state('');
  let draftUrl = $state('');

  /**
   * The default destination for callers that gave no context. Todos only,
   * and the same rule as the Todos page composer (`todo-destination.ts`):
   * recency when the view is unfiltered, and never a collection the current
   * filter hides. The meta strip's Unfiled reset makes escaping it one click.
   * Refs deliberately opt out — capturing from the inbox should land in the
   * Inbox, not get whisked off to wherever you last filed something. Recency
   * still ranks the picker's suggestions, so the last target is one tap away.
   * Edit mode never shows the destination field, so it always starts unset.
   */
  function rememberedDestination(): string | undefined {
    if (!shouldUseRecentDestination(isEdit, type)) return undefined;
    return get(todoDestinationDefault);
  }

  let selectedCollectionId = $state<string | undefined>(
    initialDestination(collectionId, rememberedDestination()),
  );
  let collectionPickerOpen = $state(false);
  // A todo's default destination keeps following the Todos filter while
  // the modal is open (a synced filter change can hide it, or bring the
  // only visible collection into view): same rule as the quick-add
  // composer. Only the unpicked default moves — a destination the user
  // picked here, or the opener fixed (`collectionId` given), is kept.
  let pickedExplicitly = false;
  $effect(() => {
    if (pickedExplicitly || isEdit || type !== 'todo') return;
    if (collectionId !== undefined) return;
    selectedCollectionId = $todoDestinationDefault;
  });
  // For refs, `undefined` means Inbox. For todos, `undefined` means unfiled:
  // no collectionId is written, and the todo stays available to organize
  // later without creating any synthetic group or collection.
  const isTodoType = $derived(type === 'todo');
  const noCollectionLabel = 'Inbox';

  // `undefined` is the non-collection sentinel: Inbox for refs, unfiled for
  // todos. Resolved to display parts so the trigger chip can mirror the card
  // view's location styling (colored dot + group-colored prefix).
  const selectedLocation = $derived.by(() => {
    if (selectedCollectionId !== undefined) {
      for (const group of $sortedGroups) {
        const cols = $groupCollections[group.id] ?? [];
        const found = cols.find((c) => c.id === selectedCollectionId);
        if (found) {
          return {
            name: found.name,
            color: found.color || '#6366f1',
            groupName: group.name,
            groupColor: group.color || 'var(--accent)',
          };
        }
      }
    }
    return {
      name: isTodoType ? 'Unfiled' : noCollectionLabel,
      color: '#9ca3af',
      groupName: undefined,
      groupColor: undefined,
    };
  });

  // Whether the user has any real grouped collections at all. Todo capture
  // hides the picker entirely when this is false so an empty account can still
  // jot things down immediately.
  const hasAnyCollection = $derived.by(() => {
    for (const group of $sortedGroups) {
      if (($groupCollections[group.id] ?? []).length > 0) return true;
    }
    return false;
  });

  const showCollectionPicker = $derived(
    shouldShowCollectionPicker(isEdit, type, hasAnyCollection),
  );

  const addLabels: Record<InboxItemType, string> = {
    bookmark: 'Add Bookmark',
    note: 'Add Note',
    image: 'Add Image',
    audio: 'Add Audio',
    video: 'Add Video',
    document: 'Add File',
    todo: 'Add Todo',
    email: 'Add Email',
  };

  const editLabels: Record<InboxItemType, string> = {
    bookmark: 'Edit Bookmark',
    note: 'Edit Note',
    image: 'Edit Image',
    audio: 'Edit Audio',
    video: 'Edit Video',
    document: 'Edit File',
    todo: 'Edit Todo',
    email: 'Edit Email',
  };

  function selectCollection(id: string | undefined) {
    selectedCollectionId = id;
    pickedExplicitly = true;
    collectionPickerOpen = false;
  }

  // ── Optional capture-time schedule ("When?" chip → ScheduleSheet in pick
  // mode). New items only: editing a schedule lives in the card view's
  // sheet, and edits preserve existing schedule fields via build-item.
  let pendingSchedule = $state<PendingSchedule | null>(null);
  // …or, for todos, a soft plan ("next week"). Mutually exclusive.
  // svelte-ignore state_referenced_locally
  let pendingPlan = $state<Plan | null>(prefillPlan);
  let scheduleSheetOpen = $state(false);

  const whenLabel = $derived(
    pendingSchedule
      ? formatScheduled({
          startsAt: pendingSchedule.start.toISOString(),
          endsAt: pendingSchedule.end?.toISOString(),
          allDay: pendingSchedule.allDay,
        })
      : pendingPlan && isTodoType
        ? planLabel(pendingPlan, new Date($todayStart))
        : 'When?',
  );

  function handleSchedulePick(schedule: PendingSchedule | null) {
    pendingSchedule = schedule;
    if (schedule) pendingPlan = null;
    scheduleSheetOpen = false;
  }

  function handlePlanPick(plan: Plan | null) {
    pendingPlan = plan;
    if (plan) pendingSchedule = null;
    scheduleSheetOpen = false;
  }

  /**
   * What the CollectionPicker files. The item doesn't exist yet, so this is
   * a lightweight subject built from the live draft fields — the typed
   * title/URL feed name- and site-match suggestions; with nothing typed yet
   * they degrade gracefully to recency. `collectionId` reflects the pending
   * selection so the picker excludes it from the list and offers the
   * Inbox/Unfiled row to clear it.
   */
  const pickerSubject = $derived<FilingSubject>({
    id: editItem?.id,
    title: draftTitle,
    url: draftUrl || undefined,
    collectionId: selectedCollectionId,
    isTodo: isTodoType,
  });

  async function handleSubmit() {
    if (!formBuildItem || !formCanSubmit) return;
    saving = true;
    error = '';
    // Capture the destination the user saw at Save: every step below must
    // agree on one collection even if the filter changes mid-write.
    const destination = selectedCollectionId;
    const pinWanted =
      isTodoType && !isEdit && !!destination && $hiddenCollectionIds.has(destination);
    const pinGeneration = $sessionPinGeneration;
    try {
      const id = isEdit ? (editItem?.id ?? crypto.randomUUID()) : crypto.randomUUID();
      const createdAt = isEdit
        ? (editItem?.createdAt ?? new Date().toISOString())
        : new Date().toISOString();
      const result = await formBuildItem({ id, createdAt, isEdit, editItem });
      if (!result) return;
      const { fileData, thumbData, removePaths } = result;
      const item = withTags(result.item, tags);

      // Preserve todo fields when editing non-todo types (converted items).
      // For actual todo types, the form's completed checkbox is the source
      // of truth and already wrote whatever it needs.
      if (isEdit && type !== 'todo') {
        if (editItem?.isTodo) item.isTodo = true;
        if (editItem?.completed) item.completed = editItem?.completed;
        if (editItem?.completedAt) item.completedAt = editItem?.completedAt;
      }

      // Picker → storage shape:
      //   undefined + ref         → Inbox (default; no flag, no collectionId)
      //   undefined + todo        → unfiled todo (no collectionId, no fake
      //                              collection/group written)
      //   real id                 → stored pre-filed; moveItemToCollection
      //                              then only registers it in itemIds (a
      //                              second item write would race the
      //                              first and could 412 — see the helper)
      // The local `item` stays unfiled so the schedule fallback below cannot
      // write a collection back that vanished during the store.
      // A soft plan rides along on the first write (todos, new items only).
      const planned =
        pendingPlan && !isEdit && isTodoType ? applyPlan(item, pendingPlan) : item;
      await storeItem(
        destination && !isEdit && $collections[destination]
          ? { ...planned, collectionId: destination }
          : planned,
        fileData,
        thumbData,
      );
      // From here the item exists. A follow-up failure (filing, schedule)
      // must NOT bounce back into the outer catch: that leaves the modal
      // open, and pressing Save again re-runs the whole submit with a fresh
      // crypto.randomUUID() — storing a duplicate. Report the partial
      // failure and close; the item itself is safe.
      try {
        // Clean up files this edit orphaned (e.g. a previous thumbnail that
        // the replacement image no longer produces).
        if (removePaths) {
          for (const path of removePaths) await removeFile(path);
        }
        if (destination && !isEdit) {
          // A todo filed on purpose into a collection the Todos filter
          // hides stays listed there for the session (same as the quick-add
          // composer) instead of vanishing on Save. Pinned before the move
          // so the row never blinks out; skipped if the pins were reset
          // while the item was being stored (filter changed, Todos page
          // left or re-entered) — the list is already on new terms, and a
          // late pin must not leak into them.
          if (pinWanted && $sessionPinGeneration === pinGeneration) {
            keepTodoVisible(item.id);
          }
          await moveItemToCollection(item.id, destination);
          // Feed the recency signal so the next capture defaults here and
          // the picker's Suggested block stays honest.
          recordCollectionUse(destination);
        }
        if (pendingSchedule && !isEdit) {
          // Apply after the move so the stored item keeps its collectionId.
          // Posts to the picked calendar best-effort — see applyPendingSchedule.
          // Keep collectionId only if the move actually filed it: the
          // collection may have been deleted mid-write, and the move then
          // no-ops.
          const filedInto =
            destination && $collections[destination] ? destination : undefined;
          await applyPendingSchedule(
            filedInto ? { ...item, collectionId: filedInto } : item,
            pendingSchedule,
          );
        }
      } catch (postSaveError) {
        console.error('Post-save step failed:', postSaveError);
        showToast('Saved — but filing or scheduling failed. Open the item to finish up.');
      }
      // Fill blank bookmark fields (title, description, preview image) from
      // the page's metadata in the background. New items only — an edit is
      // the user deliberately setting fields, and the view card offers a
      // manual fetch for older bookmarks.
      if (!isEdit && item.type === 'bookmark' && needsEnrichment(item)) {
        void enrichBookmark(item).catch(() => {});
      }
      onclose();
    } catch (e) {
      console.error('Save failed:', e);
      error =
        e instanceof Error
          ? e.message
          : typeof e === 'string'
            ? e
            : String(e) || 'Failed to save';
    } finally {
      saving = false;
    }
  }
</script>

<!--
  Window-level Escape handler — closes the modal so the user can dismiss it
  from anywhere (including textareas and rich editors that might otherwise
  swallow keys). When the collection picker is open, ESC closes the picker
  first instead of dropping the user out of the whole modal — matches what
  users expect from layered overlays elsewhere in the app.
-->
<svelte:window
  onkeydown={(e) => {
    if (e.key !== 'Escape') return;
    if (collectionPickerOpen) {
      collectionPickerOpen = false;
      return;
    }
    // The schedule sheet closes itself via its own Escape listener.
    if (scheduleSheetOpen) return;
    onclose();
  }}
/>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="overlay" onclick={onclose}>
  <div
    class="modal"
    class:modal-note={type === 'note' || type === 'todo'}
    role="dialog"
    aria-modal="true"
    aria-labelledby="modal-title"
    onclick={(e) => e.stopPropagation()}
  >
    <h2 class="modal-title" id="modal-title">
      {isEdit ? editLabels[type] : addLabels[type]}
    </h2>

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="form"
      onkeydown={(e) => {
        if (shouldSubmitAddEntryForm(e.key, e.target, formCanSubmit && !saving)) {
          e.preventDefault();
          handleSubmit();
        }
      }}
    >
      {#if type === 'bookmark'}
        <BookmarkForm
          {editItem}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
          bind:draftUrl
        />
      {:else if type === 'note'}
        <NoteForm
          {editItem}
          {prefillTitle}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
        />
      {:else if type === 'image'}
        <ImageForm
          {editItem}
          {prefillFile}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
        />
      {:else if type === 'audio'}
        <AudioForm
          {editItem}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
        />
      {:else if type === 'document'}
        <DocumentForm
          {editItem}
          {prefillFile}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
        />
      {:else if type === 'email'}
        <EmailForm
          {editItem}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
        />
      {:else if type === 'todo'}
        <TodoForm
          {editItem}
          prefillTitle={prefill.title}
          bind:canSubmit={formCanSubmit}
          bind:buildItem={formBuildItem}
          bind:draftTitle
        />
      {/if}

      <TagEditor
        {tags}
        onadd={(tag) => (tags = [...tags, tag])}
        onremove={(tag) => (tags = tags.filter((t) => t !== tag))}
      />

      {#if showCollectionPicker}
        <!-- Mirrors the card view's filing zone exactly: meta-strip location
             row + full-width filing primary. A new item's location is
             Inbox/Unfiled until saved, so the same language applies. -->
        <div class="meta-strip">
          <span class="meta-item">
            <span
              class="loc-dot"
              style="background: {selectedLocation.color}"
              aria-hidden="true"
            ></span>
            {#if selectedLocation.groupName}
              <span class="meta-group" style="color: {selectedLocation.groupColor}"
                >{selectedLocation.groupName}</span
              >
              <span aria-hidden="true">·</span>
            {/if}
            {selectedLocation.name}
          </span>
          {#if selectedCollectionId !== undefined}
            <button
              type="button"
              class="btn-reset"
              onclick={() => selectCollection(undefined)}
            >
              <svg
                aria-hidden="true"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polyline points="1 4 1 10 7 10"></polyline>
                <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path>
              </svg>
              {isTodoType ? 'Unfiled' : 'Inbox'}
            </button>
          {/if}
        </div>
        <button
          type="button"
          class="btn-file"
          onclick={() => (collectionPickerOpen = true)}
          aria-haspopup="dialog"
          aria-expanded={collectionPickerOpen}
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
            ></path>
          </svg>
          {selectedCollectionId ? 'Move to collection…' : 'File into collection…'}
        </button>
      {/if}

      {#if !isEdit}
        <!-- Capture-time schedule: optional, one chip. Untouched it does
             nothing — scheduling never adds friction to plain capture. -->
        <div class="schedule-row">
          <button
            type="button"
            class="btn-when"
            class:has-time={!!pendingSchedule || (!!pendingPlan && isTodoType)}
            aria-label={pendingSchedule
              ? `Scheduled ${whenLabel} — change time`
              : pendingPlan && isTodoType
                ? `Planned for ${whenLabel} — change`
                : 'Set a time'}
            aria-haspopup="dialog"
            aria-expanded={scheduleSheetOpen}
            onclick={() => (scheduleSheetOpen = true)}
          >
            <svg
              aria-hidden="true"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <rect x="3" y="4" width="18" height="18" rx="2"></rect>
              <line x1="16" y1="2" x2="16" y2="6"></line>
              <line x1="8" y1="2" x2="8" y2="6"></line>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>
            {whenLabel}
          </button>
          {#if pendingSchedule || (pendingPlan && isTodoType)}
            <button
              type="button"
              class="btn-when-clear"
              aria-label={pendingSchedule ? 'Clear time' : 'Clear plan'}
              onclick={() => {
                pendingSchedule = null;
                pendingPlan = null;
              }}
            >
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          {/if}
        </div>
      {/if}

      {#if error}
        <p class="error">{error}</p>
      {/if}

      <div class="actions">
        {#if isEdit && ondelete && editItem}
          <button
            type="button"
            class="btn-delete-item"
            disabled={saving}
            onclick={() => editItem && ondelete?.(editItem)}
          >
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <polyline points="3 6 5 6 21 6"></polyline>
              <path
                d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
              ></path>
            </svg>
            Delete
          </button>
        {/if}
        <button type="button" class="btn-cancel" onclick={onclose}>Cancel</button>
        <button
          type="button"
          class="btn-save"
          disabled={!formCanSubmit || saving}
          onclick={handleSubmit}
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </div>

    {#if collectionPickerOpen}
      <CollectionPicker
        item={pickerSubject}
        mode={isTodoType ? 'todo' : 'move'}
        hiddenCollectionIds={isTodoType ? $hiddenCollectionIds : undefined}
        onpick={selectCollection}
        onclose={() => (collectionPickerOpen = false)}
      />
    {/if}

    {#if scheduleSheetOpen}
      <ScheduleSheet
        subject={{ title: draftTitle, isTodo: isTodoType }}
        initial={pendingSchedule}
        initialPlan={pendingPlan}
        onpick={handleSchedulePick}
        onplanpick={handlePlanPick}
        onclose={() => (scheduleSheetOpen = false)}
      />
    {/if}
  </div>
</div>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 200;
    background: var(--overlay);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 3rem 1rem;
  }

  .modal {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    width: 100%;
    max-width: 480px;
    padding: 1.5rem;
    margin-left: auto;
    margin-right: auto;
  }

  @media (max-width: 600px), (display-mode: standalone) {
    .overlay {
      padding: env(safe-area-inset-top) env(safe-area-inset-right)
        env(safe-area-inset-bottom) env(safe-area-inset-left);
      background: var(--bg);
    }

    .modal {
      max-width: none;
      min-height: 100%;
      border: none;
      border-radius: 0;
    }
  }

  .modal-note {
    max-width: 720px;
    height: 85vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-note .form {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }

  .modal-title {
    font-size: 1.1rem;
    font-weight: 600;
    margin-bottom: 1rem;
  }

  /*
   * Form-field styles. Per-type form components render `.field` / `.info-note`
   * / `.error` / etc. into the modal's DOM. Because Svelte CSS is scoped per
   * component, a child component's plain `.field` selector wouldn't match
   * styles defined here unless we mark them `:global`. They're scoped under
   * `.form` so the leak stays bounded to this modal's children.
   */
  .form :global(.field) {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    margin-bottom: 0.75rem;
  }

  .form :global(.field span) {
    font-size: 0.8rem;
    color: var(--text-muted);
    font-weight: 500;
  }

  .form :global(.checkbox-field) {
    flex-direction: row;
    align-items: center;
    gap: 0.5rem;
  }

  .form :global(.checkbox-field input[type='checkbox']) {
    accent-color: var(--accent);
  }

  .form :global(input[type='text']),
  .form :global(input[type='url']),
  .form :global(textarea) {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.5rem 0.75rem;
    /* Keep at >=1rem to avoid iOS Safari focus-zoom on touch devices. */
    font-size: 1rem;
    color: var(--text);
    font-family: inherit;
    resize: vertical;
  }

  .form :global(input[type='text']:focus),
  .form :global(input[type='url']:focus),
  .form :global(textarea:focus) {
    outline: none;
    border-color: var(--accent);
  }

  .form :global(input[type='file']) {
    /* Keep at >=1rem for consistency with the other form controls. iOS doesn't
       zoom on file inputs specifically, but the floor applies repo-wide. */
    font-size: 1rem;
    color: var(--text-muted);
  }

  /* Name of a file pre-attached from the capture bar (the native input can't
     reflect a programmatically-set file). */
  .form :global(.picked) {
    font-size: 0.82rem;
    color: var(--accent-text);
    font-weight: 500;
    word-break: break-all;
  }

  .form :global(.auto-expand) {
    resize: vertical;
    min-height: 4.5em;
    max-height: 50vh;
    overflow-y: auto;
    field-sizing: content;
  }

  .form :global(.code-input) {
    font-family: 'SF Mono', 'Fira Code', 'Fira Mono', 'Roboto Mono', monospace;
    /* `.code-input` is applied to a <textarea>; keep >=1rem to avoid iOS
       Safari focus-zoom on touch devices. */
    font-size: 1rem;
    line-height: 1.5;
    tab-size: 2;
  }

  .form :global(.editor-loading) {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 14rem;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    font-size: 0.85rem;
  }

  .form :global(.preview-wrap) {
    flex: 1;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.75rem;
    overflow-y: auto;
    min-height: 0;
  }

  .form :global(.preview-empty) {
    color: var(--text-muted);
    font-style: italic;
    font-size: 0.85rem;
  }

  .form :global(.info-note) {
    font-size: 0.8rem;
    color: var(--text-muted);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.5rem 0.75rem;
    margin: 0 0 0.75rem;
    line-height: 1.5;
  }

  .form :global(.error) {
    color: var(--danger-text);
    font-size: 0.8rem;
    margin: 0;
  }

  .form :global(.recorder) {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  .form :global(.recorder audio) {
    flex: 1;
    height: 36px;
  }

  .form :global(.rec-indicator) {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #ef4444;
    animation: pulse 1s ease-in-out infinite;
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.3;
    }
  }

  .form :global(.rec-timer) {
    font-size: 1rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }

  .form :global(.rec-btn) {
    background: none;
    border: 1px solid var(--border);
    color: var(--text);
    padding: 0.35rem 0.75rem;
    border-radius: var(--radius-sm);
    font-size: 0.8rem;
    cursor: pointer;
    transition: border-color 0.15s;
  }

  .form :global(.rec-btn:hover) {
    border-color: var(--accent);
  }

  .form :global(.rec-start) {
    border-color: var(--accent);
    color: var(--accent-text);
  }

  .form :global(.rec-stop) {
    border-color: var(--danger-text);
    color: var(--danger-text);
  }

  .form :global(.rec-discard) {
    font-size: 0.75rem;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .form :global(.transcript-status) {
    font-size: 0.8rem;
    color: var(--text-muted);
    margin: 0;
    font-style: italic;
  }

  .form :global(.transcript) {
    font-size: 0.85rem;
    color: var(--text-muted);
    line-height: 1.5;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.5rem 0.75rem;
    white-space: pre-wrap;
    margin: 0;
  }

  .form :global(.field-header) {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .form :global(.editor-tabs) {
    display: flex;
    gap: 0.25rem;
  }

  .form :global(.tab) {
    background: none;
    border: 1px solid var(--border);
    color: var(--text-muted);
    padding: 0.15rem 0.5rem;
    border-radius: var(--radius-sm);
    font-size: 0.7rem;
    cursor: pointer;
    transition: color 0.15s, border-color 0.15s;
  }

  .form :global(.tab:hover) {
    color: var(--text);
    border-color: var(--text-muted);
  }

  .form :global(.tab.active) {
    color: var(--accent-text);
    border-color: var(--accent);
  }

  .form :global(.note-editor-field) {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .form :global(.markdown-body) {
    font-size: 0.9rem;
    color: var(--text);
    line-height: 1.6;
    word-break: break-word;
  }

  .form :global(.markdown-body h1) {
    font-size: 1.3rem;
    font-weight: 600;
    margin: 0.75rem 0 0.4rem;
  }
  .form :global(.markdown-body h2) {
    font-size: 1.15rem;
    font-weight: 600;
    margin: 0.6rem 0 0.35rem;
  }
  .form :global(.markdown-body h3) {
    font-size: 1.05rem;
    font-weight: 600;
    margin: 0.5rem 0 0.3rem;
  }
  .form :global(.markdown-body p) {
    margin: 0 0 0.5rem;
  }
  .form :global(.markdown-body p:last-child) {
    margin-bottom: 0;
  }
  .form :global(.markdown-body ul),
  .form :global(.markdown-body ol) {
    padding-left: 1.5rem;
    margin: 0 0 0.5rem;
  }
  .form :global(.markdown-body ul) {
    list-style: disc;
  }
  .form :global(.markdown-body ol) {
    list-style: decimal;
  }
  .form :global(.markdown-body li) {
    margin-bottom: 0.15rem;
  }
  .form :global(.markdown-body blockquote) {
    border-left: 3px solid var(--accent);
    padding-left: 0.75rem;
    margin: 0 0 0.5rem;
    color: var(--text-muted);
  }
  .form :global(.markdown-body a) {
    color: var(--accent-text);
    text-decoration: none;
  }
  .form :global(.markdown-body a:hover) {
    text-decoration: underline;
  }
  .form :global(.markdown-body code) {
    font-family: 'SF Mono', 'Fira Code', 'Fira Mono', 'Roboto Mono', monospace;
    background: rgba(255, 255, 255, 0.06);
    padding: 0.1rem 0.3rem;
    border-radius: 3px;
    font-size: 0.82rem;
  }
  .form :global(.markdown-body pre) {
    background: #0d1117;
    border-radius: var(--radius-sm);
    padding: 0.75rem;
    margin: 0 0 0.5rem;
    overflow-x: auto;
  }
  .form :global(.markdown-body pre code) {
    background: none;
    padding: 0;
    font-size: 0.8rem;
    line-height: 1.5;
    color: #e6edf3;
  }
  .form :global(.markdown-body hr) {
    border: none;
    border-top: 1px solid var(--border);
    margin: 0.75rem 0;
  }
  .form :global(.markdown-body strong) {
    font-weight: 600;
  }
  .form :global(.markdown-body em) {
    font-style: italic;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 1rem;
  }

  .btn-delete-item {
    margin-right: auto;
    background: none;
    border: 1px solid var(--border);
    color: var(--danger-text);
    padding: 0.45rem 0.75rem;
    border-radius: var(--radius-sm);
    font-size: 0.8rem;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    transition: background 0.15s, border-color 0.15s;
  }

  .btn-delete-item:hover {
    background: color-mix(in srgb, var(--danger) 10%, transparent 90%);
    border-color: var(--danger-text);
  }

  .btn-delete-item:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .btn-cancel {
    background: none;
    border: 1px solid var(--border);
    color: var(--text-muted);
    padding: 0.45rem 1rem;
    border-radius: var(--radius-sm);
    font-size: 0.85rem;
    cursor: pointer;
  }

  .btn-cancel:hover {
    border-color: var(--text-muted);
  }

  .btn-save {
    background: var(--accent);
    border: none;
    color: white;
    padding: 0.45rem 1rem;
    border-radius: var(--radius-sm);
    font-size: 0.85rem;
    font-weight: 500;
    cursor: pointer;
    transition: opacity 0.15s;
  }

  .btn-save:hover {
    opacity: 0.9;
  }

  .btn-save:disabled {
    opacity: 0.4;
    cursor: default;
  }

  /* Filing zone — same visual language as ViewCardModal's meta strip +
     filing primary, so filing looks identical whether the item exists yet
     or not. */
  .meta-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.9rem;
    margin-top: 0.25rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border);
    font-size: 0.78rem;
    color: var(--text-muted);
  }

  /* One-click escape from the remembered destination. */
  .btn-reset {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    background: none;
    border: none;
    color: var(--text-muted);
    font-size: 0.75rem;
    font-family: inherit;
    padding: 0.15rem 0.4rem;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: color 0.15s, background 0.15s;
  }

  .btn-reset:hover {
    color: var(--text);
    background: var(--surface-tint);
  }

  .meta-item {
    display: flex;
    align-items: center;
    gap: 0.35rem;
  }

  .loc-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .meta-group {
    font-weight: 600;
  }

  /* Capture-time schedule chip row, under the filing zone. */
  .schedule-row {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    margin-top: 0.6rem;
  }

  .btn-when {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: none;
    color: var(--text-muted);
    padding: 0.28rem 0.75rem;
    font-size: 0.78rem;
    font-family: inherit;
    cursor: pointer;
    transition: border-color 0.15s, color 0.15s, background 0.15s;
  }

  .btn-when:hover {
    border-color: var(--accent);
    color: var(--text);
  }

  .btn-when.has-time {
    border-color: var(--accent-subtle-strong);
    background: var(--accent-subtler);
    color: var(--accent-text);
  }

  .btn-when-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: none;
    border-radius: 50%;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
    transition: color 0.15s, background 0.15s;
  }

  .btn-when-clear:hover {
    color: var(--danger-text);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }

  .btn-file {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    width: 100%;
    margin-top: 0.85rem;
    background: var(--accent);
    border: none;
    color: white;
    padding: 0.6rem 1rem;
    border-radius: var(--radius-sm);
    font-size: 0.9rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    transition: opacity 0.15s;
  }

  .btn-file:hover {
    opacity: 0.9;
  }
</style>
