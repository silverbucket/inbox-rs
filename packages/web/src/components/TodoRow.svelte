<script lang="ts">
  import type { InboxItem, Collection, CollectionGroup } from '@inbox-rs/rs-module';
  import { dragHandle } from 'svelte-dnd-action';
  import { setItemCompleted } from '../lib/schedule-sync';
  import { typeIconPath } from '../lib/item-utils';
  import { draggingItemId, DRAG_MIME } from '../lib/drag';
  import { now } from '../lib/now';
  import { animatePriorityChange } from '../lib/priority-motion';
  import { formatScheduled, isOverdue } from '../lib/schedule';
  import { setItemPinned } from '../lib/stores';
  import { portal } from '../lib/actions';
  import { swipeAction, swipeAxis, swipeOffset } from '../lib/swipe';
  import ScheduleSheet from './ScheduleSheet.svelte';
  import CalendarChip from './CalendarChip.svelte';
  import TagChips from './tags/TagChips.svelte';
  import { itemTags } from '../lib/tags';
  import { calendarAccounts } from '../lib/calendar-accounts';
  import {
    calendarSyncStatus,
    cardCalendar,
    cardSyncErrors,
  } from '../lib/calendar-card';
  import { collections } from '../lib/collections-store';

  let {
    todo,
    collection,
    group,
    onselect,
    onaddincollection,
    readonly = false,
    reorderable = false,
    planTag,
    dayTag,
    stacked = false,
    as = 'li',
    viewing = null,
    alignHandle = false,
    activeTags = [],
    ontagpick = undefined,
  }: {
    /** Tags the list is filtered by, drawn as switched on. */
    activeTags?: readonly string[];
    /** Makes each tag a button that filters the list by it. */
    ontagpick?: (tag: string) => void;
    /** Reserve the drag handle's space without one, so a non-draggable
        row (the Due band) lines up with draggable rows below it. */
    alignHandle?: boolean;
    todo: InboxItem;
    /** The collection this todo belongs to, or null when unfiled. */
    collection: Collection | null;
    /** The group the collection belongs to, or null when unfiled. */
    group: CollectionGroup | null;
    onselect: (item: InboxItem) => void;
    /** Optional quick-add handler: opens the add-todo modal pre-targeted at
        this row's collection. Unfiled rows pass `null` so the follow-up stays
        unfiled too, rather than picking up a remembered collection. Omit the
        handler to hide the affordance. */
    onaddincollection?: (collectionId: string | null) => void;
    /** Receipt mode for "On calendar" sections: the todo is managed
        elsewhere now, so no completion checkbox — a calendar marker instead.
        The row still opens the card, where "Re-enable" brings it back under
        the app's management (without touching the calendar). */
    readonly?: boolean;
    /** When true, show a grip handle for svelte-dnd-action reorder inside a
        dragHandleZone. Row-body drags file onto sidebar collections instead. */
    reorderable?: boolean;
    /** Short plan note, e.g. "from last week" for a todo that rolled over. */
    planTag?: string;
    /** "Day 2 of 3" on the later days of a multi-day event, so the same
        card shown on each day of its span doesn't read as separate events. */
    dayTag?: string;
    /** Two-line card layout (title, then meta) for narrow containers such
        as board columns, regardless of viewport width. */
    stacked?: boolean;
    /** Root element. Lists whose items are wrapped (for animate:flip in a
        drag-and-drop zone) supply the <li> themselves and pass 'div'. */
    as?: 'li' | 'div';
    /** The collection page this row is shown on, if any — the calendar
        chip hides there when that collection's link already says it. */
    viewing?: Collection | null;
  } = $props();

  // Show the underlying item type as an icon for items that are "todos by flag"
  // (e.g. an isTodo bookmark) — for pure `type: 'todo'` items the checkbox is
  // already the type indicator, so skip the badge.
  const showTypeIcon = $derived(todo.type !== 'todo');
  const typeLabel = $derived(todo.type.charAt(0).toUpperCase() + todo.type.slice(1));
  const typeIconSvg = $derived(typeIconPath(todo.type));
  // TodoRow only renders todos. A todo without a collection is unfiled and can
  // be organized later.
  const collectionName = $derived(collection?.name ?? 'Unfiled');
  // Group and collection colours are exposed as separate CSS custom properties
  // so hierarchy is legible at a glance: the pill border and row hover tint
  // take the *group* colour, and the pill dot takes the *collection* colour.
  // That way two collections named "Misc" under different groups share a dot
  // but sit inside differently-bordered pills — you can tell them apart
  // without reading the name. Missing colours degrade to text-muted.
  const groupColor = $derived(group?.color || 'var(--text-muted)');
  const collectionColor = $derived(collection?.color || 'var(--text-muted)');
  const isUnfiled = $derived(!collection);

  // A todo that just follows its collection's calendar link wears a small
  // calendar mark inside the collection pill — one chip, not two that both
  // say "Work". Anything else (its own calendar, a problem) gets the chip.
  // Skip subscribing to calendar stores when neither the item nor its
  // collection has any calendar linkage.
  const calInfo = $derived.by(() => {
    if (
      !todo.eventUrl &&
      (todo.calendarSync === false ||
        !todo.collectionId ||
        (collection &&
          collection.id === todo.collectionId &&
          (collection.archived || !collection.calendar)))
    ) {
      return null;
    }
    return cardCalendar(
      todo,
      $collections,
      $calendarAccounts,
      $cardSyncErrors,
      $calendarSyncStatus,
    );
  });
  const followsLink = $derived(
    !!calInfo && calInfo.viaCollection && calInfo.mode === 'sync' && !calInfo.error,
  );
  const pillLabel = $derived(
    followsLink && calInfo
      ? `Filed in ${collectionName}, kept in sync with the ${calInfo.name} calendar`
      : `Filed in ${collectionName}`,
  );

  // Human-friendly relative date — "today", "yesterday", "3d ago", or the date.
  // Designed to fit in the horizontal toolbar without wrapping on desktop.
  function formatRelative(iso: string | undefined): string {
    if (!iso) return '';
    const then = new Date(iso);
    if (Number.isNaN(then.getTime())) return '';
    const diffMs = Date.now() - then.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays <= 0) return 'today';
    if (diffDays === 1) return 'yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;
    return then.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  const createdLabel = $derived(formatRelative(todo.createdAt));
  const createdTitle = $derived(new Date(todo.createdAt).toLocaleString());

  const scheduledLabel = $derived(todo.startsAt ? formatScheduled(todo) : '');
  // Only subscribe to the minute clock when the todo actually has a pending
  // schedule — unscheduled or completed rows never become overdue.
  const scheduleOverdue = $derived(
    !!todo.startsAt && !todo.completed && isOverdue(todo, $now),
  );

  async function toggleCompleted(e: Event) {
    e.stopPropagation();
    try {
      // Shared helper: local flip + best-effort calendar sync for scheduled
      // tasks (STATUS:COMPLETED on the posted VTODO).
      await setItemCompleted(todo, !todo.completed);
    } catch (err) {
      console.error('Failed to update todo:', err);
      // Checkbox reverts on next render because the `todo` prop is unchanged
    }
  }

  async function togglePinned(e: Event) {
    e.stopPropagation();
    try {
      const row = (e.currentTarget as HTMLElement).closest<HTMLElement>(
        '[data-priority-item]',
      );
      await animatePriorityChange(row, () =>
        setItemPinned(todo, !todo.pinned),
      );
    } catch (err) {
      console.error('Failed to update todo priority:', err);
    }
  }

  // ── Touch swipe: right completes, left re-plans (opens When?) ──────────
  let swipeStart: { x: number; y: number } | null = null;
  let swipeLock: 'pending' | 'horizontal' | 'vertical' = 'pending';
  let swipeDx = $state(0);
  let swiping = $state(false);
  /** A swipe's release can be followed by a synthetic click; ignore it. */
  let suppressClickUntil = 0;
  let replanOpen = $state(false);
  const swipeHint = $derived.by(() => {
    const action = swiping ? swipeAction(swipeDx) : null;
    return action === 'complete' && todo.completed ? null : action;
  });

  function onSwipeStart(e: TouchEvent) {
    stopParentDndCapture(e);
    // Calendar receipt rows have no checkbox and can't be re-planned here.
    // A second finger cancels a swipe in progress rather than starting one.
    if (swipeStart || e.touches.length !== 1) {
      cancelSwipe();
      return;
    }
    if (readonly) return;
    // A swipe may start on the pin or checkbox (the browser sends them no
    // click once the finger has moved); only the reorder grip is its own
    // gesture.
    const target = e.target as Element | null;
    if (target?.closest('.reorder-handle')) return;
    swipeStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    swipeLock = 'pending';
  }

  function onSwipeMove(e: TouchEvent) {
    if (!swipeStart || swipeLock === 'vertical') return;
    const dx = e.touches[0].clientX - swipeStart.x;
    const dy = e.touches[0].clientY - swipeStart.y;
    if (swipeLock === 'pending') {
      swipeLock = swipeAxis(dx, dy);
      if (swipeLock !== 'horizontal') return;
    }
    swipeDx = dx;
    swiping = true;
  }

  function cancelSwipe() {
    swipeStart = null;
    swiping = false;
    swipeDx = 0;
  }

  async function onSwipeEnd(e: TouchEvent) {
    // Act only once every finger is up; a lingering contact means this
    // wasn't a clean one-finger swipe.
    if (e.touches.length > 0) {
      cancelSwipe();
      return;
    }
    const action = swiping ? swipeAction(swipeDx) : null;
    if (swiping) suppressClickUntil = Date.now() + 400;
    swipeStart = null;
    swiping = false;
    swipeDx = 0;
    // Right swipe only completes; a done row is reopened from its checkbox.
    if (action === 'complete' && !todo.completed) {
      try {
        await setItemCompleted(todo, true);
      } catch (err) {
        console.error('Failed to update todo:', err);
      }
    } else if (action === 'replan') {
      replanOpen = true;
    }
  }

  /** Capture phase: a swipe that began on the checkbox or pin mustn't also
      activate it if the browser follows the release with a click. */
  function swallowSwipeClick(e: MouseEvent) {
    if (Date.now() >= suppressClickUntil) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function handleClick(e: MouseEvent) {
    if (Date.now() < suppressClickUntil) return;
    // Don't open the view modal when clicking the checkbox or its label.
    const target = e.target as HTMLElement;
    if (target.closest('input, button, a')) return;
    onselect(todo);
  }

  // `null` rather than `undefined` for an unfiled row: adding alongside it is
  // an explicit "unfiled" choice, not an absent one.
  const quickAddTarget = $derived(todo.collectionId ?? null);

  function handleQuickAdd(e: Event) {
    e.stopPropagation();
    onaddincollection?.(quickAddTarget);
  }

  /** Pointer target captured before dragstart — native DnD may report the `li`. */
  let filingDragPointerTarget: EventTarget | null = null;

  function onRowPointerDown(e: PointerEvent) {
    filingDragPointerTarget = e.target;
  }

  /** Stop parent svelte-dnd-action zones from calling preventDefault on our
      mousedown — that blocks the native HTML5 drag used for sidebar filing. */
  function stopParentDndCapture(e: MouseEvent | TouchEvent) {
    if (readonly) return;
    const element = filingDragOriginElement(e.target);
    if (!element || element.closest('.reorder-handle, input, button, a')) return;
    e.stopPropagation();
  }

  function filingDragOriginElement(target: EventTarget | null): Element | null {
    if (target instanceof Element) return target;
    if (target instanceof Text) return target.parentElement;
    return null;
  }

  function isBlockedFilingSource(target: EventTarget | null): boolean {
    const element = filingDragOriginElement(target);
    if (!element) return true;
    return Boolean(element.closest('.reorder-handle, input, button, a'));
  }

  // Drag the row onto a sidebar collection to re-file (same payload as InboxCard).
  // Reorder uses the grip handle + dragHandleZone so the two gestures don't fight.
  function onFileDragStart(e: DragEvent) {
    if (readonly) {
      e.preventDefault();
      return;
    }
    const origin = filingDragPointerTarget ?? e.target;
    filingDragPointerTarget = null;
    if (isBlockedFilingSource(origin)) {
      e.preventDefault();
      return;
    }
    if (!e.dataTransfer) return;
    // svelte-dnd-action sets `ondragstart = () => false` on every direct child
    // of a drop zone. Every list that renders these rows is such a zone, so an
    // un-stopped dragstart bubbles into that handler and cancels the drag.
    e.stopPropagation();
    e.dataTransfer.setData(DRAG_MIME, todo.id);
    e.dataTransfer.setData('text/plain', todo.title || todo.id);
    e.dataTransfer.effectAllowed = 'move';
    draggingItemId.set(todo.id);
  }

  function onFileDragEnd() {
    filingDragPointerTarget = null;
    draggingItemId.set(null);
  }

  function handleKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    if (target.closest('.reorder-handle')) return;
    // "+" shortcut triggers quick-add for this row's collection, regardless
    // of which focusable descendant has focus — this is the keyboard path for
    // the hover-reveal button so you don't have to tab to it for each new
    // todo in a run.
    if (onaddincollection && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      onaddincollection(quickAddTarget);
      return;
    }
    // Enter/Space opens the view modal — but only when the row itself is the
    // key target. If the checkbox or quick-add button is focused, let them
    // handle their own activation.
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'A') return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onselect(todo);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
<svelte:element
  this={as}
  class="todo-row"
  class:completed={todo.completed}
  class:unfiled={isUnfiled}
  class:reorderable={reorderable || alignHandle}
  class:stacked
  class:swiping
  class:swipe-complete={swipeHint === 'complete'}
  class:swipe-replan={swipeHint === 'replan'}
  data-priority-item
  role="button"
  tabindex="0"
  draggable={!readonly}
  onclick={handleClick}
  onclickcapture={swallowSwipeClick}
  onkeydown={handleKey}
  onpointerdown={onRowPointerDown}
  onmousedown={stopParentDndCapture}
  ontouchstart={onSwipeStart}
  ontouchmove={onSwipeMove}
  ontouchend={onSwipeEnd}
  ontouchcancel={cancelSwipe}
  ondragstart={onFileDragStart}
  ondragend={onFileDragEnd}
  style="--group-color: {groupColor}; --collection-color: {collectionColor}; --swipe-x: {swipeOffset(swipeDx)}px"
