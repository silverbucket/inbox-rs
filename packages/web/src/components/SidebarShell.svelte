<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import type { Collection, CollectionGroup } from '@inbox-rs/rs-module';
  import AppFooter from './AppFooter.svelte';
  import UserMenu from './UserMenu.svelte';
  import SearchButton from './SearchButton.svelte';
  import LogoShield from './LogoShield.svelte';
  import ShortcutHelpButton from './ShortcutHelpButton.svelte';
  import { pageUsesFilters, type Page, type Route } from '../lib/route';
  import { autofocus, autofocusIf } from '../lib/actions';
  import {
    collectionDropTarget,
    groupDropTarget,
    startNativeDrag,
    watchCollectionPointerDrag,
  } from '../lib/collection-drop';
  import { type DndEvent, dragHandleZone, TRIGGERS } from 'svelte-dnd-action';
  import ReorderGrip from './ReorderGrip.svelte';
  import {
    sortedGroups,
    groupCollections,
    activeGroupIds,
    inactiveCollectionIds,
    toggleGroupFilter,
    soloGroupFilter,
    toggleCollectionFilter,
    enableCollectionFilter,
    soloCollectionFilter,
    moveCollectionToGroup,
    createCollection,
    storeGroup,
    items,
    reorderGroups,
    reorderGroupCollections,
    favoriteCollections,
    toggleFavoriteCollection,
    updateConfig,
  } from '../lib/stores';
  import { isSoloModifier, soloHint, soloModifierHeld } from '../lib/solo-modifier';
  import {
    COLLECTION_DRAG_MIME,
    collectionDragOverGroupId,
    draggingCollectionId,
    draggingItemId,
    requestedCollectionMove,
  } from '../lib/drag';
  import { showToast } from '../lib/toast';
  import { fileItem } from '../lib/triage-actions';
  import { randomPresetColor } from '../lib/constants';

  // bind:this on a Svelte 5 component yields its exports, not a class instance.
  type UserMenuHandle = { openConnectMenu: () => Promise<void> };

  let {
    route,
    navTo,
    navToCollection,
    onsearch,
    viewTodoCount,
    totalTodoCount,
    onaddgroup,
    onopensettings = () => {},
    onopenhelp = () => {},
    userMenu = $bindable(null),
    children,
  }: {
    route: Route;
    navTo: (page: Page) => void;
    /** Open a collection in focus mode (`#/collection/:id`). */
    navToCollection: (id: string) => void;
    /** Open the search page (or re-focus its field when already there). */
    onsearch: () => void;
    /** Open todos within the current group/collection focus (primary badge). */
    viewTodoCount: number;
    /** Total incomplete todos everywhere (greyed secondary badge). */
    totalTodoCount: number;
    onaddgroup: () => void;
    onopensettings?: (section?: import('../lib/settings-sections').SectionId) => void;
    onopenhelp?: () => void;
    userMenu?: UserMenuHandle | null;
    children: Snippet;
  } = $props();

  let collapsed = $state(readCollapsed());
  let isTouchDevice = $state(
    typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches ?? false),
  );
  $effect(() => {
    const mql = window.matchMedia?.('(pointer: coarse)');
    if (!mql) return;
    isTouchDevice = mql.matches;
    const handler = (e: MediaQueryListEvent) => {
      isTouchDevice = e.matches;
    };
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  });

  let expandedGroups = $state<Set<string>>(new Set());

  // What the hovered/focused control does, shown in the sidebar-head hint
  // slot — the same place drag and solo hints appear. The rows pack three
  // click semantics (dot = filter, name = open, group = filter) behind small
  // targets; this narrates them without adding any chrome to the rows.
  let hoverHint = $state<string | null>(null);
  const setHint = (text: string) => () => { hoverHint = text; };
  const clearHint = () => { hoverHint = null; };

  // Inline creation state — no modal, no page switch.
  let addingCollectionFor = $state<string | null>(null);
  let newCollectionName = $state('');
  let addingGroup = $state(false);
  let newGroupName = $state('');

  // Drag-to-file state.
  let dragOverColId = $state<string | null>(null);
  let justFiledColId = $state<string | null>(null);
  // Drag-a-collection-onto-a-group state.
  // Lives in a store, not local state: two gestures drive this highlight — the
  // native drag off a move button, and svelte-dnd-action's pointer drag off a
  // grip on the Collections page, which hit-tests the cursor from outside this
  // component. See `collectionDragOverGroupId`.
  let keyboardMoveCollectionId = $state<string | null>(null);
  let collectionMoveInFlight = $state(false);
  let springGroupId: string | null = null;
  let springTimer: ReturnType<typeof setTimeout> | null = null;

  // Note: no `dragDisabled` on the zones below, on touch or otherwise.
  // svelte-dnd-action keeps that flag in a *module-global* store, written by
  // every `dragHandleZone` as it mounts and updates, so a value set here does
  // not stay here — the Collections page renders inside this shell and its own
  // zone would fight over it, whichever rendered last winning. Reorder is
  // handle-driven anyway and `dragHandle` binds touchstart, so touch works.

  const groups = $derived($sortedGroups);
  const grouped = $derived($groupCollections);
  const activeGroups = $derived($activeGroupIds);
  const inactiveCols = $derived($inactiveCollectionIds);
  const hiddenCollectionCount = $derived(groups.reduce((n, g) => n + (grouped[g.id] ?? []).filter(c => activeGroups.has(g.id) && inactiveCols.has(c.id)).length, 0));
  const filtered = $derived(activeGroups.size < groups.length || hiddenCollectionCount > 0);
  async function clearFilters() {
    try {
      await updateConfig({ activeGroupFilters: undefined, inactiveCollectionFilters: [] });
    } catch (error) {
      console.error('Failed to clear filters', error);
      showToast('Couldn’t clear filters. Try again.');
    }
  }
  let filterControls = $state<HTMLElement>();
  async function openFilters() {
    collapsed = false;
    await tick();
    if (window.innerWidth <= 768) filterControls?.scrollIntoView({ block: 'start' });
  }
  const dragging = $derived($draggingItemId !== null);
  const movingCollection = $derived($draggingCollectionId !== null);
  // The plugins page has no groups to filter — the sidebar is
  // omitted entirely and the body grid must collapse to a single column.
  // Focus mode (page === 'collection') is a popup over the previous page,
  // so the shell keeps rendering that page's chrome untouched beneath it.
  const noSidebar = $derived(route.page === 'plugins');

  // Sidebar reorder state — groups and per-group collections.
  let dndGroups = $state<Array<CollectionGroup & { id: string }>>([]);
  let dndCollectionsByGroup = $state<Record<string, Array<Collection & { id: string }>>>({});
  $effect(() => {
    dndGroups = groups.map((g) => ({ ...g }));
    const next: Record<string, Array<Collection & { id: string }>> = {};
    for (const group of groups) {
      next[group.id] = (grouped[group.id] ?? []).map((c) => ({ ...c }));
    }
    dndCollectionsByGroup = next;
  });

  function handleGroupDndConsider(e: CustomEvent<{ items: Array<CollectionGroup & { id: string }> }>) {
    dndGroups = e.detail.items;
  }

  async function handleGroupDndFinalize(e: CustomEvent<{ items: Array<CollectionGroup & { id: string }> }>) {
    const previous = groups.map((g) => ({ ...g }));
    dndGroups = e.detail.items;
    try {
      await reorderGroups(dndGroups.map((g) => g.id));
    } catch (error) {
      console.error('Failed to reorder sidebar groups', error);
      dndGroups = previous;
    }
  }

  // A grip drag that leaves its own list and lands on another group's row moves
  // the collection there — the same gesture the Collections page has, in the
  // place it is most natural, since both rows are already in the sidebar. The
  // zone only ever reports "dropped outside of any" for it, so the cursor is
  // tracked alongside the drag and hit-tested against the group rows.
  let collectionPointerDrag: { collectionId: string; stop: () => string | null } | null = null;

  function makeCollectionConsider(groupId: string) {
    return (e: CustomEvent<DndEvent<Collection & { id: string }>>) => {
      const info = e.detail.info;
      if (info.trigger === TRIGGERS.DRAG_STARTED && info.id && !collectionPointerDrag) {
        collectionPointerDrag = {
          collectionId: info.id,
          // The group it already lives in is not a move target; leaving that
          // one unhighlighted is what says "this would do nothing".
          ...watchCollectionPointerDrag(info.id, {
            accepts: (candidate) => candidate !== groupId,
          }),
        };
      }
      dndCollectionsByGroup = { ...dndCollectionsByGroup, [groupId]: e.detail.items };
    };
  }

  function makeCollectionFinalize(groupId: string) {
    return async (e: CustomEvent<DndEvent<Collection & { id: string }>>) => {
      const drag = collectionPointerDrag;
      collectionPointerDrag = null;
      const droppedOnGroup = drag?.stop() ?? null;

      const previous = (grouped[groupId] ?? []).map((c) => ({ ...c }));

      // Dropped on another group's row: the zone has already reverted its own
      // order, so persisting `updated` would just rewrite what it was. Routed
      // through `moveCollection` for the expand, the toast and its Undo.
      if (drag && droppedOnGroup && droppedOnGroup !== groupId) {
        const destination = groups.find(({ id }) => id === droppedOnGroup);
        if (destination) {
          await moveCollection(drag.collectionId, destination);
          return;
        }
      }

      const updated = e.detail.items;
      dndCollectionsByGroup = { ...dndCollectionsByGroup, [groupId]: updated };
      try {
        await reorderGroupCollections(groupId, updated.map((c) => c.id));
      } catch (error) {
        console.error('Failed to reorder sidebar collections', error);
        dndCollectionsByGroup = { ...dndCollectionsByGroup, [groupId]: previous };
      }
    };
  }

  // A drag in flight when this unmounts would otherwise leave the watcher's
  // window listeners attached and `draggingCollectionId` set, which outlines
  // every group row for good. Only `finalize` calls `stop()`, and it never
  // arrives if the component goes first.
  onDestroy(() => {
    collectionPointerDrag?.stop();
    collectionPointerDrag = null;
  });

  function readCollapsed(): boolean {
    const mobile = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 768px)').matches;
    try {
      const stored = localStorage.getItem('inbox-rs:sidebar-collapsed');
      return stored === null ? !!mobile : stored === '1';
    } catch {
      return !!mobile;
    }
  }

  export function collapseSidebar() {
    if (!collapsed) toggleCollapsed();
  }

  function toggleCollapsed() {
    collapsed = !collapsed;
    try {
      localStorage.setItem('inbox-rs:sidebar-collapsed', collapsed ? '1' : '0');
    } catch {
      // storage blocked — collapse just won't persist across reloads
    }
  }

  function toggleGroupExpanded(id: string) {
    const next = new Set(expandedGroups);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expandedGroups = next;
  }

  function expandGroup(id: string) {
    if (expandedGroups.has(id)) return;
    expandedGroups = new Set(expandedGroups).add(id);
  }

  function isActive(page: Page): boolean {
    // Focus mode is a Collections sub-page; keep that tab lit so the user
    // knows which section they're in while the sidebar is hidden.
    if (page === 'collections' && route.page === 'collection') return true;
    return route.page === page;
  }

  function isGroupActive(group: CollectionGroup): boolean {
    return activeGroups.has(group.id);
  }

  function isCollectionActive(group: CollectionGroup, col: Collection): boolean {
    return activeGroups.has(group.id) && !inactiveCols.has(col.id);
  }

  function groupCount(group: CollectionGroup): number {
    return (grouped[group.id] ?? []).reduce(
      (n, c) => n + c.itemIds.length,
      0,
    );
  }

  async function onToggleGroup(e: MouseEvent, group: CollectionGroup) {
    try {
      if (isSoloModifier(e)) await soloGroupFilter(group.id);
      else await toggleGroupFilter(group.id);
    } catch (error) {
      console.error('Failed to toggle group filter', error);
    }
  }

  /** True when this group is the only one showing. */
  function isGroupSoloed(group: CollectionGroup): boolean {
    return activeGroups.size === 1 && activeGroups.has(group.id);
  }

  const soloing = $derived($soloModifierHeld && groups.length > 1);

  function groupTitle(group: CollectionGroup): string {
    if (soloing) {
      return isGroupSoloed(group) ? 'Show all groups' : `Show only ${group.name}`;
    }
    return isGroupActive(group) ? `Hide ${group.name}` : `Show ${group.name}`;
  }

  async function onToggleCollection(e: MouseEvent, group: CollectionGroup, col: Collection) {
    try {
      if (isSoloModifier(e)) {
        await soloCollectionFilter(col.id);
      } else if (isCollectionActive(group, col)) {
        // Currently visible → hide it (deny-list).
        await toggleCollectionFilter(col.id);
      } else {
        // Hidden → reveal it, activating the parent group if needed. When the
        // group was off, this shows only this collection (see the store fn).
        await enableCollectionFilter(col.id);
      }
    } catch (error) {
      console.error('Failed to toggle collection filter', error);
    }
  }

  // ── Inline collection creation ──────────────────────────────────────────
  function startAddCollection(group: CollectionGroup) {
    expandGroup(group.id);
    newCollectionName = '';
    addingCollectionFor = group.id;
  }

  function cancelAddCollection() {
    addingCollectionFor = null;
    newCollectionName = '';
  }

  async function submitCollection(group: CollectionGroup) {
    const name = newCollectionName.trim();
    if (!name) return;
    try {
      await createCollection({
        id: crypto.randomUUID(),
        name,
        itemIds: [],
        createdAt: new Date().toISOString(),
        color: randomPresetColor(),
        groupId: group.id,
      });
      // Keep the field open + cleared so several can be added in a row.
      newCollectionName = '';
    } catch (error) {
      console.error('Failed to create collection', error);
    }
  }

  // ── Inline group creation ───────────────────────────────────────────────
  function startAddGroup() {
    newGroupName = '';
    addingGroup = true;
  }

  function cancelAddGroup() {
    addingGroup = false;
    newGroupName = '';
  }

  async function submitGroup() {
    const name = newGroupName.trim();
    if (!name) return;
    try {
      await storeGroup({
        id: crypto.randomUUID(),
        name,
        collectionIds: [],
        createdAt: new Date().toISOString(),
        color: randomPresetColor(),
      });
      newGroupName = '';
      addingGroup = false;
    } catch (error) {
      console.error('Failed to create group', error);
    }
  }

  // ── Drag an inbox item onto a collection to file it ──────────────────────
  // The whole row is the target (see `collectionDropTarget`), so this only has
  // to track which row is lit and do the move.
  function setColHover(col: Collection, isOver: boolean) {
    if (isOver) dragOverColId = col.id;
    else if (dragOverColId === col.id) dragOverColId = null;
  }

  async function fileItemInto(id: string, col: Collection) {
    dragOverColId = null;
    clearSpring();
    draggingItemId.set(null);
    const item = id ? get(items)[id] : undefined;
    if (!item || !(await fileItem(item, col))) return;
    justFiledColId = col.id;
    setTimeout(() => {
      if (justFiledColId === col.id) justFiledColId = null;
    }, 1000);
  }

  // ── Drag a collection onto a group to move it there ──────────────────────
  // Separate gesture from the reorder grip so both are available: the grip runs
  // svelte-dnd-action's pointer drag to reorder within the group, and dragging
  // the row body is a native drag that lands on a group row. They can't collide
  // because svelte-dnd-action ignores mousedown on nested form controls (the
  // row body is a <button>), so the grip is the only thing that starts a
  // reorder.
  function onCollectionDragStart(e: DragEvent, col: Collection) {
    if (collectionMoveInFlight) {
      e.preventDefault();
      return;
    }
    const started = startNativeDrag(e, {
      mime: COLLECTION_DRAG_MIME,
      id: col.id,
      label: col.name,
    });
    if (started) draggingCollectionId.set(col.id);
  }

  function onCollectionDragEnd() {
    draggingCollectionId.set(null);
    collectionDragOverGroupId.set(null);
  }

  function setGroupHover(group: CollectionGroup, isOver: boolean) {
    if (isOver) collectionDragOverGroupId.set(group.id);
    else if ($collectionDragOverGroupId === group.id) collectionDragOverGroupId.set(null);
  }

  /** A group is a target for the dragged collection unless it already holds it. */
  function acceptsDraggedCollection(group: CollectionGroup): boolean {
    const id = $draggingCollectionId;
    if (!id) return false;
    return !(grouped[group.id] ?? []).some((col) => col.id === id);
  }

  async function onGroupDropCollection(collectionId: string, group: CollectionGroup) {
    draggingCollectionId.set(null);
    collectionDragOverGroupId.set(null);
    await moveCollection(collectionId, group);
  }

  // Spring-loaded groups: hovering a dragged item over a collapsed group
  // auto-expands it after a beat so you can reach a nested collection without
  // opening it first. Groups themselves are never drop targets.
  function clearSpring() {
    if (springTimer) clearTimeout(springTimer);
    springTimer = null;
    springGroupId = null;
  }

  // A drag hovering a collapsed group when the shell is torn down (e.g. layout
  // switch to Classic) would otherwise leave the pending timer to fire
  // expandGroup on a destroyed instance.
  onDestroy(clearSpring);

  function onGroupDragOver(group: CollectionGroup) {
    if (!dragging || expandedGroups.has(group.id)) return;
    if (springGroupId === group.id) return;
    clearSpring();
    springGroupId = group.id;
    springTimer = setTimeout(() => {
      expandGroup(group.id);
      clearSpring();
    }, 550);
  }

  function onGroupDragLeave(group: CollectionGroup) {
    if (springGroupId === group.id) clearSpring();
  }

  function toggleKeyboardMove(collectionId: string) {
    keyboardMoveCollectionId = keyboardMoveCollectionId === collectionId ? null : collectionId;
  }

  function closeKeyboardMove(collectionId: string) {
    keyboardMoveCollectionId = null;
    requestAnimationFrame(() => {
      document.getElementById(`collection-move-handle-${collectionId}`)?.focus();
    });
  }

  async function moveCollection(collectionId: string, group: CollectionGroup) {
    if (collectionMoveInFlight) return;
    const sourceGroup = groups.find((candidate) =>
      (grouped[candidate.id] ?? []).some(({ id }) => id === collectionId),
    );
    const collection = (grouped[sourceGroup?.id ?? ''] ?? []).find(({ id }) => id === collectionId);
    keyboardMoveCollectionId = null;
    if (!collection || sourceGroup?.id === group.id) return;
    collectionMoveInFlight = true;
    try {
      await moveCollectionToGroup(collectionId, group.id);
      expandGroup(group.id);
      showToast(`Moved ${collection.name} to ${group.name}`, {
        label: 'Undo',
        run: () => {
          if (!sourceGroup || collectionMoveInFlight) return;
          // This toast can outlive a subsequent move. Only reverse the move
          // that created it; never overwrite the collection's newer home.
          if (!(grouped[group.id] ?? []).some(({ id }) => id === collectionId)) return;
          collectionMoveInFlight = true;
          void moveCollectionToGroup(collectionId, sourceGroup.id)
            .catch(() => {
              showToast("Couldn't undo the collection move.");
            })
            .finally(() => {
              collectionMoveInFlight = false;
            });
        },
      });
    } catch (error) {
      console.error('Failed to move collection to group', error);
      showToast(`Couldn't move ${collection.name}.`);
    } finally {
      collectionMoveInFlight = false;
    }
  }

  // A collection dropped on a group row from the Collections page arrives here
  // rather than moving itself, so it gets the same expand + toast + Undo as one
  // moved from the sidebar. See `requestedCollectionMove`.
  let lastHandledMove = -1;
  $effect(() => {
    const request = $requestedCollectionMove;
    if (!request || request.nonce === lastHandledMove) return;
    lastHandledMove = request.nonce;
    const destination = groups.find(({ id }) => id === request.groupId);
    if (destination) void moveCollection(request.collectionId, destination);
  });

  /** Favourite collections, pinned above the groups (see stores). */
  const favorites = $derived($favoriteCollections);

  /** ⌘/Ctrl-click on a favourite solos it, like the collection rows below. */
  async function soloFavorite(col: Collection) {
    try {
      await soloCollectionFilter(col.id);
    } catch (error) {
      console.error('Failed to toggle collection filter', error);
    }
  }

  async function unfavorite(col: Collection) {
    try {
      await toggleFavoriteCollection(col.id);
    } catch (error) {
      console.error('Failed to update favourites', error);
      showToast('Couldn’t update favourites');
    }
  }
