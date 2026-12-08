<script lang="ts">
  import type { InboxItem } from '@inbox-rs/rs-module';
  import { onDestroy, tick } from 'svelte';
  import type { ImageItem, NoteItem } from '@inbox-rs/rs-module';
  import { noteImageFor, noteToImage } from '../lib/build-item';
  import { clearCardDraft } from '../lib/card-draft';
  import { fillNewBookmark } from '../lib/article-copy';
  import { linkNoteUrl, noteToBookmark } from '../lib/enrich';
  import {
    collections,
    deleteItem,
    groups,
    moveItemToCollection,
    updateItem,
  } from '../lib/stores';
  import { recordCollectionUse } from '../lib/collection-suggest';
  import { showToast } from '../lib/toast';
  import { fileItem, setArchived } from '../lib/triage-actions';
  import ShareButton from './ShareButton.svelte';
  import { hasIncompletePreview, reportPreview } from '../lib/metadata-report';
  import CollectionPicker from './CollectionPicker.svelte';
  import DeleteConfirm from './DeleteConfirm.svelte';
  import ScheduleSheet from './ScheduleSheet.svelte';
  import { planLabel } from '../lib/plan';
  import { todayStart } from '../lib/now';
  import AddToCalendarSheet from './AddToCalendarSheet.svelte';
  import CalendarSection from './CalendarSection.svelte';
  import { cardCalendar } from '../lib/calendar-card';
  import { calendarAccounts } from '../lib/calendar-accounts';
  import { readOnlyReason } from '../lib/calendar-sync';
  import { formatScheduled, isOverdue } from '../lib/schedule';
  import BookmarkView from './view-card/BookmarkView.svelte';
  import ImageView from './view-card/ImageView.svelte';
  import AudioView from './view-card/AudioView.svelte';
  import DocumentView from './view-card/DocumentView.svelte';
  import CardInlineEditor, {
    type CardText,
    type SaveStatus,
    type TakenEdits,
  } from './CardInlineEditor.svelte';
  import NoteReader from './NoteReader.svelte';
  import TagEditor from './tags/TagEditor.svelte';
  import { changeItemTags } from '../lib/tag-actions';
  import { itemTags } from '../lib/tags';

  let {
    item,
    onclose: notifyClose,
  }: {
    item: InboxItem;
    onclose: () => void;
  } = $props();

  const TITLE_ID = 'view-modal-title';
  const reportItem = $derived(item.type === 'bookmark' && hasIncompletePreview(item) ? item : null);

  let showActions = $state(false);
  let actionsTrigger = $state<HTMLButtonElement>();
  let actionsMenu = $state<HTMLDivElement>();
  let showDelete = $state(false);
  let deleting = $state(false);
  let changingArchiveState = $state(false);

  // One CollectionPicker serves both flows: re-filing the card ('move') and
  // choosing where a converted todo lands ('todo').
  let showPicker = $state(false);
  let pickerMode = $state<'move' | 'todo'>('move');

  let showSchedule = $state(false);
  let showCalendarSheet = $state(false);

  let convertingTodo = $state(false);
  let convertingRef = $state(false);
  let convertingBookmark = $state(false);
  let imageDragOver = $state(false);
  let attachingImage = $state(false);
  let saveStatus = $state<SaveStatus>('saved');
  let flushEdits = $state<() => Promise<void>>(async () => {});
  let retrySave = $state<() => void>(() => {});
  let discardEdits = $state<() => void>(() => {});
  let takeEdits = $state<() => Promise<TakenEdits>>(async () => (card) => card);
  let closing = $state(false);
  let destroyed = false;
  onDestroy(() => { destroyed = true; });

  function close() {
    // Browser Back can remove this card while an edit is saving.
    if (!destroyed) notifyClose();
  }

  // Reading view: the card's text alone, filling the screen. It reads the
  // editor's live text, so a line typed a moment ago is already in it.
  let cardText = $state<CardText>({ title: '', body: '' });
  let showReader = $state(false);
  let readerTrigger = $state<HTMLButtonElement>();
  const canRead = $derived(cardText.body.trim().length > 0);

  async function closeReader() {
    showReader = false;
    await tick();
    readerTrigger?.focus();
  }

  // A bookmark's saved article opens in the same reading view. It is a
  // separate text from the card's own (the note written about the link).
  let articleText = $state<CardText | null>(null);
  let articleTrigger: HTMLElement | null = null;
  const reading = $derived(showReader || articleText !== null);

  function openArticle(text: CardText, trigger: HTMLElement | null) {
    // The article arrives after a load: if the card's own text was opened
    // meanwhile, it must not appear when that reading view closes.
    if (closing || showReader) return;
    closeActions();
    // The button that asked, not whatever has focus now: the person may
    // have tabbed on while the article loaded.
    articleTrigger = trigger;
    articleText = text;
  }

  async function closeArticle() {
    articleText = null;
    await tick();
    articleTrigger?.focus();
  }

  const saveLabel = $derived(
    saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'pending'
        ? 'Saved on this device'
        : saveStatus === 'error'
          ? 'Couldn’t sync · Retry'
          : saveStatus === 'restored'
            ? 'Draft restored'
            : 'Saved',
  );

  async function changeTags(change: (tags: string[]) => string[]) {
    try {
      // Text typed a moment ago is saved first, so the tag write (which
      // reads the stored card) can't be overtaken by an older copy of it.
      await prepareAction();
    } catch {
      return; // prepareAction already said why.
    }
    try {
      await changeItemTags(item.id, change);
    } catch (error) {
      console.error('Failed to save tags', error);
      showToast('Couldn’t save the tags');
    }
  }

  async function prepareAction() {
    try {
      await flushEdits();
    } catch {
      showToast('Changes are safe on this device, but could not sync');
      throw new Error('Pending card changes could not sync');
    }
  }

  async function requestClose() {
    if (closing) return;
    closing = true;
    try {
      await flushEdits();
    } catch {
      // The immediate local draft survives navigation and refresh, so closing
      // remains safe even when remoteStorage is temporarily unavailable.
    } finally {
      close();
    }
  }

  // Which calendar the card is on (or headed for) — drives the Calendar
  // section and the delete dialog's "also delete it from …" choice.
  const calendarInfo = $derived(cardCalendar(item, $collections, $calendarAccounts));
  // Read-only entries (repeating, attendees) can't be deleted from here, so
  // the dialog doesn't offer it and the entry is kept.
  const calendarLocked = $derived(!!item.calendarSync && !!readOnlyReason(item));
  const syncedCalendarName = $derived(
    item.calendarSync && item.eventUrl && calendarInfo?.connected && !calendarLocked
      ? calendarInfo.name
      : undefined,
  );
  let calendarPickerOpen = $state(false);

  async function handleDelete({ alsoCalendar }: { alsoCalendar: boolean }) {
    deleting = true;
    try {
      await flushEdits();
    } catch {
      // The save attempt has settled. Deletion must now win.
    }
    await deleteItem(item.id, item, {
      keepCalendarEntry: calendarLocked || (!!syncedCalendarName && !alsoCalendar),
    });
    // The card is gone; an edit that failed to flush must not be written
    // back by the editor's teardown.
    discardEdits();
    clearCardDraft(item.id, localStorage);
    showDelete = false;
    deleting = false;
    close();
  }

  async function toggleArchived() {
    if (changingArchiveState) return;
    const willArchive = !item.archived;
    changingArchiveState = true;
    try {
      await prepareAction();
      if (await setArchived(item, willArchive)) close();
    } catch (error) {
      console.error('Failed to change archive state', error);
      showToast('Could not change archive state');
    } finally {
      changingArchiveState = false;
    }
  }

  /**
   * A todo↔reference conversion changes the card's kind, so a posted
   * calendar entry no longer matches what the receipt claims (a VEVENT for
   * what is now a task, or vice versa) — and archive state belongs to the
   * calendar ownership that conversion breaks. Drop the receipt + archive
   * flags locally and keep the time, flipping its kind to match. The
   * calendar keeps its entry untouched: publishing is one-shot, inbox-rs
   * never updates or deletes there.
   */
  function detachCalendarOnConversion(
    updated: Record<string, unknown>,
    newKind: 'event' | 'task',
  ) {
    delete updated.eventUrl;
    delete updated.eventEtag;
    delete updated.archived;
    delete updated.archivedAt;
    delete updated.archiveReason;
    // A todo made from a cancelled event is a live task again.
    delete updated.cancelled;
    if (updated.startsAt) updated.scheduleKind = newKind;
  }

  /**
   * The card as an open todo, in `collectionId` or unfiled. Made from the
   * stored card at the moment of the write (see `convert`), so a change
   * still being written when the button was pressed is kept.
   */
  function asOpenTodo(card: InboxItem, collectionId: string | undefined): InboxItem {
    const { completedAt: _, ...rest } = card;
    // Cast to Record<string,unknown> for the structural mutation, then back
    // to InboxItem when we're done.
    const updated: Record<string, unknown> = {
      ...rest,
      isTodo: true,
      completed: false,
    };
    if (collectionId) updated.collectionId = collectionId;
    else delete updated.collectionId;
    detachCalendarOnConversion(updated, 'task');
    return updated as unknown as InboxItem;
  }

  /**
   * Rewrite the card inside its write queue. `change` gets the stored card,
   * not the copy this modal was handed: a tag, pin or schedule written a
   * moment ago may not have reached that copy yet, and storing it whole
   * would undo the change (#424). `held` stands in for a card the store no
   * longer has.
   */
  function convert<T extends InboxItem>(
    held: InboxItem,
    change: (card: InboxItem) => T | null,
    fileData?: ArrayBuffer,
    thumbData?: ArrayBuffer,
  ): Promise<T | null> {
    return updateItem(
      held.id,
      (stored) => change(stored ?? held),
      fileData,
      thumbData,
    );
  }

  /** Promote the current item to an unfiled todo. */
  async function convertToUnfiledTodo() {
    convertingTodo = true;
    const held = item;
    try {
      await prepareAction();
      await moveItemToCollection(held.id, undefined);
      // Unfiled: no collectionId, so the converted todo lands in Unfiled.
      await convert(held, (card) => asOpenTodo(card, undefined));
      showPicker = false;
      close();
    } catch (error) {
      console.error('Failed to convert to unfiled todo', error);
      showToast('Failed to convert to todo');
    } finally {
      convertingTodo = false;
    }
  }

  /** Promote the current item to a todo and file it into the chosen collection. */
  async function convertToTodoInCollection(collectionId: string) {
    convertingTodo = true;
    const held = item;
    try {
      await prepareAction();
      // Route the collection change through moveItemToCollection FIRST. The
      // helper reads the item's current collectionId from the store to know
      // which source collection's itemIds to scrub. If we stored the new
      // collectionId ourselves first, moveItemToCollection would see the
      // target collection as the source and never remove the item from the
      // original collection's itemIds — leaving stale membership behind that
      // later collection operations can trip over.
      await moveItemToCollection(held.id, collectionId);
      // Now flip the todo flags. This only touches the item doc — the
      // itemIds arrays are already reconciled by the move above.
      await convert(held, (card) => asOpenTodo(card, collectionId));
      recordCollectionUse(collectionId);
      showPicker = false;
      close();
    } catch (error) {
      console.error('Failed to convert to todo', error);
      showToast('Failed to convert to todo');
    } finally {
      convertingTodo = false;
    }
  }

  async function convertToReference() {
    convertingRef = true;
    const held = item;
    try {
      await prepareAction();
      await convert(held, (card) => {
        // Cast to Record<string,unknown> for the structural rewrite below —
        // we're deleting and re-typing fields, which the discriminated
        // InboxItem union actively prevents at the type level.
        const updated: Record<string, unknown> = { ...card };
        delete updated.isTodo;
        delete updated.completed;
        delete updated.completedAt;
        // type: 'todo' items require `completed` in the schema — convert to note
        if (updated.type === 'todo') {
          updated.type = 'note';
          if (!updated.body) updated.body = '';
        }
        detachCalendarOnConversion(updated, 'event');
        return updated as unknown as InboxItem;
      });
      close();
    } finally {
      convertingRef = false;
    }
  }

  async function convertNoteToBookmark() {
    if (!noteBookmarkUrl) return;
    convertingBookmark = true;
    const held = item;
    try {
      await prepareAction();
      // The link is read from the stored note when the write's turn comes:
      // it is the one just typed (saved by `prepareAction`), not the one
      // the card showed when the button was pressed. A card that is no
      // longer a link-only note by then is left as it is.
      const updated = await convert(held, (card) => {
        const url = card.type === 'note' ? linkNoteUrl(card) : null;
        return card.type === 'note' && url ? noteToBookmark(card, url) : null;
      });
      if (!updated) return;
      clearCardDraft(held.id, localStorage);
      // Its preview, then its article: it is a new bookmark.
      void fillNewBookmark(updated);
    } catch (error) {
      console.error('Failed to convert note to bookmark', error);
      showToast('Could not convert this note to a bookmark');
    } finally {
      convertingBookmark = false;
    }
  }

  // Dropping a picture onto a note makes it an image card that keeps the
  // note's text as its notes. Capture phase, so the visual editor never sees
  // the file (it can't hold one, and the browser would open it instead).
  const acceptsImageDrop = $derived(item.type === 'note');

  function handleImageDragOver(e: DragEvent) {
    if (!acceptsImageDrop || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    imageDragOver = true;
  }

  function handleImageDragLeave(e: DragEvent) {
    if ((e.currentTarget as Node).contains(e.relatedTarget as Node | null)) return;
    imageDragOver = false;
  }

  async function handleImageDrop(e: DragEvent) {
    imageDragOver = false;
    if (!acceptsImageDrop || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    const file = Array.from(e.dataTransfer.files).find((f) =>
      f.type.startsWith('image/'),
    );
    if (!file) {
      showToast('Only an image can be added to a note');
      return;
    }
    if (attachingImage) return;
    attachingImage = true;
    // One write: the note's unsaved edits ride along on the image instead of
    // being autosaved first (a second quick write to the path can be lost).
    let written = false;
    const held = item;
    try {
      const withEdits = await takeEdits();
      const current = withEdits(held);
      if (current.type !== 'note') return;
      // Reading the picture takes a while. What it makes is put onto the
      // stored note when the write's turn comes, with the edits on top, so
      // a tag or pin still being written when the picture was dropped (or
      // synced in while it was read) is kept (#424).
      const built = await noteToImage(current, file);
      if (!built) return;
      const picture = built.item as ImageItem;
      const image = await convert(held, (card) => {
        const note = withEdits(card);
        return note.type === 'note' ? noteImageFor(note as NoteItem, picture) : null;
      }, built.fileData, built.thumbData);
      if (!image) {
        // The card stopped being a note while the picture was read, so the
        // picture has nowhere to go. What was typed is still saved, onto
        // the card as it is now: the editor for its new type would not
        // pick these edits up again.
        await convert(held, withEdits);
        written = true;
        clearCardDraft(held.id, localStorage);
        showToast('This card is no longer a note, so the image was not added');
        return;
      }
      written = true;
      clearCardDraft(held.id, localStorage);
    } catch (error) {
      console.error('Failed to add image to note', error);
      showToast('Could not add the image to this note');
    } finally {
      if (!written) retrySave();
      attachingImage = false;
    }
  }

  const canMakeTodo = $derived(item.type !== 'todo' && !item.isTodo);
  const canMakeRef = $derived(item.isTodo || item.type === 'todo');
  const noteBookmarkUrl = $derived(linkNoteUrl(item));

  function openMovePicker() {
    pickerMode = 'move';
    showPicker = true;
  }

  function makeTodo() {
    // A filed card already has an explicit destination. Convert it in place
    // instead of asking the user to choose the same filing context again.
    if (item.collectionId) {
      void convertToTodoInCollection(item.collectionId);
      return;
    }
    pickerMode = 'todo';
    showPicker = true;
  }

  /** Route the picker's choice to the flow that opened it. */
  async function handlePick(collectionId: string | undefined) {
    if (pickerMode === 'todo') {
      // Conversion closes the picker + modal itself on success so a failure
      // can leave both open for a retry.
      if (collectionId) {
        await convertToTodoInCollection(collectionId);
      } else {
        await convertToUnfiledTodo();
      }
      return;
    }
    showPicker = false;
    // Close only once the move settles — a failure leaves the card open (with
    // a toast) so the user can retry, matching the todo-conversion branches.
    // The write is a local-first IndexedDB store, so the await is cheap.
    try {
      await prepareAction();
    } catch (e) {
      console.error('Move failed:', e);
      showToast('Move failed');
      return;
    }
    const target = collectionId ? $collections[collectionId] : undefined;
    if (collectionId && !target) {
      showToast('That collection is gone');
      return;
    }
    if (await fileItem(item, target)) close();
  }

  function formatDate(iso: string): string {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  const hasFile = $derived(
    'filePath' in item && !!(item as unknown as Record<string, unknown>).filePath,
  );

  // ── Meta strip ─────────────────────────────────────────────────────────

  const isTodoish = $derived(item.isTodo || item.type === 'todo');

  /** Current home resolved to display parts (name, dot color, parent group). */
  const location = $derived.by(() => {
    const col = item.collectionId ? $collections[item.collectionId] : undefined;
    if (!col) {
      return {
        label: isTodoish ? 'Unfiled' : 'Inbox',
        color: '#9ca3af',
        group: undefined,
      };
    }
    return {
      label: col.name,
      color: col.color || '#6366f1',
      group: col.groupId ? $groups[col.groupId] : undefined,
    };
  });

  const scheduledLabel = $derived(item.startsAt ? formatScheduled(item) : '');
  /** Soft plan ("Next week") on an open todo — see lib/plan.ts. */
  const plannedLabel = $derived(
    (item.isTodo || item.type === 'todo') && !item.completed
      ? planLabel(item, new Date($todayStart))
      : '',
  );
  const scheduleOverdue = $derived(isOverdue(item));

  const wordCount = $derived.by(() => {
    if (!('body' in item)) return 0;
    const body = (item as unknown as Record<string, unknown>).body;
    if (typeof body !== 'string') return 0;
    const trimmed = body.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  });

  /** "Open · 3d" for pending todos, "Done" once completed. */
  const todoStatus = $derived.by(() => {
    if (!isTodoish) return '';
    if (item.completed) return 'Done';
    const days = Math.floor(
      (Date.now() - new Date(item.createdAt).getTime()) / 86_400_000,
    );
    return days < 1 ? 'Open · today' : `Open · ${days}d`;
  });

  /**
   * Window-level Escape handler. Defers to nested overlays when any are open
   * so Escape peels one layer at a time instead of collapsing the stack:
   *
   *   - DeleteConfirm, Lightbox: they register their own window handlers and
   *     will close themselves. We only need to keep *this* modal open so the
   *     user isn't unexpectedly dumped back to the card list.
   *   - CollectionPicker, ScheduleSheet: they close themselves via their own
   *     window escape listeners — we early-return so both layers don't close
   *     at once.
   *
   * Since `<svelte:window>` listeners fire in registration order, this outer
   * listener is registered first (parent mounts before children) and runs
   * before the nested ones — so checking state here is safe even though the
   * nested handlers will fire immediately after.
   */
  function handleWindowEscape(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void flushEdits().catch(() => {});
      return;
    }
    if (e.key !== 'Escape') return;
    if (showDelete || showPicker || showSchedule || showCalendarSheet || calendarPickerOpen) return;
    // The reading view closes itself; Escape there returns to this card.
    if (reading) return;
    if (showActions) {
      closeActions(true);
      return;
    }
    void requestClose();
  }

  async function openActions(last = false) {
    showActions = true;
    await tick();
    const items = actionsMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    if (items?.length) items[last ? items.length - 1 : 0].focus();
  }

  function closeActions(restoreFocus = false) {
    showActions = false;
    if (restoreFocus) actionsTrigger?.focus();
  }

  function handleActionsTriggerKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    void openActions(e.key === 'ArrowUp');
  }

  function handleActionsMenuKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeActions(true);
      return;
    }
    if (
      e.key === 'ArrowDown' ||
      e.key === 'ArrowUp' ||
      e.key === 'Home' ||
      e.key === 'End'
    ) {
      e.preventDefault();
      const items = Array.from(actionsMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
      if (!items.length) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      let next = current;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else if (e.key === 'ArrowDown') next = (current + 1) % items.length;
      else next = current > 0 ? current - 1 : items.length - 1;
      items[next].focus();
    } else if (e.key === 'Tab') {
      if (e.shiftKey) e.preventDefault();
      closeActions(true);
    }
  }

  function handleOverlayClick() {
    if (showActions) {
      closeActions(true);
      return;
    }
    void requestClose();
  }

  function handleModalClick(e: MouseEvent) {
    e.stopPropagation();
    if (showActions && !(e.target as HTMLElement).closest('.header-actions')) {
      closeActions();
    }
  }

  async function openSchedule() {
    try {
      await prepareAction();
      showSchedule = true;
    } catch {
      // prepareAction already explains that the draft is safe locally.
    }
  }

  async function openCalendar() {
    try {
      await prepareAction();
      showCalendarSheet = true;
    } catch {
      // prepareAction already explains that the draft is safe locally.
    }
  }