>
  {#if reorderable}
    <!-- Non-form handle: svelte-dnd-action ignores nested targets with a defined
         `value`, which includes every HTMLButtonElement. -->
    <span
      class="reorder-handle"
      role="button"
      use:dragHandle
      tabindex="-1"
      aria-label="Drag to reorder {todo.title}"
      title="Drag to reorder"
      onmousedown={(e) => e.stopPropagation()}
      ontouchstart={(e) => e.stopPropagation()}
      onpointerdown={(e) => e.stopPropagation()}
      onclick={(e) => e.stopPropagation()}
    >
      <svg aria-hidden="true" width="12" height="16" viewBox="0 0 12 16" fill="currentColor">
        <circle cx="3" cy="3" r="1.25"/><circle cx="9" cy="3" r="1.25"/>
        <circle cx="3" cy="8" r="1.25"/><circle cx="9" cy="8" r="1.25"/>
        <circle cx="3" cy="13" r="1.25"/><circle cx="9" cy="13" r="1.25"/>
      </svg>
    </span>
  {:else if alignHandle}
    <span class="reorder-handle handle-spacer" aria-hidden="true"></span>
  {/if}
  {#if readonly}
    <span class="cal-marker" title={todo.eventUrl ? 'On calendar' : 'Archived'} role="img" aria-label={todo.eventUrl ? 'On calendar' : 'Archived'}>
      <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="4" width="18" height="18" rx="2"></rect>
        <line x1="16" y1="2" x2="16" y2="6"></line>
        <line x1="8" y1="2" x2="8" y2="6"></line>
        <line x1="3" y1="10" x2="21" y2="10"></line>
      </svg>
    </span>
  {:else}
    <input
      type="checkbox"
      class="checkbox"
      checked={todo.completed}
      onclick={(e) => e.stopPropagation()}
      onchange={toggleCompleted}
      aria-label="Mark {todo.title} as {todo.completed ? 'incomplete' : 'complete'}"
    />
  {/if}

  {#if !readonly && !todo.completed}
    <button
      type="button"
      class="pin-button"
      class:active={todo.pinned}
      aria-pressed={todo.pinned === true}
      aria-label={todo.pinned ? `Remove important flag from ${todo.title}` : `Flag ${todo.title} as important`}
      title={todo.pinned ? 'Remove important flag' : 'Flag as important'}
      onclick={togglePinned}
    >
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path fill={todo.pinned ? 'currentColor' : 'none'} d="M5 4s1.5-1 4-1 4 2 7 2 4-1 4-1v10s-1 1-4 1-4-2-7-2-4 1-4 1z"></path>
        <path d="M5 22V4"></path>
      </svg>
    </button>
  {/if}

  <span class="title">{todo.title}</span>

  <!-- The meta block collapses to line 2 on narrow screens via CSS;
       on desktop it sits inline on the right side of the row. -->
  <div class="meta">
    {#if scheduledLabel}
      <span class="sched-chip" class:overdue={scheduleOverdue} title="Scheduled · {scheduledLabel}">
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2"></rect>
          <line x1="16" y1="2" x2="16" y2="6"></line>
          <line x1="8" y1="2" x2="8" y2="6"></line>
          <line x1="3" y1="10" x2="21" y2="10"></line>
        </svg>
        {todo.scheduleKind === 'event' ? 'Scheduled' : 'Due'} {scheduledLabel}
      </span>
    {/if}
    {#if planTag && !todo.completed}
      <span class="plan-tag" title="Its planned week or month has passed, so it moved up">{planTag}</span>
    {/if}
    {#if dayTag}
      <span class="day-tag" title="Continues from an earlier day">{dayTag}</span>
    {/if}
    <TagChips tags={itemTags(todo)} active={activeTags} onpick={ontagpick} />
    <span
      class="collection-pill"
      title={pillLabel}
      aria-label={pillLabel}
    >
      <span class="pill-dot"></span>
      <span class="pill-name">{collectionName}</span>
      {#if followsLink && calInfo}
        <svg class="pill-cal" style="color: {calInfo.color || 'var(--accent)'}" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"></rect><path d="M3 10h18M8 3v4M16 3v4"></path></svg>
        {#if calInfo.name !== collectionName}<span class="pill-cal-name">{calInfo.name}</span>{/if}
      {/if}
    </span>
    {#if calInfo && !followsLink}
      <CalendarChip item={todo} context={viewing} />
    {/if}
    {#if showTypeIcon}
      <span class="type-pill" title={typeLabel} aria-label={typeLabel}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          {@html typeIconSvg}
        </svg>
      </span>
    {/if}
    {#if createdLabel}
      <span class="date" title={createdTitle}>{todo.importedAt ? (todo.calendarCreatedAt ? 'Created' : 'Imported') : 'Added'} {createdLabel}</span>
    {/if}
  </div>

  {#if onaddincollection}
    <!-- Hover/focus-reveal quick-add: creates a new todo in this row's
         collection. Also triggerable via "+" keyboard shortcut when the row
         has focus, so keyboard users don't need to tab to the button. -->
    <button type="button"
      class="btn-quick-add"
      onclick={handleQuickAdd}
      aria-label="Add todo to {collectionName}"
      title="Add todo to {collectionName} (+)"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
    </button>
  {/if}
  {#if replanOpen}
    <!-- Portalled to <body>: the sheet's clicks mustn't reach this row. -->
    <div use:portal>
      <ScheduleSheet item={todo} onclose={() => (replanOpen = false)} />
    </div>
  {/if}
</svelte:element>

<style>
  .todo-row {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    padding: 0.55rem 0.75rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background 150ms, border-color 150ms, box-shadow 150ms;
    -webkit-tap-highlight-color: transparent;
    min-width: 0;
    contain: layout style;
  }

  /* Rows scroll vertically; horizontal drags are ours (swipe actions). */
  @media (hover: none) {
    .todo-row {
      touch-action: pan-y;
    }
  }

  .todo-row.swiping {
    transform: translateX(var(--swipe-x));
    transition: none;
  }

  .todo-row.swipe-complete {
    border-color: var(--ok);
    box-shadow: inset 4px 0 0 var(--ok);
  }

  .todo-row.swipe-replan {
    border-color: var(--accent);
    box-shadow: inset -4px 0 0 var(--accent);
  }

  .todo-row.reorderable {
    cursor: grab;
  }

  .handle-spacer {
    visibility: hidden;
    pointer-events: none;
  }

  .todo-row:has(.handle-spacer),
  .todo-row:has(.handle-spacer):active {
    cursor: pointer;
  }

  .todo-row.reorderable:active {
    cursor: grabbing;
  }

  .reorder-handle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 28px;
    flex-shrink: 0;
    margin: -0.15rem 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    opacity: 0.35;
    cursor: grab;
    touch-action: none;
    transition: opacity 150ms, color 150ms;
  }

  .todo-row:hover .reorder-handle,
  .reorder-handle:focus-visible {
    opacity: 1;
  }

  .reorder-handle:hover,
  .reorder-handle:focus-visible {
    color: var(--accent-text);
  }

  .reorder-handle:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 1px;
    border-radius: 4px;
  }

  /* Row-level tint uses the *group* colour so scanning down a list groups
     visually by hierarchy rather than by individual collection. */
  .todo-row:hover {
    background: color-mix(in srgb, var(--group-color) 6%, var(--surface) 94%);
    border-color: color-mix(in srgb, var(--group-color) 30%, var(--border) 70%);
  }

  .todo-row:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }

  .checkbox {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    /* Checkbox picks up the *collection* colour — it's the most specific
       signal available for this individual todo. */
    accent-color: var(--collection-color);
    cursor: pointer;
  }

  /* Receipt marker in place of the checkbox for on-calendar rows. */
  .cal-marker {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    color: var(--text-muted);
  }

  .title {
    font-size: 0.92rem;
    color: var(--text);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pin-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    padding: 0;
    border: 0;
    border-radius: 999px;
    color: var(--text-muted);
    background: transparent;
    cursor: pointer;
    opacity: 0.35;
    transition: color 150ms, background 150ms, opacity 150ms, transform 150ms;
  }

  .todo-row:hover .pin-button,
  .pin-button:focus-visible,
  .pin-button.active {
    opacity: 1;
  }

  .pin-button:hover,
  .pin-button:focus-visible {
    color: var(--accent-text);
    background: var(--accent-subtler);
  }

  .pin-button.active {
    color: var(--accent-text);
  }

  .pin-button:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 1px;
  }

  .todo-row.completed .title {
    text-decoration: line-through;
    opacity: 0.5;
  }

  /* On desktop the meta row is inline — title takes the free horizontal space,
     meta floats right. The CSS below flips this to a stacked 2-line layout on
     narrow screens. */
  .meta {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  /* The collection pill encodes hierarchy in two colour channels:
       - border + tinted background = group colour (which group this lives in)
       - dot = collection colour (which specific collection within the group)
     Together they disambiguate same-named collections across groups. */
  .collection-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.75rem;
    color: var(--text-muted);
    padding: 0.15rem 0.55rem;
    border: 1px solid color-mix(in srgb, var(--group-color) 35%, var(--border) 65%);
    background: color-mix(in srgb, var(--group-color) 8%, transparent 92%);
    border-radius: 999px;
    max-width: 12rem;
    min-width: 0;
  }

  .unfiled .collection-pill {
    border-style: dashed;
  }

  .pill-cal-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .pill-cal {
    flex-shrink: 0;
    margin-left: 0.05rem;
  }

  .pill-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--collection-color);
    flex-shrink: 0;
  }

  .pill-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  /* Type icon pill: round badge with an SVG glyph indicating the underlying
     item type (bookmark, note, image, etc.). Visually sits between the
     collection tag and the date so the row reads [collection] [type] [date]. */
  .type-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    color: var(--text-muted);
    background: var(--surface-tint);
    border: 1px solid var(--border);
    border-radius: 50%;
    flex-shrink: 0;
  }

  .date {
    font-size: 0.72rem;
    color: var(--text-muted);
    opacity: 0.75;
    flex-shrink: 0;
    white-space: nowrap;
  }

  /* Scheduled/due chip — red while a pending task is past due. */
  .sched-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.28rem;
    font-size: 0.7rem;
    color: var(--accent-text);
    background: var(--accent-subtler);
    border: 1px solid var(--accent-subtle-strong);
    border-radius: 999px;
    padding: 0.08rem 0.45rem;
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Rolled-over note — warm, quieter than the overdue chip. */
  .plan-tag {
    font-size: 0.7rem;
    font-weight: 600;
    color: var(--warn-text);
    background: color-mix(in srgb, var(--warn) 14%, transparent);
    border-radius: 999px;
    padding: 0.08rem 0.45rem;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .day-tag {
    font-size: 0.7rem;
    font-weight: 600;
    color: var(--text-muted);
    background: var(--surface-tint);
    border-radius: 999px;
    padding: 0.08rem 0.45rem;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .sched-chip.overdue {
    color: var(--danger-text);
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    border-color: color-mix(in srgb, var(--danger) 35%, transparent);
  }

  .todo-row.completed .sched-chip {
    color: var(--text-muted);
    background: var(--surface-tint);
    border-color: var(--border);
  }

  /* Quick-add button: revealed on hover or keyboard focus anywhere in the row
     (mirrors the pattern in GroupSection / CollectionView). Tinted with the
     collection colour to reinforce the "this adds here" mental model. */
  .btn-quick-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    flex-shrink: 0;
    border-radius: 999px;
    border: 1px solid color-mix(in srgb, var(--collection-color) 35%, var(--border) 65%);
    background: color-mix(in srgb, var(--collection-color) 10%, var(--surface) 90%);
    color: var(--collection-color);
    cursor: pointer;
    opacity: 0;
    transition: opacity 150ms, background 150ms, border-color 150ms, transform 150ms;
    -webkit-tap-highlight-color: transparent;
  }

  .todo-row:hover .btn-quick-add,
  .todo-row:focus-within .btn-quick-add {
    opacity: 1;
  }

  .btn-quick-add:hover {
    background: color-mix(in srgb, var(--collection-color) 22%, var(--surface) 78%);
    border-color: var(--collection-color);
    transform: scale(1.05);
  }

  .btn-quick-add:focus-visible {
    opacity: 1;
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }

  /* Touch devices: no hover state, so keep it always visible on a row-level
     alternative — but touch users already have the page-level "Add todo"
     button, so hide instead of clutter every row. */
  @media (hover: none) {
    .pin-button {
      width: 44px;
      height: 44px;
      opacity: 0.65;
    }

    .btn-quick-add {
      display: none;
    }
  }

  /* Narrow layout: flip row to a 2-line grid so title/check sit on line 1 and
     the meta (collection, type, date) wraps to line 2 aligned with the title.
     Keeps the checkbox anchored on the left like a normal 2-line list item. */
  @media (max-width: 600px) {
    .todo-row {
      display: grid;
      grid-template-columns: auto 1fr auto;
      grid-template-rows: auto auto;
      column-gap: 0.6rem;
      row-gap: 0.25rem;
      align-items: start;
      padding: 0.55rem 0.65rem;
    }

    .todo-row.reorderable {
      grid-template-columns: auto auto 1fr auto;
    }

    .reorder-handle {
      grid-column: 1;
      grid-row: 1 / span 2;
      align-self: center;
    }

    .todo-row.reorderable .checkbox {
      grid-column: 2;
      grid-row: 1 / span 2;
      align-self: center;
    }

    .todo-row:not(.reorderable) .checkbox {
      grid-column: 1;
      grid-row: 1 / span 2;
      align-self: center;
    }

    .title {
      grid-column: 2;
      grid-row: 1;
      font-size: 0.9rem;
    }

    .todo-row.reorderable .title {
      grid-column: 3;
    }

    .pin-button {
      grid-column: 3;
      grid-row: 1 / span 2;
      align-self: center;
    }

    .todo-row.reorderable .pin-button {
      grid-column: 4;
    }

    .meta {
      grid-column: 2;
      grid-row: 2;
      gap: 0.4rem;
      flex-wrap: wrap;
    }

    .todo-row.reorderable .meta {
      grid-column: 3;
    }

    .collection-pill {
      max-width: 10rem;
      font-size: 0.72rem;
      padding: 0.1rem 0.45rem;
    }




    .date {
      font-size: 0.68rem;
    }

    /* No room for the hover-reveal affordance in the 2-line grid — plus the
       narrow layout is typically touch anyway. The toolbar's Add-todo button
       is sufficient here. */
    .btn-quick-add {
      display: none;
    }
  }

  /* Same two-line layout as narrow screens, for board columns. */
  .todo-row.stacked {
      display: grid;
      grid-template-columns: auto 1fr auto;
      grid-template-rows: auto auto;
      column-gap: 0.6rem;
      row-gap: 0.25rem;
      align-items: start;
      padding: 0.55rem 0.65rem;
  }

  .todo-row.stacked.reorderable {
      grid-template-columns: auto auto 1fr auto;
  }

  .todo-row.stacked .reorder-handle {
      grid-column: 1;
      grid-row: 1 / span 2;
      align-self: center;
  }

  .todo-row.stacked.reorderable .checkbox {
      grid-column: 2;
      grid-row: 1 / span 2;
      align-self: center;
  }

  .todo-row.stacked:not(.reorderable) .checkbox {
      grid-column: 1;
      grid-row: 1 / span 2;
      align-self: center;
  }

  .todo-row.stacked .title {
      grid-column: 2;
      grid-row: 1;
      font-size: 0.9rem;
  }

  .todo-row.stacked.reorderable .title {
      grid-column: 3;
  }

  .todo-row.stacked .pin-button {
      grid-column: 3;
      grid-row: 1 / span 2;
      align-self: center;
  }

  .todo-row.stacked.reorderable .pin-button {
      grid-column: 4;
  }

  .todo-row.stacked .meta {
      grid-column: 2;
      grid-row: 2;
      min-width: 0;
      gap: 0.4rem;
      flex-wrap: wrap;
  }

  .todo-row.stacked .sched-chip {
      flex-shrink: 1;
      max-width: 100%;
      white-space: normal;
  }

  .todo-row.stacked.reorderable .meta {
      grid-column: 3;
  }

  .todo-row.stacked .collection-pill {
    max-width: 10rem;
    font-size: 0.72rem;
    padding: 0.1rem 0.45rem;
  }

  .todo-row.stacked .btn-quick-add {
    display: none;
  }

  /* Board cards are narrow: let the title wrap rather than truncate, and
     keep the flag only when it is set (it toggles from the card itself). */
  .todo-row.stacked .title {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .todo-row.stacked .pin-button:not(.active) {
    display: none;
  }
</style>