</script>

<header>
  <div class="header-inner">
    {#if !noSidebar}
      <button
        class="sidebar-toggle"
        type="button"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-pressed={!collapsed}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        onclick={toggleCollapsed}
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
      </button>
    {/if}
    <div class="brand">
      <a class="brand-link" href="#/">
        <h1 class="sr-only">Inbox RS</h1>
        <span class="brand-logo" aria-hidden="true"><LogoShield /></span>
      </a>
    </div>
    <nav class="header-nav" aria-label="Primary">
      <button
        type="button"
        class:active={isActive('inbox')}
        aria-current={isActive('inbox') ? 'page' : undefined}
        onclick={() => navTo('inbox')}
      >Inbox</button>
      <button
        type="button"
        class:active={isActive('todos')}
        aria-current={isActive('todos') ? 'page' : undefined}
        onclick={() => navTo('todos')}
      >
        Todos
        {#if viewTodoCount > 0}
          <span class="nav-badge" title="{viewTodoCount} open todos in this view" aria-label="{viewTodoCount} open todos in this view">{viewTodoCount}</span>
        {/if}
        {#if totalTodoCount > viewTodoCount}
          <span class="nav-badge-total" title="{totalTodoCount} incomplete todos in total" aria-label="{totalTodoCount} incomplete todos in total">/ {totalTodoCount}</span>
        {/if}
      </button>
      <button
        type="button"
        class:active={isActive('collections')}
        aria-current={isActive('collections') ? 'page' : undefined}
        onclick={() => navTo('collections')}
      >Collections</button>
    </nav>
    <div class="header-right">
      <SearchButton active={isActive('search')} onclick={onsearch} />
      <ShortcutHelpButton onclick={onopenhelp} />
      <UserMenu bind:this={userMenu} {onopensettings} />
    </div>
  </div>
</header>

<div class="body" class:sidebar-collapsed={collapsed} class:no-sidebar={noSidebar}>
  {#if !noSidebar}
    <aside
      class="sidebar"
      class:collapsed
      class:dragging
      aria-label="Groups and collections"
    >
    <div class="sidebar-scroll" bind:this={filterControls}>
      {#if collapsed}
        <div class="rail">
          <button
            class="rail-expand"
            type="button"
            aria-label="Expand sidebar"
            title="Expand sidebar"
            onclick={toggleCollapsed}
          >
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          {#each groups as group (group.id)}
            {@const groupActive = isGroupActive(group)}
            <button
              class="rail-dot"
              class:inactive={!groupActive}
              type="button"
              style="--entity-color: {group.color || 'var(--accent)'}"
              aria-pressed={groupActive}
              title={groupTitle(group)}
              onclick={(e) => onToggleGroup(e, group)}
            >
              <span class="dot"></span>
            </button>
          {/each}
        </div>
      {:else}
        {#if favorites.length > 0}
          <section class="favorites" aria-labelledby="favorites-title">
            <div class="sidebar-head">
              <span class="sidebar-title" id="favorites-title">Favorites</span>
            </div>
            <ul class="favorites-list" role="list">
              {#each favorites as col (col.id)}
                <li
                  class="favorite-row"
                  class:filing={dragging}
                  class:drop-over={dragOverColId === col.id}
                  style="--entity-color: {col.color || 'var(--accent)'}"
                  use:collectionDropTarget={{
                    ondrop: (itemId) => void fileItemInto(itemId, col),
                    onhover: (isOver) => setColHover(col, isOver),
                  }}
                >
                  <button
                    type="button"
                    class="fav-star"
                    aria-label="Remove {col.name} from favourites"
                    title="Remove from favourites"
                    onclick={() => unfavorite(col)}
                  >
                    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24"><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6L3.2 9.4l6.1-.8z"></path></svg>
                  </button>
                  <button
                    type="button"
                    class="entity collection-entity"
                    title={soloing ? `Show only ${col.name}` : `Open ${col.name}`}
                    onclick={(e) => {
                      if (isSoloModifier(e)) void soloFavorite(col);
                      else navToCollection(col.id);
                    }}
                  >
                    <span class="fav-dot" aria-hidden="true"></span>
                    <span class="entity-name">{col.name}</span>
                    <span class="count">{col.itemIds.length}</span>
                  </button>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        <div class="sidebar-head">
          <!-- The hint takes the header's slot rather than adding a line, so
               holding the modifier doesn't shove the group list down. -->
          {#if dragging}
            <span class="filing">Drop on a collection</span>
          {:else if movingCollection}
            <span class="filing">Drop on a group</span>
          {:else if soloing}
            <span class="solo-hint">{soloHint}</span>
          {:else if hoverHint}
            <span class="solo-hint">{hoverHint}</span>
          {:else}
            <span class="sidebar-title">Groups</span>
          {/if}
          <button
            class="add-group-btn"
            hidden={groups.length === 0}
            type="button"
            onclick={startAddGroup}
            title="New group"
            aria-label="New group"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
        </div>

        {#if groups.length === 0 && !addingGroup}
          <p class="sidebar-empty-hint">Keep related collections together with groups for work, home, or anything else.</p>
          <button type="button" class="empty-cta" onclick={startAddGroup}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            Create your first group
          </button>
        {:else}
          <div class="groups">
            <div
              class="groups-dnd"
              use:dragHandleZone={{
                items: dndGroups,
                flipDurationMs: isTouchDevice ? 0 : 200,
                dropTargetStyle: {},
                type: 'sidebar-groups',
                // The zone container is not itself an interactive control, and
                // the grips carry the keyboard flow. Left at the library's
                // default of 0 it becomes a tab stop with nothing to show for
                // it, one per expanded group.
                zoneTabIndex: -1,
                // Track the cursor, not the centre of the dragged element. An
                // expanded group is several times taller than a collapsed one,
                // and centre-tracking means its centre leaves the zone long
                // before the cursor does — the library then reports
                // "droppedOutsideOfAny" and silently reverts the reorder.
                useCursorForDetection: true,
              }}
              onconsider={handleGroupDndConsider}
              onfinalize={handleGroupDndFinalize}
            >
              {#each dndGroups as group (group.id)}
              {@const cols = dndCollectionsByGroup[group.id] ?? []}
              {@const groupActive = isGroupActive(group)}
              {@const groupOpen = expandedGroups.has(group.id)}
              <div
                class="group"
                data-group-id={group.id}
              >
                <!-- Also the drop target for a collection dragged out of
                     another group. Children go pointer-transparent for the
                     duration so the row stays the only hit-test target and the
                     drag can't retarget onto the chevron or a badge. -->
                <div
                  class="group-row"
                  class:collection-drop-target={acceptsDraggedCollection(group)}
                  class:collection-drop-over={$collectionDragOverGroupId === group.id}
                  role="presentation"
                  ondragover={() => onGroupDragOver(group)}
                  ondragleave={() => onGroupDragLeave(group)}
                  use:groupDropTarget={{
                    ondrop: (colId) => void onGroupDropCollection(colId, group),
                    onhover: (isOver) => setGroupHover(group, isOver),
                    enabled: acceptsDraggedCollection(group),
                  }}
                >
                  <button
                    class="chevron"
                    type="button"
                    aria-label={groupOpen ? `Collapse ${group.name}` : `Expand ${group.name}`}
                    aria-expanded={groupOpen}
                    disabled={cols.length === 0}
                    onclick={() => toggleGroupExpanded(group.id)}
                  >
                    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="transform: rotate({groupOpen ? 90 : 0}deg)"><polyline points="9 18 15 12 9 6"/></svg>
                  </button>
                  <button
                    class="entity group-entity"
                    class:inactive={!groupActive}
                    class:soloing
                    type="button"
                    style="--entity-color: {group.color || 'var(--accent)'}"
                    aria-pressed={groupActive}
                    title={groupTitle(group)}
                    onclick={(e) => onToggleGroup(e, group)}
                    onmouseenter={setHint('Show / hide this group in your lists')}
                    onmouseleave={clearHint}
                    onfocus={setHint('Show / hide this group in your lists')}
                    onblur={clearHint}
                  >
                    <span class="dot"></span>
                    <span class="entity-name">{group.name}</span>
                    <span class="count">{groupCount(group)}</span>
                  </button>
                  <!-- Grip then action button, the same order and the same
                       widths as a collection row below, so both grips line up
                       in one column down the right edge. -->
                  <ReorderGrip label="Drag to reorder {group.name}" />
                  <button
                    class="row-add"
                    type="button"
                    title={`Add collection to ${group.name}`}
                    aria-label={`Add collection to ${group.name}`}
                    onclick={() => startAddCollection(group)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                  </button>
                </div>

                {#if groupOpen}
                  <div class="collections">
                    {#if cols.length === 0 && addingCollectionFor !== group.id}
                      <p class="collections-empty">No collections</p>
                    {:else if cols.length > 0}
                      <div
                        class="collections-dnd"
                        use:dragHandleZone={{
                          items: cols,
                          flipDurationMs: isTouchDevice ? 0 : 200,
                          dropTargetStyle: {},
                          type: `sidebar-cols-${group.id}`,
                          useCursorForDetection: true,
                          zoneTabIndex: -1,
                        }}
                        onconsider={makeCollectionConsider(group.id)}
                        onfinalize={makeCollectionFinalize(group.id)}
                      >
                        {#each cols as col (col.id)}
                          {@const colActive = isCollectionActive(group, col)}
                          <!-- The drop target is the whole row, not the name
                               button: the row also holds a reorder grip and a
                               move button, and a user aiming at any of them
                               must still be able to drop. Children are made
                               pointer-transparent while a filing drag is in
                               flight (see `.filing` below) so drag events
                               never retarget mid-gesture.

                               The row is also the zone's direct child, so it
                               has to stay 1:1 with `cols` — which is why the
                               "Move to" menu lives *inside* it rather than as
                               a sibling. Hoisting the menu out of the loop put
                               it below the last collection in the group,
                               nowhere near the row it belongs to. -->
                          <div
                            class="collection-drag-row"
                            class:filing={dragging}
                            class:drop-over={dragOverColId === col.id}
                            class:just-filed={justFiledColId === col.id}
                            style="--entity-color: {col.color || group.color || 'var(--accent)'}"
                            use:collectionDropTarget={{
                              ondrop: (itemId) => void fileItemInto(itemId, col),
                              onhover: (isOver) => setColHover(col, isOver),
                            }}
                          >
                            <div class="collection-row-main">
                              <!-- The row splits into two controls: the dot is
                                   the show/hide filter toggle (checkbox
                                   semantics, so it carries aria-pressed) and
                                   the name opens the collection in focus mode
                                   — the sidebar convention everywhere else:
                                   click a thing to go to it. ⌘/Ctrl-click on
                                   the name still solos, matching the group
                                   rows. -->
                              <button
                                class="dot-toggle"
                                class:inactive={!colActive}
                                type="button"
                                aria-pressed={colActive}
                                title={colActive ? `Hide ${col.name}` : `Show ${col.name}`}
                                aria-label={colActive ? `Hide ${col.name}` : `Show ${col.name}`}
                                onclick={(e) => onToggleCollection(e, group, col)}
                                onmouseenter={setHint('Show / hide in your lists')}
                                onmouseleave={clearHint}
                                onfocus={setHint('Show / hide in your lists')}
                                onblur={clearHint}
                              >
                                <span class="dot"></span>
                              </button>
                              <button
                                class="entity collection-entity"
                                class:inactive={!colActive}
                                class:being-moved={$draggingCollectionId === col.id}
                                type="button"
                                title={soloing ? `Show only ${col.name}` : `Open ${col.name}`}
                                onclick={(e) => {
                                  if (isSoloModifier(e)) void onToggleCollection(e, group, col);
                                  else navToCollection(col.id);
                                }}
                                onmouseenter={setHint('Open this collection')}
                                onmouseleave={clearHint}
                                onfocus={setHint('Open this collection')}
                                onblur={clearHint}
                              >
                                <span class="entity-name">{col.name}</span>
                                <svg class="open-arrow" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                                <span class="count">{col.itemIds.length}</span>
                              </button>
                              <ReorderGrip label="Drag to reorder {col.name}" />
                              <!-- Both halves of "move to another group" live
                                   on this one button: drag it onto a group
                                   row, or click it for the menu.

                                   Deliberately not on the row body. A native
                                   drag source suppresses the click once the
                                   pointer travels ~3px, and the row body's
                                   click is the show/hide filter toggle — the
                                   most-used control in the sidebar. Making it
                                   draggable both ate that click and let a
                                   ~56px slip onto a neighbouring group row
                                   move the collection with no warning. -->
                              <button
                                type="button"
                                id={`collection-move-handle-${col.id}`}
                                class="collection-move-btn"
                                draggable="true"
                                title={`Drag ${col.name} onto a group, or click to choose one`}
                                aria-label={`Move ${col.name} to another group`}
                                aria-expanded={keyboardMoveCollectionId === col.id}
                                disabled={collectionMoveInFlight}
                                onclick={() => toggleKeyboardMove(col.id)}
                                ondragstart={(e) => onCollectionDragStart(e, col)}
                                ondragend={onCollectionDragEnd}
                              >
                                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                                  <line x1="12" y1="11" x2="12" y2="17"></line>
                                  <polyline points="9 14 12 11 15 14"></polyline>
                                </svg>
                              </button>
                            </div>
                            {#if keyboardMoveCollectionId === col.id}
                              <div
                                class="collection-move-menu"
                                role="group"
                                aria-label={`Move ${col.name} to group`}
                                onkeydown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    closeKeyboardMove(col.id);
                                  }
                                }}
                              >
                                <span class="move-menu-label">Move to</span>
                                {#each groups.filter(({ id }) => id !== group.id) as destination, index (destination.id)}
                                  <button
                                    type="button"
                                    use:autofocusIf={index === 0}
                                    disabled={collectionMoveInFlight}
                                    onclick={() => void moveCollection(col.id, destination)}
                                  >{destination.name}</button>
                                {/each}
                                <button type="button" class="move-menu-cancel" onclick={() => closeKeyboardMove(col.id)}>
                                  Cancel
                                </button>
                              </div>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}

                    {#if addingCollectionFor === group.id}
                      <div class="inline-add">
                        <span class="dot" style="background: var(--text-muted)"></span>
                        <input
                          use:autofocus
                          bind:value={newCollectionName}
                          placeholder="Name a collection…"
                          onkeydown={(e) => {
                            if (e.key === 'Enter') { e.preventDefault(); void submitCollection(group); }
                            else if (e.key === 'Escape') { e.preventDefault(); cancelAddCollection(); }
                          }}
                          onblur={cancelAddCollection}
                        />
                        <span class="inline-hint">↵ add · esc</span>
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>
            {/each}
            </div>

            {#if addingGroup}
              <div class="inline-add inline-add--group">
                <span class="dot" style="background: var(--text-muted)"></span>
                <input
                  use:autofocus
                  bind:value={newGroupName}
                  placeholder="Name a group…"
                  onkeydown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void submitGroup(); }
                    else if (e.key === 'Escape') { e.preventDefault(); cancelAddGroup(); }
                  }}
                  onblur={cancelAddGroup}
                />
                <span class="inline-hint">↵ add · esc</span>
              </div>
            {:else}
              <button type="button" class="new-group" onclick={startAddGroup}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                New group
              </button>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
    </aside>
  {/if}

  <main>
    {#if pageUsesFilters(route.page) && filtered}
      <div class="filter-scope" role="group" aria-label="Current filters">
        <button type="button" class="scope-change" onclick={openFilters} aria-label="Change filters">
          Filtered · {activeGroups.size} of {groups.length} groups{hiddenCollectionCount ? ` · ${hiddenCollectionCount} collections hidden` : ''} ▾
        </button>
        <button type="button" class="scope-reset" onclick={clearFilters}>Show all</button>
      </div>
    {/if}
    {@render children()}

    <!-- Inside <main>, not below the grid: the sidebar rail must run to the
         very bottom of the page, so the footer belongs to the content column. -->
    <footer class="app-footer">
      <AppFooter pluginsActive={isActive('plugins')} />
    </footer>
  </main>
</div>

<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  /* ── Header ── */
  header {
    /* Scrolls with the page — the sidebar below sticks, the header does
       not. Positioned only so its menus stack above the sidebar. */
    position: relative;
    z-index: 100;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    width: 100%;
  }

  .header-inner {
    padding: 1.1rem 1.5rem;
    display: flex;
    align-items: center;
    gap: 1rem;
  }

  .sidebar-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    border: 1px solid var(--border);
    border-radius: 50%;
    background: var(--surface);
    color: var(--text-muted);
    cursor: pointer;
    transition: color 150ms, border-color 150ms, background 150ms;
  }

  .sidebar-toggle:hover {
    color: var(--text);
    border-color: color-mix(in srgb, var(--accent) 50%, var(--border));
  }

  .brand {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }

  .brand-link {
    display: flex;
    align-items: center;
    color: inherit;
  }

  .brand-logo {
    display: inline-flex;
    height: 38px;
    width: auto;
  }

  .brand-logo :global(svg) {
    height: 38px;
    width: auto;
  }

  .header-nav {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
    background: var(--surface);
    flex-shrink: 0;
  }

  .header-nav button {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 2.75rem;
    padding: 0 1.1rem;
    border-radius: 999px;
    background: none;
    border: none;
    color: var(--text-muted);
    font-size: 0.92rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background 180ms ease, color 180ms ease;
  }

  .header-nav button:hover {
    color: var(--text);
  }

  .header-nav button.active {
    color: var(--accent-text);
    background: var(--accent-subtle);
  }

  .nav-badge {
    font-size: 0.65rem;
    font-weight: 700;
    color: white;
    background: var(--accent);
    min-width: 18px;
    height: 18px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 5px;
    line-height: 1;
  }

  /* Greyed total-incomplete count, shown after the accent pill when the
     current view hides some todos. Muted so it reads as secondary. */
  .nav-badge-total {
    font-size: 0.62rem;
    font-weight: 600;
    color: var(--text-muted);
    margin-left: 3px;
    line-height: 1;
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex-shrink: 0;
    margin-left: auto;
  }

  /* ── Body: sidebar + main ── */
  .body {
    width: 100%;
    flex: 1;
    display: grid;
    grid-template-columns: 268px minmax(0, 1fr);
    align-items: start;
  }

  .body.sidebar-collapsed {
    grid-template-columns: 60px minmax(0, 1fr);
  }

  /* No sidebar rendered (plugins page): without this, <main> would land in
     the narrow first track and squeeze the whole page against the left edge. */
  .body.no-sidebar,
  .body.no-sidebar.sidebar-collapsed {
    grid-template-columns: minmax(0, 1fr);
  }

  /* ── Sidebar ── */
  .sidebar {
    border-right: 1px solid var(--border);
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--accent) 3%, var(--sidebar-bg)),
      var(--sidebar-bg)
    );
  }

  /* The sidebar's content and padding live in this inner box, which on
     desktop is the sticky, independently scrolling part (see below). */
  .sidebar-scroll {
    padding: 1rem 0.65rem 1rem 1rem;
  }

  .sidebar.collapsed .sidebar-scroll {
    padding: 0.85rem 0.5rem;
  }

  .rail {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.35rem;
  }

  .rail-expand {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    margin-bottom: 0.35rem;
    border: 1px solid var(--border);
    border-radius: 0.6rem;
    background: var(--surface);
    color: var(--text-muted);
    cursor: pointer;
  }

  .rail-expand:hover {
    color: var(--text);
    border-color: color-mix(in srgb, var(--accent) 50%, var(--border));
  }

  /* Collapsed rail: a group is a colour circle — full when active, faded when
     switched off. Click to toggle, same as the expanded row. */
  .rail-dot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border: none;
    border-radius: 50%;
    background: none;
    cursor: pointer;
    transition: background 150ms;
  }

  .rail-dot:hover {
    background: var(--surface-hover);
  }

  .filing {
    min-width: 0;
    overflow: hidden;
    font-size: 0.7rem;
    font-weight: 700;
    color: var(--accent-text);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sidebar-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 0.25rem;
    margin-bottom: 0.5rem;
  }

  .favorites {
    margin-bottom: 0.9rem;
    padding-bottom: 0.75rem;
    border-bottom: 1px solid var(--border);
  }

  .favorites-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .favorite-row {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    border-radius: 0.5rem;
  }

  .favorite-row.drop-over {
    background: color-mix(in srgb, var(--entity-color) 18%, transparent);
  }

  .fav-star {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.6rem;
    height: 1.9rem;
    border: none;
    background: none;
    border-radius: 0.4rem;
    cursor: pointer;
    flex-shrink: 0;
  }

  .fav-star svg {
    fill: var(--favorite);
    stroke: var(--favorite);
    stroke-width: 1.5;
  }

  .fav-star:hover {
    background: var(--surface-hover);
  }

  .fav-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 999px;
    background: var(--entity-color);
    flex-shrink: 0;
  }

  .sidebar-empty-hint {
    padding: 0.5rem 0.25rem 1rem;
    font-size: 0.85rem;
    color: var(--text-muted);
    line-height: 1.6;
  }
  .add-group-btn[hidden] { display: none; }
  .sidebar-title {
    font-size: 0.68rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }

  /* Mixed-case and unspaced (unlike .sidebar-title) so the full sentence fits
     the 268px rail without truncating. */
  .solo-hint {
    font-size: 0.7rem;
    font-weight: 600;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  /* Held-modifier hover means "solo", not "toggle" — neutral outline instead of
     the tint that previews the toggle. */
  .group-entity.soloing:hover {
    background: color-mix(in srgb, var(--entity-color) 12%, transparent);
    box-shadow: inset 0 0 0 1px var(--entity-color);
  }

  .add-group-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 999px;
    border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border) 70%);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    color: var(--accent-text);
    cursor: pointer;
    transition: background 150ms, transform 150ms;
  }

  .add-group-btn:hover {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    transform: scale(1.05);
  }

  .groups {
    display: flex;
    flex-direction: column;
    gap: 0.05rem;
  }

  /* Slack below the last row so dragging a little past it still counts as
     "inside the zone". svelte-dnd-action reverts a drop that lands outside the
     zone, and releasing just past the final row is the natural way to move
     something to the end of a list. Dropping well clear of the list still
     cancels, which is the conventional behaviour. */
  .groups-dnd,
  .collections-dnd {
    padding-bottom: 1.25rem;
  }

  .group-row {
    display: flex;
    align-items: center;
    gap: 0.05rem;
    border-radius: 0.5rem;
  }

  .group-row:hover {
    background: var(--surface-hover);
  }

  .chevron {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 28px;
    flex-shrink: 0;
    border: none;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
    border-radius: 6px;
  }

  .chevron svg {
    transition: transform 160ms ease;
  }

  .chevron:disabled {
    opacity: 0.25;
    cursor: default;
  }

  .entity {
    flex: 1 1 auto;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 1.9rem;
    padding: 0 0.55rem;
    border: 1px solid transparent;
    border-radius: 0.5rem;
    background: none;
    color: var(--text);
    font-size: 0.9rem;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    transition: background 150ms, color 150ms, opacity 150ms;
  }

  .entity:hover {
    background: var(--surface-hover);
  }

  .group-entity {
    font-weight: 700;
  }

  /* The row is a column: the controls, and the "Move to" menu underneath when
     it's open. The menu has to live in here because the row is the drop
     zone's direct child and those must stay 1:1 with the collections. */
  .collection-drag-row {
    display: flex;
    flex-direction: column;
    margin-left: 1.55rem;
  }

  /* Same gap as `.group-row`, so the grip and the action button beside it land
     on exactly the same two columns in both kinds of row. */
  .collection-row-main {
    display: flex;
    align-items: center;
    gap: 0.05rem;
  }

  /* Grips follow the sidebar's existing rule for secondary controls (see
     `.row-add`): quiet until you're on the row, always on for touch, and
     always on while focused so they're reachable by keyboard. They hold their
     space either way, so revealing one never shifts the row. */
  .group-row:hover,
  .group-row:focus-within,
  .collection-drag-row:hover,
  .collection-drag-row:focus-within {
    --row-action-opacity: 1;
  }

  .group-row,
  .collection-drag-row {
    --row-action-color: var(--entity-color, var(--accent));
  }

  @media (hover: none) {
    .group-row,
    .collection-drag-row {
      --row-action-opacity: 1;
    }
  }

  .collection-entity {
    font-weight: 500;
    font-size: 0.86rem;
  }

  /* Slides in on hover/focus to say the name is a door, not a label —
     the row's other controls are toggles, so the distinction matters. */
  .collection-entity .open-arrow {
    flex-shrink: 0;
    color: var(--entity-color, var(--accent));
    opacity: 0;
    transform: translateX(-4px);
    transition: opacity 150ms, transform 150ms;
  }

  .collection-entity:hover .open-arrow,
  .collection-entity:focus-visible .open-arrow {
    opacity: 1;
    transform: translateX(0);
  }

  /* The filter half of a collection row — just the dot, sized to the same
     hit target as the grip and move button beside the name. Its state reads
     at rest, no hover needed: filled dot = shown in your lists, hollow
     outline = hidden. */
  .dot-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    min-height: 1.9rem;
    flex: 0 0 24px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 0.5rem;
    background: none;
    cursor: pointer;
    transition: background 150ms, opacity 150ms;
  }

  .dot-toggle:hover {
    background: var(--surface-hover);
  }

  .dot-toggle.inactive {
    opacity: 1;
  }

  /* Reveals on the same rule as the grip beside it, so a resting collection
     row is just its dot, name and count. Pinned on while its menu is open. */
  .collection-move-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    min-height: 1.9rem;
    flex: 0 0 24px;
    padding: 0;
    border: none;
    border-radius: 0.35rem;
    background: none;
    color: var(--text-muted);
    cursor: pointer;
    opacity: var(--row-action-opacity, 0);
    transition: opacity 150ms, color 150ms, background 150ms;
  }

  .collection-move-btn[aria-expanded='true'] {
    opacity: 1;
  }

  .collection-move-btn:hover,
  .collection-move-btn:focus-visible {
    color: var(--entity-color);
    background: var(--surface-hover);
    opacity: 1;
  }

  /* Sits directly under the row it belongs to. The row already carries the
     collection indent, so no left margin of its own. */
  .collection-move-menu {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
    margin: 0.15rem 0 0.35rem;
    padding: 0.45rem;
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    background: var(--surface);
  }

  .move-menu-label {
    width: 100%;
    color: var(--text-muted);
    font-size: 0.68rem;
    font-weight: 700;
    text-transform: uppercase;
  }

  .collection-move-menu button {
    padding: 0.25rem 0.5rem;
    border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
    color: var(--text);
    font: inherit;
    font-size: 0.76rem;
    cursor: pointer;
  }

  .collection-move-menu button:hover,
  .collection-move-menu button:focus-visible {
    border-color: var(--accent);
    outline: none;
  }

  .collection-move-menu .move-menu-cancel {
    border-color: var(--border);
    background: none;
    color: var(--text-muted);
  }

  .entity.inactive {
    color: var(--text-muted);
  }

  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--entity-color);
    flex-shrink: 0;
  }

  /* Dot-toggle dot states — declared after the base `.dot` for the same
     descending-specificity reason as `.rail-dot .dot` below. */
  .dot-toggle .dot {
    transition: box-shadow 150ms, background 150ms, transform 150ms;
  }

  /* A halo on hover says "this responds to you" — the same cue the collapsed
     rail dots carry. */
  .dot-toggle:hover .dot,
  .dot-toggle:focus-visible .dot {
    transform: scale(1.15);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--entity-color) 22%, transparent);
  }

  .dot-toggle.inactive .dot {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--entity-color);
  }

  .dot-toggle.inactive:hover .dot,
  .dot-toggle.inactive:focus-visible .dot {
    box-shadow:
      inset 0 0 0 1.5px var(--entity-color),
      0 0 0 3px color-mix(in srgb, var(--entity-color) 22%, transparent);
  }

  /* Larger dot for the collapsed rail (declared after the base `.dot` so the
     higher-specificity selector wins without a descending-specificity lint). */
  .rail-dot .dot {
    width: 14px;
    height: 14px;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--entity-color) 18%, transparent);
  }

  .rail-dot.inactive .dot {
    background: transparent;
    box-shadow: inset 0 0 0 2px var(--entity-color);
  }

  .entity-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count {
    margin-left: auto;
    font-size: 0.72rem;
    font-weight: 700;
    color: var(--text-muted);
  }

  .group-entity .count {
    background: var(--surface-hover);
    border-radius: 999px;
    padding: 0 0.4rem;
  }

  /* Reveal the per-group add button on hover only, to keep things quiet. */
  .row-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border: none;
    background: none;
    color: var(--text-muted);
    border-radius: 6px;
    cursor: pointer;
    opacity: 0;
    transition: opacity 150ms, color 150ms, background 150ms;
  }

  .group-row:hover .row-add,
  .row-add:focus-visible {
    opacity: 1;
  }

  .row-add:hover {
    color: var(--accent-text);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }

  .collections {
    display: flex;
    flex-direction: column;
    gap: 0.05rem;
    padding: 0.05rem 0 0.35rem;
  }

  .collections-empty {
    margin: 0;
    padding: 0.2rem 0 0.2rem 1.9rem;
    font-size: 0.8rem;
    color: var(--text-muted);
    font-style: italic;
  }

  /* ── Drag-to-file affordances ──
     Everything here is deliberately layout-neutral: no transform, no size
     change, and nothing appearing or disappearing inside the row. A hover
     style that reflows the row moves the subtree under the cursor, which
     retargets the drag and makes the browser cancel it instead of dropping
     (the bug this replaced). Colour and outline only. */
  .collection-drag-row {
    border-radius: 0.5rem;
  }

  .collection-drag-row.filing {
    outline: 1px dashed
      color-mix(in srgb, var(--entity-color) 55%, var(--border));
    outline-offset: -1px;
  }

  /* While a filing drag is in flight the row must be the only hit-test target
     in its subtree. Otherwise every crossing onto the name button, the count,
     the grip or an svg fires dragleave/dragenter and the row flickers in and
     out of the drop state. */
  .collection-drag-row.filing > * {
    pointer-events: none;
  }

  .collection-drag-row.filing .entity {
    opacity: 1;
  }

  .collection-drag-row.drop-over {
    background: color-mix(in srgb, var(--entity-color) 20%, var(--surface));
    outline: 2px solid var(--entity-color);
    box-shadow: 0 4px 14px
      color-mix(in srgb, var(--entity-color) 35%, transparent);
  }

  /* Group rows recede while filing, since you can only drop on collections. */
  .sidebar.dragging .group-entity {
    opacity: 0.5;
  }

  /* ── Drag a collection onto a group ──
     Same layout-neutral rule as the filing target: colour and outline only, and
     the row owns hit-testing for the whole gesture. */
  .group-row.collection-drop-target {
    outline: 1px dashed color-mix(in srgb, var(--accent-text) 55%, var(--border));
    outline-offset: -1px;
  }

  .group-row.collection-drop-target > * {
    pointer-events: none;
  }

  .group-row.collection-drop-over {
    background: color-mix(in srgb, var(--accent) 18%, var(--surface));
    outline: 2px solid var(--accent-text);
  }

  /* The collection being carried dims in place, so it's obvious what moved. */
  .collection-entity.being-moved {
    opacity: 0.4;
  }

  .collection-drag-row.just-filed {
    animation: filed-pulse 1s ease;
  }

  @keyframes filed-pulse {
    0% {
      background: color-mix(in srgb, var(--entity-color) 35%, var(--surface));
    }
    100% {
      background: none;
    }
  }

  /* ── Inline create input ── */
  .inline-add {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-left: 1.55rem;
    margin-top: 0.1rem;
    padding: 0.28rem 0.55rem;
    border: 1px solid var(--accent);
    border-radius: 0.5rem;
    background: var(--surface);
  }

  .inline-add--group {
    margin-left: 0;
    margin-top: 0.5rem;
  }

  .inline-add input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: none;
    /* Inherit the >=1rem body size — an explicit sub-1rem size would trip the
       iOS Safari focus-zoom guard (see input-font-size.test.ts). */
    font: inherit;
    color: var(--text);
  }

  .inline-hint {
    font-size: 0.68rem;
    color: var(--text-muted);
    white-space: nowrap;
  }

  .empty-cta {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    background: none;
    border: 1px dashed var(--border);
    color: var(--text-muted);
    padding: 0.45rem 0.85rem;
    border-radius: 0.6rem;
    font-size: 0.85rem;
    cursor: pointer;
    transition: color 150ms, border-color 150ms;
  }

  .empty-cta:hover {
    color: var(--accent-text);
    border-color: var(--accent);
  }

  .new-group {
    margin-top: 0.6rem;
    display: flex;
    align-items: center;
    gap: 0.45rem;
    width: 100%;
    padding: 0.45rem 0.6rem;
    border: 1px dashed var(--border);
    border-radius: 0.5rem;
    background: none;
    color: var(--text-muted);
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
    transition: color 150ms, border-color 150ms;
  }

  .new-group:hover {
    color: var(--accent-text);
    border-color: var(--accent);
  }

  .filter-scope { display: flex; align-items: center; flex-wrap: wrap; gap: 0.25rem 0.75rem; border-bottom: 1px solid var(--border); padding-bottom: 0.5rem; }
  .filter-scope button { min-height: 44px; border: 0; border-radius: var(--radius-sm); background: transparent; font: inherit; font-size: 0.82rem; }
  .filter-scope .scope-change { color: var(--accent-text); text-align: left; background: var(--accent-subtler); padding-inline: 0.65rem; }
  .scope-reset { color: var(--accent-text); font-weight: 600; }

  /* ── Main ── */
  main {
    /* No bottom padding: the footer supplies the bottom edge. Stretched so
       the footer's `margin-top: auto` has a full column to push against on
       short pages (the body grid aligns items to start). */
    align-self: stretch;
    padding: 2rem 2rem 0;
    width: 100%;

    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  main > :global(*:not(.app-footer)) {
    width: 100%;
    max-width: 1040px;
    align-self: center;
  }

  /* Mobile: the sidebar stacks above the content and collapses *vertically* —
     when collapsed it's hidden entirely (the header toggle re-opens it), rather
     than shrinking to a side rail that makes no sense in a single column. */
  @media (max-width: 768px) {
    /* Flex-wrap would let the user menu spill onto its own line below the nav on
       narrow screens. Use a grid instead (like ClassicShell): toggle, brand and
       the user menu share the top row; the nav spans a full second row. */
    .header-inner {
      display: grid;
      grid-template-columns: auto 1fr auto;
      grid-template-rows: auto auto;
      gap: 0.5rem;
      align-items: center;
      padding: 0.75rem 1rem;
    }

    .sidebar-toggle {
      grid-column: 1;
      grid-row: 1;
    }

    .brand {
      grid-column: 2;
      grid-row: 1;
    }

    .brand-logo {
      height: 30px;
    }

    .brand-logo :global(svg) {
      height: 30px;
      width: auto;
    }

    .header-right {
      grid-column: 3;
      grid-row: 1;
    }

    .header-nav {
      grid-column: 1 / -1;
      grid-row: 2;
      justify-content: center;
    }

    /* Single column: a flex column rather than a one-track grid, so the
       stacked sidebar hugs its content and <main> takes whatever height is
       left (the body is flex:1, so that's the rest of the viewport). That is
       what pins the footer inside <main> to the bottom on short pages, and it
       holds whether or not the sidebar row is rendered at all. */
    .body,
    .body.sidebar-collapsed,
    .body.no-sidebar {
      display: flex;
      flex-direction: column;
    }

    .sidebar {
      width: 100%;
      flex-shrink: 0;
      min-height: 0;
      border-right: none;
      border-bottom: 1px solid var(--border);
    }

    .sidebar-scroll {
      padding: 0.85rem 1rem;
    }

    /* Collapsed on mobile: show just the group-filter circles as a slim strip
       running left-to-right (instead of the desktop top-to-bottom rail). The
       header hamburger already handles expand, so the in-rail chevron is
       redundant here — drop it. */
    .sidebar.collapsed .sidebar-scroll {
      padding: 0.5rem 1rem;
    }

    .sidebar.collapsed .rail {
      flex-direction: row;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .sidebar.collapsed .rail-expand {
      display: none;
    }

    /* With the chevron gone, a collapsed sidebar that has no groups is pure
       dead space — drop the whole band (the header toggle still reopens it). */
    .sidebar.collapsed:not(:has(.rail-dot)) {
      display: none;
    }

    main {
      flex: 1;
      padding: 1rem 1rem 0;
    }

    .app-footer {
      margin-inline: -1rem;
    }
  }

  /* ── Footer ── */
  .app-footer {
    /* `auto` pins it to the bottom of <main> on short pages; the negative
       inline margins bleed it back out past main's own padding so the rule
       spans the full content column. With main's 1rem gap this keeps 3.5rem
       of clearance above the rule, as before. Deliberately no background
       here: on desktop this box bleeds further left, over the sidebar column
       too (see below), and the `padding-top` gap above the visible bar
       (`.app-footer-inner`) should keep showing the sidebar's own background
       underneath it — a flat colour on this outer box would paint over that
       gap with the wrong colour and look like the sidebar stopped short. */
    margin: auto -2rem 0;
    padding-top: 2.5rem;
  }

  /* On desktop, <main> only occupies the grid column *after* the sidebar, so
     the bleed above isn't enough to reach the page's actual left edge — bleed
     further left by the sidebar's current rendered width (mirrors the widths
     in grid-template-columns above) so the footer rule spans the whole page,
     not just the content column. Scoped to desktop: below 768px the sidebar
     stacks above <main> in a single column, where the base bleed is already
     enough. */
  @media (min-width: 769px) {
    .sidebar {
      /* Span the whole grid row so the column's background and border run
         to the bottom of the page. `contain: size` keeps the (up to
         viewport-tall) scroll box below from inflating the row: a short page
         must not gain a scrollbar just because the sidebar is tall. */
      align-self: stretch;
      contain: size;
    }

    .sidebar-scroll {
      /* Rides along under the header until the header scrolls away, then
         locks to the top of the viewport — sticky does this on the
         compositor, so it never trails the scroll the way a script-driven
         `top` does. Its own scrollbar keeps every group reachable when the
         sidebar is taller than the viewport. Works because body/#app clip
         horizontal overflow rather than hide it (see global.css). */
      position: sticky;
      top: env(safe-area-inset-top, 0px);
      max-height: calc(100vh - env(safe-area-inset-top, 0px));
      overflow-y: auto;
      overscroll-behavior: contain;
      /* The footer bar (AppFooter) paints over the bottom of this column
         when the page is scrolled to its end, so leave room for the last
         row to scroll clear of it. Only visible when the sidebar overflows. */
      padding-bottom: 4rem;
    }

    .sidebar.collapsed .sidebar-scroll {
      padding-bottom: 4rem;
    }

    main {
      grid-column: 2;
    }

    .body.no-sidebar main {
      grid-column: 1;
    }

    .body:not(.sidebar-collapsed):not(.no-sidebar) .app-footer {
      margin-left: calc(-2rem - 268px);
    }

    .body.sidebar-collapsed:not(.no-sidebar) .app-footer {
      margin-left: calc(-2rem - 60px);
    }
  }

  @media (max-width: 768px) {
    .app-footer { margin-inline: -1rem; }
  }

  /* Phones navigate with the bottom tab bar (MobileTabBar) instead. */
  @media (max-width: 600px) {
    .sidebar.collapsed { display: none; }
    .header-nav {
      display: none;
    }

    .header-inner {
      grid-template-rows: auto;
    }
  }
  .entity.inactive .dot { background: transparent; box-shadow: inset 0 0 0 1.5px var(--entity-color); }
</style>