</script>

<svelte:window onkeydown={handleWindowEscape} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="overlay" inert={reading} onclick={handleOverlayClick}>
  <div
    class="modal"
    role="dialog"
    tabindex="-1"
    aria-modal="true"
    aria-labelledby={TITLE_ID}
    class:image-drag-over={imageDragOver}
    aria-busy={attachingImage}
    onclick={handleModalClick}
    ondragovercapture={handleImageDragOver}
    ondragleave={handleImageDragLeave}
    ondropcapture={handleImageDrop}
  >
    <div class="sticky-card-controls">
      <div class="modal-header">
        <!-- Same control as the collection focus page's exit: a labelled Back
             button on the leading edge is easier to hit and reads the same on
             desktop and mobile as the focus overlay it often sits above. -->
        <button
          type="button"
          class="btn-back"
          title="Back (Esc)"
          onclick={() => void requestClose()}
        >
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"></line>
            <polyline points="12 19 5 12 12 5"></polyline>
          </svg>
          Back
        </button>
        <span class="type-badge">{item.type === 'note' && item.scheduleKind === 'event' ? 'event' : item.type}</span>
        <time class="date">{item.importedAt ? `Created ${formatDate(item.createdAt)}` : formatDate(item.createdAt)}</time>
        <button
          type="button"
          class="save-status"
          class:error={saveStatus === 'error'}
          onclick={() => saveStatus === 'error' && retrySave()}
          disabled={saveStatus !== 'error'}
          aria-live="polite"
        >
          <span class="save-dot" aria-hidden="true"></span>{saveLabel}
        </button>

      </div>
      <div class="organize-toolbar">
        <button type="button" class="btn-file" aria-label={item.collectionId ? 'Move to collection…' : 'File into collection…'} title="Choose a collection" onclick={openMovePicker}>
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
          {item.collectionId ? 'Move to…' : 'File to…'}
        </button>
        <button type="button" class="schedule-trigger" aria-label="Schedule item" title="Plan or schedule this item" onclick={() => void openSchedule()}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>When…
        </button>
        {#if canRead}
          <button
            bind:this={readerTrigger}
            type="button"
            class="icon-btn read-trigger"
            title="Read full screen"
            aria-label="Read full screen"
            disabled={closing}
            onclick={() => { closeActions(); showReader = true; }}
          >
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="15 3 21 3 21 9"></polyline>
              <polyline points="9 21 3 21 3 15"></polyline>
              <line x1="21" y1="3" x2="14" y2="10"></line>
              <line x1="3" y1="21" x2="10" y2="14"></line>
            </svg>
          </button>
        {/if}
        <div class="header-actions">
          <button
            bind:this={actionsTrigger}
            type="button"
            class="icon-btn"
            title="Card actions"
            aria-label="Card actions"
            aria-haspopup="menu"
            aria-expanded={showActions}
            onclick={() =>
              showActions ? closeActions() : void openActions()}
            onkeydown={handleActionsTriggerKeydown}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <circle cx="5" cy="12" r="1.75"></circle>
              <circle cx="12" cy="12" r="1.75"></circle>
              <circle cx="19" cy="12" r="1.75"></circle>
            </svg>
          </button>
          {#if showActions}
            <div
              class="actions-menu"
              bind:this={actionsMenu}
              role="menu"
              aria-label="Card actions"
              tabindex="-1"
              onkeydown={handleActionsMenuKeydown}
            >
              <button type="button" class="actions-menu-item" role="menuitem" disabled={changingArchiveState} onclick={() => { closeActions(true); void toggleArchived(); }}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h18v13H3zM1 3h22v5H1zM10 12h4"/></svg>
                {item.archived ? 'Restore from archive' : 'Archive card'}
              </button>
              {#if canMakeTodo}
                <button type="button" class="actions-menu-item" role="menuitem" disabled={convertingTodo} onclick={() => { closeActions(true); makeTodo(); }}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m4 12 5 5L21 5"/></svg>Make a todo
                </button>
              {/if}
              {#if canMakeRef}
                <button type="button" class="actions-menu-item" role="menuitem" disabled={convertingRef} onclick={() => { closeActions(true); void convertToReference(); }}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 3h15v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 14h15"/></svg>Make a reference
                </button>
              {/if}
              {#if item.startsAt && !calendarInfo}
                <button type="button" class="actions-menu-item" role="menuitem" onclick={() => { closeActions(true); void openCalendar(); }}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg>
                  {item.eventUrl ? 'On calendar — manage…' : 'Add to calendar…'}
                </button>
              {/if}
              <button
                type="button"
                class="actions-menu-item actions-menu-danger"
                role="menuitem"
                onclick={() => {
                  closeActions();
                  showDelete = true;
                }}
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
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path
                    d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
                  ></path>
                </svg>
                Delete card
              </button>
            </div>
          {/if}
        </div>
      </div>
    </div>

    {#if reportItem}
      <p class="report-preview"><button type="button" onclick={() => { if (reportItem) reportPreview(reportItem); }}>Report preview issue to Sockethub ↗</button><span>Public GitHub issue draft — review the page URL before posting.</span></p>
    {/if}
    <h2 class="sr-only" id={TITLE_ID}>{item.title || 'Untitled card'}</h2>
    <!-- Locked while a dropped image is attached: the conversion writes the
         edits taken at the drop, so later typing would be lost. -->
    <div class="editor-lock" inert={attachingImage}>
    {#key `${item.id}:${item.type}`}
      <CardInlineEditor
        {item}
        bind:status={saveStatus}
        bind:flush={flushEdits}
        bind:retry={retrySave}
        bind:discard={discardEdits}
        bind:takeEdits
        bind:text={cardText}
        onfetchurlpreview={noteBookmarkUrl ? convertNoteToBookmark : undefined}
        fetchingUrlPreview={convertingBookmark}
      >
        <!-- Primary content is composed into the shared editor so every card
             places More details after its content, regardless of type. -->
        {#if item.type === 'bookmark'}
          <BookmarkView {item} titleId={TITLE_ID} showTitle={false} beforeAction={prepareAction} onread={openArticle} />
        {:else if item.type === 'image'}
          <ImageView {item} titleId={TITLE_ID} showTitle={false} />
        {:else if item.type === 'audio'}
          <AudioView {item} titleId={TITLE_ID} showTitle={false} showBody={false} beforeAction={prepareAction} />
        {:else if item.type === 'document'}
          <DocumentView {item} titleId={TITLE_ID} showTitle={false} />
        {/if}
      </CardInlineEditor>
    {/key}
    </div>

    {#if hasFile}
      <div class="share-row">
        <ShareButton
          filePath={(item as unknown as Record<string, unknown>).filePath as string}
          mimeType={(item as unknown as Record<string, unknown>).mimeType as
            | string
            | undefined}
          filename={item.title || undefined}
        />
      </div>
    {/if}

    <div class="meta-strip">
      <span class="meta-item">
        <span class="loc-dot" style="background: {location.color}"></span>
        {#if location.group}
          <span
            class="meta-group"
            style="color: {location.group.color || 'var(--accent)'}"
            >{location.group.name}</span
          >
          <span aria-hidden="true">·</span>
        {/if}
        {location.label}
      </span>
      {#if wordCount > 0}
        <span class="meta-item">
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
            <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path>
            <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>
          </svg>
          {wordCount}
          {wordCount === 1 ? 'word' : 'words'}
        </span>
      {/if}
      {#if todoStatus}
        <span class="meta-item">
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
            <circle cx="12" cy="12" r="10"></circle>
            <polyline points="12 6 12 12 16 14"></polyline>
          </svg>
          {todoStatus}
        </span>
      {/if}
      {#if scheduledLabel}
        <span class="meta-item" class:overdue={scheduleOverdue}>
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
          {scheduledLabel}
        </span>
        {#if item.cancelled}
          <span class="meta-item overdue">Cancelled</span>
        {/if}
      {/if}
      {#if plannedLabel}
        <span class="meta-item">Planned: {plannedLabel}</span>
      {/if}
      {#if item.location}
        <span class="meta-item">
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
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
            <circle cx="12" cy="10" r="3"></circle>
          </svg>
          {item.location}
        </span>
      {/if}
    </div>

    <!-- Locked like the editor while a dropped image is attached: a tag
         edit saves the typed text first, and that write is holding the text
         to store it itself. -->
    <div inert={attachingImage}>
      <TagEditor
        tags={itemTags(item)}
        onadd={(tag) => changeTags((tags) => [...tags, tag])}
        onremove={(tag) => changeTags((tags) => tags.filter((t) => t !== tag))}
      />
    </div>

    {#if calendarInfo}
      <CalendarSection {item} prepare={prepareAction} bind:pickerOpen={calendarPickerOpen} />
    {/if}

    <div class="action-list">
      <button type="button" class="action-row" disabled={changingArchiveState} onclick={() => void toggleArchived()}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="21 8 21 21 3 21 3 8"></polyline>
          <rect x="1" y="3" width="22" height="5"></rect>
          <line x1="10" y1="12" x2="14" y2="12"></line>
        </svg>
        {changingArchiveState ? 'Saving…' : item.archived ? 'Restore from archive' : 'Archive card'}
      </button>
      {#if canMakeTodo}
        <button
          type="button"
          class="action-row"
          disabled={convertingTodo}
          onclick={makeTodo}
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <polyline points="9 11 12 14 22 4"></polyline>
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"
            ></path>
          </svg>
          Make a todo
        </button>
      {/if}
      {#if canMakeRef}
        <button
          type="button"
          class="action-row"
          disabled={convertingRef}
          onclick={convertToReference}
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"
            ></path>
          </svg>
          Make a reference
        </button>
      {/if}
      <!-- Setting a time is card metadata; adding to a calendar is a
           separate publish action that only appears once a time exists. -->
      <button
        type="button"
        class="action-row"
        onclick={() => void openSchedule()}
      >
        <svg
          aria-hidden="true"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
        {scheduledLabel
          ? `${scheduledLabel} — change…`
          : plannedLabel
            ? `Planned: ${plannedLabel} — change…`
            : item.isTodo || item.type === 'todo'
              ? 'When…'
              : 'Set time…'}
      </button>
      {#if item.startsAt && !calendarInfo}
        <button
          type="button"
          class="action-row"
          onclick={() => void openCalendar()}
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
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
          {item.eventUrl ? 'On calendar — manage…' : 'Add to calendar…'}
        </button>
      {/if}
    </div>

    {#if showDelete}
      <DeleteConfirm
        onConfirm={handleDelete}
        calendarName={syncedCalendarName}
        keptIn={calendarLocked && item.eventUrl ? calendarInfo?.name : undefined}
        mayReturn={!!calendarInfo?.viaCollection}
        message={syncedCalendarName || calendarLocked
          ? `Delete “${item.title || 'Untitled'}” permanently?`
          : undefined}
        onCancel={() => (showDelete = false)}
        {deleting}
      />
    {/if}

    {#if showPicker}
      <CollectionPicker
        {item}
        mode={pickerMode}
        fileOnPick
        onpick={handlePick}
        onclose={() => (showPicker = false)}
      />
    {/if}

    {#if showSchedule}
      <ScheduleSheet {item} onclose={() => (showSchedule = false)} />
    {/if}

    {#if showCalendarSheet}
      <AddToCalendarSheet {item} onclose={() => (showCalendarSheet = false)} />
    {/if}
  </div>
</div>

{#if showReader}
  <NoteReader
    title={cardText.title}
    body={cardText.body}
    onclose={() => void closeReader()}
  />
{:else if articleText}
  <NoteReader
    title={articleText.title}
    body={articleText.body}
    onclose={() => void closeArticle()}
  />
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: grid;
    place-items: center;
    background: var(--overlay);
    overflow: hidden;
    overscroll-behavior: contain;
    padding: 1.25rem;
  }

  .editor-lock {
    display: contents;
  }

  /* A note under a dragged image: same dashed accent cue as the inbox feed. */
  .modal.image-drag-over {
    outline: 2px dashed var(--accent);
    outline-offset: -6px;
  }

  .modal {
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    width: 100%;
    max-width: 1120px;
    height: min(920px, calc(100dvh - 2.5rem));
    overflow-y: auto;
    padding: 1.5rem;
    box-shadow: 0 24px 80px rgba(0, 0, 0, 0.28);
  }

  @media (max-width: 600px), (display-mode: standalone) {
    .overlay {
      padding: env(safe-area-inset-top) env(safe-area-inset-right)
        env(safe-area-inset-bottom) env(safe-area-inset-left);
      background: var(--bg);
    }

    .modal {
      max-width: none;
      width: 100%;
      height: 100dvh;
      border: none;
      border-radius: 0;
      padding: 1rem;
    }
  }

  .modal-header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
    min-height: 36px;
  }

  .btn-back {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
    min-height: 32px;
    background: none;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0.35rem 0.7rem;
    color: var(--text-muted);
    font-family: inherit;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    transition: color 0.15s, border-color 0.15s;
  }

  .btn-back:hover {
    color: var(--text);
    border-color: var(--text-muted);
  }

  .type-badge {
    background: var(--accent-subtle);
    color: var(--accent-text);
    padding: 0.15rem 0.5rem;
    border-radius: 999px;
    font-size: 0.7rem;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .date {
    font-size: 0.75rem;
    color: var(--text-muted);
    /* The header is one row. On a phone the Back button, badge, status and
       menu leave the date little room, so it truncates rather than wraps. */
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .save-status {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    white-space: nowrap;
    gap: 0.35rem;
    border: none;
    background: none;
    color: var(--text-muted);
    font-family: inherit;
    font-size: 0.75rem;
    padding: 0.25rem 0.4rem;
  }

  .save-status.error {
    color: var(--danger-text);
    cursor: pointer;
  }

  .save-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.65;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    clip-path: inset(50%);
  }

  /*
   * Per-type view styles. Children render `.title` / `.meta-row` / etc. into
   * the modal's DOM, but Svelte CSS scoping would otherwise prevent these
   * rules from matching them. Scoping under `.modal` keeps the leak bounded
   * to this modal's children.
   */
  .modal :global(.title) {
    font-size: 1.15rem;
    font-weight: 600;
    margin-bottom: 0.5rem;
    line-height: 1.3;
  }

  .modal :global(.title a) {
    color: var(--text);
    transition: color 0.15s;
  }

  .modal :global(.title a:hover) {
    color: var(--accent-text);
  }

  .modal :global(.title .link-icon) {
    display: inline;
    vertical-align: middle;
    margin-left: 0.35rem;
    opacity: 0.5;
  }

  .modal :global(.title a:hover .link-icon) {
    opacity: 1;
  }

  .modal :global(.meta-row) {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-bottom: 0.5rem;
  }

  .modal :global(.favicon) {
    border-radius: 2px;
    flex-shrink: 0;
  }

  .modal :global(.domain) {
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .modal :global(.meta-text) {
    font-size: 0.85rem;
    color: var(--text-muted);
    margin-bottom: 0.5rem;
  }

  .modal :global(.view-image-link) {
    cursor: zoom-in;
    margin-bottom: 0.75rem;
  }

  .modal :global(.view-image) {
    width: 100%;
    max-height: 42vh;
    object-fit: contain;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
  }

  .modal :global(.player) {
    margin-bottom: 0.75rem;
  }

  .modal :global(.player audio) {
    width: 100%;
    height: 36px;
  }

  .modal :global(.duration) {
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .modal :global(.status-text) {
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .modal :global(.btn-action) {
    background: var(--accent-subtle);
    color: var(--accent-text);
    border: none;
    padding: 0.35rem 0.75rem;
    border-radius: var(--radius-sm);
    font-size: 0.8rem;
    cursor: pointer;
    transition: background 0.15s;
    margin-bottom: 0.75rem;
  }

  .modal :global(.btn-action:hover) {
    background: var(--accent-subtle-strong);
  }

  .modal :global(.btn-action:disabled) {
    opacity: 0.5;
    cursor: default;
  }

  /* Secondary, low-emphasis action next to the player (e.g. "Transcribe again"). */
  .modal :global(.btn-link) {
    background: none;
    border: none;
    padding: 0;
    margin-bottom: 0.75rem;
    font-size: 0.8rem;
    color: var(--text-muted);
    text-decoration: underline;
    cursor: pointer;
  }

  .modal :global(.btn-link:hover) {
    color: var(--text);
  }

  .modal :global(.content-block) {
    margin-bottom: 0.75rem;
  }

  .modal :global(.content-label) {
    display: block;
    font-size: 0.75rem;
    color: var(--text-muted);
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-bottom: 0.25rem;
  }

  .modal :global(.content-text) {
    font-size: 0.9rem;
    color: var(--text);
    line-height: 1.6;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .modal :global(.notes-block .content-text) {
    color: var(--accent-text);
    font-style: italic;
  }

  /* Markdown rendering inside note view. */
  .modal :global(.markdown-body) {
    font-size: 0.9rem;
    color: var(--text);
    line-height: 1.6;
    word-break: break-word;
  }

  .modal :global(.markdown-body h1) {
    font-size: 1.1rem;
    font-weight: 600;
    margin: 0.75rem 0 0.4rem;
  }
  .modal :global(.markdown-body h2) {
    font-size: 1rem;
    font-weight: 600;
    margin: 0.6rem 0 0.35rem;
  }
  .modal :global(.markdown-body h3) {
    font-size: 0.95rem;
    font-weight: 600;
    margin: 0.5rem 0 0.3rem;
  }
  .modal :global(.markdown-body h4),
  .modal :global(.markdown-body h5),
  .modal :global(.markdown-body h6) {
    font-size: 0.9rem;
    font-weight: 600;
    margin: 0.4rem 0 0.25rem;
  }

  .modal :global(.markdown-body p) {
    margin: 0 0 0.5rem;
  }
  .modal :global(.markdown-body p:last-child) {
    margin-bottom: 0;
  }

  .modal :global(.markdown-body ul),
  .modal :global(.markdown-body ol) {
    padding-left: 1.5rem;
    margin: 0 0 0.5rem;
  }
  .modal :global(.markdown-body ul) {
    list-style: disc;
  }
  .modal :global(.markdown-body ol) {
    list-style: decimal;
  }
  .modal :global(.markdown-body li) {
    margin-bottom: 0.15rem;
  }
  .modal :global(.markdown-body li > ul),
  .modal :global(.markdown-body li > ol) {
    margin-top: 0.15rem;
    margin-bottom: 0;
  }

  .modal :global(.markdown-body blockquote) {
    border-left: 3px solid var(--accent);
    padding-left: 0.75rem;
    margin: 0 0 0.5rem;
    color: var(--text-muted);
  }

  .modal :global(.markdown-body a) {
    color: var(--accent-text);
    text-decoration: none;
  }
  .modal :global(.markdown-body a:hover) {
    text-decoration: underline;
  }

  .modal :global(.markdown-body code) {
    font-family: 'SF Mono', 'Fira Code', 'Fira Mono', 'Roboto Mono', monospace;
    background: rgba(255, 255, 255, 0.06);
    padding: 0.1rem 0.3rem;
    border-radius: 3px;
    font-size: 0.82rem;
  }

  .modal :global(.markdown-body pre) {
    background: #0d1117;
    border-radius: var(--radius-sm);
    padding: 0.75rem;
    margin: 0 0 0.5rem;
    overflow-x: auto;
    max-height: 400px;
    overflow-y: auto;
  }

  .modal :global(.markdown-body pre code) {
    background: none;
    padding: 0;
    font-size: 0.8rem;
    line-height: 1.5;
    color: #e6edf3;
  }

  .modal :global(.markdown-body pre .hljs) {
    background: transparent;
    padding: 0;
  }

  .modal :global(.markdown-body hr) {
    border: none;
    border-top: 1px solid var(--border);
    margin: 0.75rem 0;
  }

  .modal :global(.markdown-body strong) {
    font-weight: 600;
  }
  .modal :global(.markdown-body em) {
    font-style: italic;
  }

  .modal :global(.markdown-body table) {
    border-collapse: collapse;
    width: 100%;
    margin: 0 0 0.5rem;
    font-size: 0.85rem;
  }
  .modal :global(.markdown-body th),
  .modal :global(.markdown-body td) {
    border: 1px solid var(--border);
    padding: 0.35rem 0.6rem;
    text-align: left;
  }
  .modal :global(.markdown-body th) {
    font-weight: 600;
    background: rgba(255, 255, 255, 0.03);
  }

  .share-row {
    padding-top: 0.5rem;
    border-top: 1px solid var(--border);
  }

  /* ── Header icons ─────────────────────── */

  .header-actions {
    margin-left: auto;
    display: flex;
    gap: 0.25rem;
    position: relative;
  }

  .icon-btn {
    width: 40px;
    height: 40px;
    border-radius: var(--radius-sm);
    display: grid;
    place-items: center;
    background: none;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }

  .icon-btn:hover {
    background: var(--surface-hover);
    color: var(--text);
  }

  .actions-menu {
    position: absolute;
    z-index: 10;
    top: calc(100% + 0.35rem);
    right: 0;
    min-width: 168px;
    max-height: max(44px, calc(100dvh - 13rem));
    overflow-y: auto;
    padding: 0.3rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    box-shadow: 0 12px 32px var(--shadow);
  }

  .actions-menu-item {
    width: 100%;
    min-height: 40px;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.55rem 0.7rem;
    border: none;
    border-radius: calc(var(--radius-sm) - 2px);
    background: none;
    color: var(--text);
    font-family: inherit;
    font-size: 0.9rem;
    text-align: left;
    cursor: pointer;
  }

  .actions-menu-danger {
    color: var(--danger-text);
  }

  .actions-menu-danger:hover,
  .actions-menu-danger:focus-visible {
    color: var(--danger-text);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }

  @media (max-width: 600px), (display-mode: standalone) {
    .icon-btn {
      width: 44px;
      height: 44px;
    }

    .btn-back {
      min-height: 44px;
      padding: 0.35rem 0.85rem;
    }

    .actions-menu-item {
      min-height: 44px;
    }
  }

  /* ── Meta strip ───────────────────────── */

  .meta-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 0.9rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border);
    font-size: 0.78rem;
    color: var(--text-muted);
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

  .meta-item.overdue {
    color: var(--danger-text);
  }

  /* ── Primary filing action ────────────── */

  .btn-file {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    width: 100%;
    background: var(--accent-subtle);
    border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
    color: var(--accent-text);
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

  /* ── Secondary action list ────────────── */

  .action-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .action-row {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    width: auto;
    padding: 0.55rem 0.5rem;
    border: none;
    background: none;
    color: var(--text);
    font-size: 0.85rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: var(--radius-sm);
    text-align: left;
    transition: background 0.15s;
  }

  .action-row:hover {
    background: var(--accent-subtler);
  }

  .action-row:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .action-row svg {
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .report-preview { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.65rem; margin: 0; font-size: 0.8rem; color: var(--text-muted); }
  .report-preview button { border: 0; padding: 0; background: transparent; color: var(--accent-text); font: inherit; cursor: pointer; min-height: 44px; display: inline-flex; align-items: center; }
  @media (max-width: 600px) { .modal-header .date { display: none; } }
  .sticky-card-controls { position: sticky; top: -1.5rem; z-index: 20; margin: -1.5rem -1.5rem 0; padding: 1rem 1.5rem; background: var(--surface); border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 0.65rem; }
  .organize-toolbar { display: flex; align-items: center; gap: 0.5rem; }
  .organize-toolbar .btn-file { width: auto; flex: 1; min-height: 44px; background: var(--accent); color: white; border-color: var(--accent); }
  .organize-toolbar .btn-file:hover { opacity: 1; background: color-mix(in srgb, var(--accent) 85%, black); }
  .schedule-trigger { min-height: 44px; display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.5rem 0.75rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text); font: inherit; font-size: 0.9rem; }
  .organize-toolbar .icon-btn { width: 44px; height: 44px; border: 1px solid var(--border); background: var(--surface); }
  .actions-menu-item:hover, .actions-menu-item:focus-visible { background: var(--surface-hover); }
  @media (min-width: 1000px) {
    .sticky-card-controls { flex-direction: row; align-items: center; gap: 1rem; }
    .modal-header { flex: 1; min-width: 0; }
    .organize-toolbar .btn-file { min-width: 140px; }
  }
  @media (max-width: 600px), (display-mode: standalone) {
    .sticky-card-controls { top: -1rem; margin: -1rem -1rem 0; padding: 0.75rem 1rem; }
  }
</style>
