<script lang="ts">
  import StorageAuthorizationNotice from './components/StorageAuthorizationNotice.svelte';
  import type { Component } from 'svelte';
  import { onMount } from 'svelte';
  import type { InboxItemType, InboxItem, Collection, CollectionGroup } from '@inbox-rs/rs-module';
  import InboxGrid from './components/InboxGrid.svelte';
  import MigrationAlert from './components/MigrationAlert.svelte';
  import ClassicShell from './components/ClassicShell.svelte';
  import SidebarShell from './components/SidebarShell.svelte';
  import CaptureBar from './components/CaptureBar.svelte';
  import CaptureSheet from './components/CaptureSheet.svelte';
  import MobileTabBar from './components/MobileTabBar.svelte';
  import Toast from './components/Toast.svelte';
  import {
    connected, deleteItem, items, restoring, visibleOpenTodos, openTodos, pendingMigrationCount, runAllMigrations,
    createCollection, storeGroup,
    appConfig, setActiveGroupFilters,
  } from './lib/stores';
  import { initAlerts, setAlertOpenHandler } from './lib/alerts';
  import { scheduleAutoTranscriptionDownload } from './lib/transcription-store';
  import {
    type CaptureOptions,
    captureDetected,
    captureFile,
  } from './lib/capture';
  import { settingsRequest } from './lib/settings-request';
  import { loadLazy } from './lib/lazy-load';
  import { showToast } from './lib/toast';
  import { parseHash, formatRoute, pageUsesFilters, type Page, type Route } from './lib/route';
  import { itemIdFromHref } from './lib/item-links';
  import { layout } from './lib/layout';
  import type { SectionId } from './lib/settings-sections';
  import { modLabel } from './lib/platform';
  import type { Plan } from './lib/plan';
  import { NO_TAG_FILTER, splitTitleTags, type TagFilter } from './lib/tags';

  type LazyComponent = Component<Record<string, unknown>>;
  type SettingsModalComponentType = Component<
    { open: boolean; initialSection?: SectionId },
    Record<string, never>,
    'open'
  >;
  // Svelte 5 components are functions, not classes — InstanceType<> doesn't
  // apply. bind:this yields the component's exports, so type the handle.
  type UserMenuHandle = { openConnectMenu: () => Promise<void> };

  let activeModal = $state<InboxItemType | null>(null);
  let editingItem = $state<InboxItem | undefined>(undefined);
  let viewingItemId = $state<string | undefined>(undefined);
  let showCollectionForm = $state(false);
  let showGroupForm = $state(false);
  let userMenu = $state<UserMenuHandle | null>(null);
  let sidebarShell = $state<SidebarShell | undefined>();
  let AddEntryModalComponent = $state<LazyComponent | null>(null);
  let ViewCardModalComponent = $state<LazyComponent | null>(null);
  let PluginsPageComponent = $state<LazyComponent | null>(null);
  let TodosPageComponent = $state<LazyComponent | null>(null);
  let CollectionsPageComponent = $state<LazyComponent | null>(null);
  let SearchPageComponent = $state<LazyComponent | null>(null);
  let CollectionFocusPageComponent = $state<LazyComponent | null>(null);
  let GroupBoardPageComponent = $state<LazyComponent | null>(null);
  let CollectionFormModalComponent = $state<LazyComponent | null>(null);
  let GroupFormModalComponent = $state<LazyComponent | null>(null);
  let SettingsModalComponent = $state<SettingsModalComponentType | null>(null);
  let KeyboardShortcutsModalComponent = $state<LazyComponent | null>(null);
  let CommandPaletteComponent = $state<LazyComponent | null>(null);
  // Collection to pre-select when opening the add-entry modal. Used by the
  // per-row quick-add on the Todos page so the new todo lands in the same
  // collection as the row the user is adding alongside. `null` is an explicit
  // "unfiled" from such a caller; `undefined` means no destination context.
  let preselectedCollectionId = $state<string | null | undefined>(undefined);

  let captureSheetOpen = $state(false);
  let settingsOpen = $state(false);
  let shortcutHelpOpen = $state(false);
  let commandPaletteOpen = $state(false);
  let settingsInitialSection = $state<SectionId | undefined>(undefined);
  let notePrefillTitle = $state('');
  /** Tags the add form starts with (typed in the capture bar, or the ones
      the Todos page is filtered by). */
  let prefillTags = $state<string[]>([]);
  // The tag filters of the Todos page and the Inbox: this device's view,
  // never stored or synced. Held here so they last while you look at a card
  // or another page, and so something added from outside the list (the
  // capture bar, the phone's + button) can take the active tags and stay
  // in view.
  let todosTagFilter = $state<TagFilter>(NO_TAG_FILTER);
  let inboxTagFilter = $state<TagFilter>(NO_TAG_FILTER);
  /** Soft plan carried from the Todos quick-add into the full editor. */
  let todoPrefillPlan = $state<Plan | null>(null);
  let inboxQuickDraft = $state('');
  let inboxDraftPasted = $state(false);
  let todoQuickDraft = $state('');
  let prefillFile = $state<File | undefined>(undefined);
  let isTouch = $state(
    typeof window !== 'undefined' && window.matchMedia('(max-width: 600px)').matches,
  );
  // Highlights the inbox feed while a file is dragged over it (desktop only).
  let feedDragOver = $state(false);

  $effect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 600px)');
    isTouch = mq.matches;
    const onChange = (e: MediaQueryListEvent) => {
      isTouch = e.matches;
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  });

  let route = $state<Route>(parseHash(window.location.hash));
  // Monotonically advances on every hash navigation. Unlike routePage, this
  // also detects leaving a page and returning to the same one while an async
  // modal chunk is still loading.
  let navigationGeneration = 0;

  // Focus mode renders as a popup over the page the user was on, so that
  // page keeps rendering underneath the dimmed backdrop. `lastListPage` is
  // that page; it defaults to Collections for direct links, where there is
  // no "underneath" to return to.
  /** Pages that open as a popup over the page the user was on. */
  const isOverlayPage = (page: Page) =>
    page === 'collection' || page === 'groupBoard' || page === 'item';
  let lastListPage = $state<Page>('collections');
  $effect(() => {
    if (!isOverlayPage(route.page)) lastListPage = route.page;
  });
  const bodyPage = $derived(isOverlayPage(route.page) ? lastListPage : route.page);

  const shownItemId = $derived(route.page === 'item' ? route.itemId : viewingItemId);
  // Keep the card up for the moment between its deletion and closing.
  let itemSnapshot = $state<InboxItem | null>(null);
  $effect(() => {
    if (!shownItemId) {
      itemSnapshot = null;
      return;
    }
    const live = $items[shownItemId];
    if (live) {
      itemSnapshot = live;
    } else if (!$restoring && itemSnapshot?.id !== shownItemId) {
      // Loaded, and it was never there: a link to something since deleted.
      showToast('That item no longer exists.');
      closeViewModal();
    }
  });
  const shownItem = $derived(itemSnapshot?.id === shownItemId ? itemSnapshot : null);

  // True only when focus mode was entered by in-app navigation, so exiting
  // can pop the history entry instead of pushing a new one. A direct link
  // (or a reload while focused) has no in-app past — exit goes to the
  // Collections page instead.
  let focusReturnAvailable = false;
  $effect(() => {
    if (!isOverlayPage(route.page)) focusReturnAvailable = false;
  });

  function exitFocus() {
    if (focusReturnAvailable) window.history.back();
    else navTo('collections');
  }

  // A failed lazy load must never leave a modal "open" with no UI — the
  // onerror callbacks undo the state that summoned it (see lib/lazy-load.ts).
  async function loadAddEntryModal() {
    AddEntryModalComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/AddEntryModal.svelte'),
      closeModal,
    );
  }

  async function loadViewCardModal() {
    const itemId = shownItemId;
    ViewCardModalComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/ViewCardModal.svelte'),
      () => closeViewModal(itemId),
    );
  }

  async function loadPluginsPage() {
    PluginsPageComponent ??= await loadLazy<LazyComponent>(() => import('./components/PluginsPage.svelte'));
  }

  async function loadTodosPage() {
    TodosPageComponent ??= await loadLazy<LazyComponent>(() => import('./components/TodosPage.svelte'));
  }

  async function loadCollectionsPage() {
    CollectionsPageComponent ??= await loadLazy<LazyComponent>(() => import('./components/CollectionsPage.svelte'));
  }

  async function loadSearchPage() {
    SearchPageComponent ??= await loadLazy<LazyComponent>(() => import('./components/SearchPage.svelte'));
  }

  async function loadGroupBoardPage() {
    GroupBoardPageComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/boards/GroupBoardPage.svelte'),
      () => {
        if (route.page === 'groupBoard') exitFocus();
      },
    );
  }

  async function loadCollectionFocusPage() {
    // Unlike the page chunks, a failed load here strands the user on a route
    // whose exits (Esc, backdrop, Back pill) all live in the unloaded chunk —
    // so back out of the route, same as the modal loaders undo their state.
    CollectionFocusPageComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/CollectionFocusPage.svelte'),
      () => {
        if (route.page === 'collection') exitFocus();
      },
    );
  }

  async function loadCollectionFormModal() {
    CollectionFormModalComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/CollectionFormModal.svelte'),
      () => { showCollectionForm = false; },
    );
  }

  async function loadGroupFormModal() {
    GroupFormModalComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/GroupFormModal.svelte'),
      () => { showGroupForm = false; },
    );
  }

  async function loadSettingsModal() {
    SettingsModalComponent ??= await loadLazy<SettingsModalComponentType>(
      () => import('./components/SettingsModal.svelte'),
      () => { settingsOpen = false; },
    );
  }

  async function loadKeyboardShortcutsModal() {
    KeyboardShortcutsModalComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/KeyboardShortcutsModal.svelte'),
      () => { shortcutHelpOpen = false; },
    );
  }

  async function loadCommandPalette() {
    CommandPaletteComponent ??= await loadLazy<LazyComponent>(
      () => import('./components/CommandPalette.svelte'),
      () => { commandPaletteOpen = false; },
    );
  }

  // ---- Route ↔ filter sync ----
  // Source of truth for filters is `appConfig.activeGroupFilters`. URL params
  // are an optional override applied once on load (or when the URL changes).
  let lastAppliedFilterHash = $state<string | undefined>(undefined);
  $effect(() => {
    if (!pageUsesFilters(route.page)) return;
    const filters = route.groupFilters;
    if (filters === undefined) return;
    const key = `${route.page}::${filters.join(',')}`;
    if (lastAppliedFilterHash === key) return;
    lastAppliedFilterHash = key;
    void setActiveGroupFilters(filters).catch(e => {
      console.error('Failed to sync URL filters to config', e);
    });
  });

  // When user toggles filter pills, reflect into URL (without history spam).
  $effect(() => {
    if (!pageUsesFilters(route.page)) return;
    const config = $appConfig;
    const expected = formatRoute({ page: route.page, groupFilters: config.activeGroupFilters });
    if (window.location.hash !== expected) {
      window.history.replaceState(window.history.state, '', expected);
      route = { page: route.page, groupFilters: config.activeGroupFilters };
      lastAppliedFilterHash = config.activeGroupFilters === undefined ? undefined : `${route.page}::${config.activeGroupFilters.join(',')}`;
    }
  });

  function syncCardHistory() {
    viewingItemId = window.history.state?.viewingItemId;
  }

  function handlePopState() {
    if (window.history.state?.reader) {
      // Forward can revisit a reader entry after its view has closed.
      window.history.back();
      return;
    }
    syncCardHistory();
  }

  function syncRoute() {
    navigationGeneration += 1;
    route = parseHash(window.location.hash);
    syncCardHistory();
  }

  onMount(() => {
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', handlePopState);
    const state = window.history.state;
    if (state?.viewingItemId) {
      // A fresh load starts on the underlying page. The full-screen reader
      // adds its own entry on top of the card's.
      window.history.go(state.reader ? -2 : -1);
    } else {
      syncRoute();
    }

    // Due-alert scheduler — app-level, so alerts fire regardless of which
    // page or filter is active. Idempotent across remounts.
    setAlertOpenHandler(openView);
    initAlerts();

    // Fetch the offline transcription model in the background once the app
    // is idle, so the first voice note transcribes without a visible
    // download. Never delays startup; see transcription-store.ts.
    scheduleAutoTranscriptionDownload();

    // Defer background sync modules until after initial render so CalDAV
    // and article-copy machinery stay out of the critical startup chunk.
    let destroyed = false;
    let stopArticleCatchUp: (() => void) | undefined;
    let calendarSyncState: 'idle' | 'loading' | 'started' = 'idle';
    let articleCatchUpState: 'idle' | 'loading' | 'started' = 'idle';

    const startBackgroundTasks = () => {
      if (destroyed) return;
      // Two-way sync for calendars opted in under Settings → Calendars.
      if (calendarSyncState === 'idle') {
        calendarSyncState = 'loading';
        void import('./lib/calendar-sync')
          .then(({ initCalendarSync }) => {
            if (destroyed) return;
            calendarSyncState = 'started';
            initCalendarSync();
          })
          .catch((error) => {
            calendarSyncState = 'idle';
            console.error('Failed to start calendar sync', error);
          });
      }

      // Links that arrive without their article (shared from a phone, saved
      // by the extension's right-click menu) get it while the app is open.
      if (articleCatchUpState === 'idle') {
        articleCatchUpState = 'loading';
        void import('./lib/article-copy')
          .then(({ startArticleCatchUp }) => {
            if (destroyed) return;
            articleCatchUpState = 'started';
            stopArticleCatchUp = startArticleCatchUp();
          })
          .catch((error) => {
            articleCatchUpState = 'idle';
            console.error('Failed to start article catch-up', error);
          });
      }
    };

    const retryBackgroundTasks = () => {
      if (calendarSyncState === 'idle' || articleCatchUpState === 'idle') {
        startBackgroundTasks();
      }
    };
    window.addEventListener('online', retryBackgroundTasks);

    const win = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        opts?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let idleHandle: number | undefined;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    if (win.requestIdleCallback) {
      idleHandle = win.requestIdleCallback(startBackgroundTasks, {
        timeout: 2000,
      });
    } else {
      timeoutHandle = setTimeout(startBackgroundTasks, 0);
    }

    return () => {
      destroyed = true;
      if (idleHandle !== undefined) win.cancelIdleCallback?.(idleHandle);
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      window.removeEventListener('online', retryBackgroundTasks);
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', handlePopState);
      stopArticleCatchUp?.();
    };
  });

  // Close modals when navigating to a *different* page. `route` is
  // reassigned wholesale on every hashchange — including same-page ones,
  // like the async hashchange from a nav click landing after a modal was
  // opened, or the filter-sync effect rewriting the hash. Keying this
  // effect on the object would close modals on all of those (a real race:
  // attach a file right after clicking Inbox and the modal dies as the
  // stale hashchange arrives). The $derived memoizes on the page *value*
  // (plus the focused collection, so switching focus targets also counts as
  // navigation), so this only fires when the user actually lands elsewhere.
  const routePage = $derived(
    `${route.page}:${route.collectionId ?? route.groupId ?? route.itemId ?? ''}`,
  );
  $effect(() => {
    void routePage;
    activeModal = null;
    editingItem = undefined;
  });

  // Keyed on bodyPage, not route.page: the focus popup needs its backdrop
  // page's chunk too (e.g. a direct focus link renders Collections beneath).
  $effect(() => {
    if (bodyPage === 'plugins') void loadPluginsPage();
  });

  $effect(() => {
    if (bodyPage === 'todos') void loadTodosPage();
  });

  $effect(() => {
    if (bodyPage === 'collections') void loadCollectionsPage();
  });

  $effect(() => {
    if (bodyPage === 'search') void loadSearchPage();
  });

  $effect(() => {
    if (route.page === 'collection') void loadCollectionFocusPage();
  });

  $effect(() => {
    if (route.page === 'groupBoard') void loadGroupBoardPage();
  });

  $effect(() => {
    if (activeModal) void loadAddEntryModal();
  });

  $effect(() => {
    if (shownItem) void loadViewCardModal();
  });

  $effect(() => {
    if (showCollectionForm) void loadCollectionFormModal();
  });

  $effect(() => {
    if (showGroupForm) void loadGroupFormModal();
  });

  $effect(() => {
    if (settingsOpen) void loadSettingsModal();
  });

  $effect(() => {
    if (shortcutHelpOpen) void loadKeyboardShortcutsModal();
  });

  $effect(() => {
    if (commandPaletteOpen) void loadCommandPalette();
  });

  // Lock body scroll when any modal is open (including iOS Safari). Each
  // lazy-loaded modal counts only once its component is available — the same
  // condition that renders it — so the lock can never engage for a modal that
  // isn't on screen (e.g. its chunk failed to load).
  const anyModalOpen = $derived(
    !!(shownItem && ViewCardModalComponent)
    || !!(activeModal && AddEntryModalComponent)
    || (showCollectionForm && !!CollectionFormModalComponent)
    || (showGroupForm && !!GroupFormModalComponent)
    || captureSheetOpen
    || (settingsOpen && !!SettingsModalComponent)
    || (shortcutHelpOpen && !!KeyboardShortcutsModalComponent)
    || (commandPaletteOpen && !!CommandPaletteComponent)
    // The focus popup scrolls internally; locking the body keeps the page
    // underneath at its scroll position for when the popup closes.
    || (route.page === 'collection' && !!CollectionFocusPageComponent)
    || (route.page === 'groupBoard' && !!GroupBoardPageComponent),
  );
  // The same set keyed on the *request* rather than the loaded chunk. The
  // search shortcut checks this one: during the moment between summoning a
  // modal and its chunk arriving, navigating away would let the route
  // cleanup discard the pending view.
  const anyOverlayRequested = $derived(
    activeModal !== null
    || shownItem !== null
    || showCollectionForm
    || showGroupForm
    || captureSheetOpen
    || settingsOpen
    || shortcutHelpOpen
    || commandPaletteOpen
    || isOverlayPage(route.page),
  );
  let savedScrollY = 0;
  let wasModalOpen = false;

  $effect(() => {
    if (anyModalOpen && !wasModalOpen) {
      savedScrollY = window.scrollY;
      // The root element is the document scrollport in some browsers. Lock it
      // as well as the body so wheel/touch input cannot scroll the page behind
      // a modal whose own scrollport is under the pointer.
      document.documentElement.style.overflow = 'hidden';
      document.body.style.position = 'fixed';
      document.body.style.top = `-${savedScrollY}px`;
      document.body.style.left = '0';
      document.body.style.right = '0';
      document.body.style.overflow = 'hidden';
    } else if (!anyModalOpen && wasModalOpen) {
      document.documentElement.style.overflow = '';
      document.body.style.position = '';
      document.body.style.top = '';
      document.body.style.left = '';
      document.body.style.right = '';
      document.body.style.overflow = '';
      window.scrollTo(0, savedScrollY);
    }
    wasModalOpen = anyModalOpen;
  });

  function navTo(page: Page) {
    const target: Route = pageUsesFilters(page) && $appConfig.activeGroupFilters !== undefined
      ? { page, groupFilters: $appConfig.activeGroupFilters }
      : { page };
    const hash = formatRoute(target);
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    }
  }

  /** Open a group's board: a popup over the current page, like focus mode. */
  function navToGroupBoard(groupId: string) {
    const hash = formatRoute({ page: 'groupBoard', groupId });
    if (window.location.hash !== hash) {
      // Back returns to the list page only if we came from one; opening a
      // popup from another popup keeps whatever was true before.
      if (!isOverlayPage(route.page)) focusReturnAvailable = true;
      window.location.hash = hash;
    }
  }

  /** Open a collection in focus mode: a popup over the current page. */
  function navToCollection(collectionId: string) {
    const hash = formatRoute({ page: 'collection', collectionId });
    if (window.location.hash !== hash) {
      if (!isOverlayPage(route.page)) focusReturnAvailable = true;
      window.location.hash = hash;
    }
  }

  // Bumped by the shortcut while the search page is already showing, so the
  // page re-focuses its field instead of navigating nowhere.
  let searchFocusNonce = $state(0);

  // The search text the page shows. Read from the route while on it, and
  // held while focus mode is popped up over it (the route is then the
  // collection's) so the results underneath don't blank out.
  let searchQuery = $state('');
  $effect(() => {
    if (route.page === 'search') searchQuery = route.query ?? '';
  });

  function navToSearch() {
    // On a phone the open sidebar stacks above the page and would push the
    // search field (and its results) most of the way down the screen.
    if (isTouch) sidebarShell?.collapseSidebar();
    if (route.page === 'search') searchFocusNonce += 1;
    else navTo('search');
  }

  // Each edit rewrites the hash in place: the URL stays shareable and
  // survives a reload, without a history entry per keystroke — Back leaves
  // the search page in one step. replaceState fires no hashchange, so the
  // route is updated here directly (as the filter sync above does).
  function handleSearchQueryChange(query: string) {
    if (route.page !== 'search') return;
    const next: Route = query ? { page: 'search', query } : { page: 'search' };
    const hash = formatRoute(next);
    if (window.location.hash !== hash) window.history.replaceState(window.history.state, '', hash);
    route = next;
  }

  // Modified shortcuts work even while the Inbox or Todos composer owns
  // focus. At the compact layout breakpoint, the shortcut UI and bindings
  // both disappear together.
  function handleGlobalKeydown(e: KeyboardEvent) {
    if (
      e.defaultPrevented
      || e.repeat
      || window.matchMedia('(max-width: 768px)').matches
    ) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const isModK = mod && !e.altKey && !e.shiftKey && key === 'k';
    const isCommandPalette = mod && !e.altKey && e.shiftKey && key === 'p';
    const isSettings = mod && !e.altKey && !e.shiftKey && e.key === ',';
    const isHelp = mod && !e.altKey && !e.shiftKey && e.key === '/';
    const isAddTodo = mod && !e.altKey && e.shiftKey && e.key === 'Enter';
    const isAddCard = mod && !e.altKey && !e.shiftKey && e.key === 'Enter';
    if (isHelp && (!anyOverlayRequested || shortcutHelpOpen)) {
      e.preventDefault();
      shortcutHelpOpen = !shortcutHelpOpen;
      return;
    }

    if (isCommandPalette && (!anyOverlayRequested || commandPaletteOpen)) {
      e.preventDefault();
      commandPaletteOpen = !commandPaletteOpen;
      return;
    }

    if (isSettings && !anyOverlayRequested) {
      e.preventDefault();
      openSettings();
      return;
    }

    if ((isAddTodo || isAddCard) && !anyOverlayRequested) {
      e.preventDefault();
      if (isAddTodo) openAddTodo('', null);
      else openAdd('note', null);
      return;
    }

    if (anyOverlayRequested) {
      return;
    }

    if (isModK) {
      e.preventDefault();
      navToSearch();
      return;
    }
  }

  /**
   * The tags the list on screen is filtered by, when what is being added
   * will show up in that list: it starts with them, so it stays in view.
   */
  function filterTags(list: 'todos' | 'inbox'): string[] {
    if (bodyPage !== list) return [];
    return [...(list === 'todos' ? todosTagFilter : inboxTagFilter).tags];
  }

  function openAdd(
    type: InboxItemType,
    collectionId: string | null | undefined = undefined,
  ) {
    editingItem = undefined;
    preselectedCollectionId = collectionId;
    notePrefillTitle = '';
    prefillTags = collectionId ? [] : filterTags(type === 'todo' ? 'todos' : 'inbox');
    prefillFile = undefined;
    captureSheetOpen = false;
    activeModal = type;
    void loadAddEntryModal();
  }

  async function handleQuickCapture(raw: string, options: CaptureOptions = {}) {
    const res = await captureDetected(raw, undefined, {
      ...options,
      tags: filterTags('inbox'),
    });
    if (!res) return;
    const label = res.item.type === 'bookmark' ? 'Saved bookmark' : 'Saved note';
    showToast(label, {
      label: 'Undo',
      // Surface a failure rather than silently leaving the item if the delete
      // rejects (e.g. transient storage error).
      run: () => {
        void deleteItem(res.item.id, res.item).catch(() => {
          showToast("Couldn't undo — open the item to remove it.");
        });
      },
    });
  }

  // Drop/paste onto the bar or inbox feed: store the file directly (no form),
  // mirroring the text quick-capture Undo. `deleteItem` removes the file and
  // thumbnail bytes too, so Undo leaves nothing orphaned.
  async function handleFileCapture(
    file: File,
    caption = '',
    tags: readonly string[] = [],
  ) {
    const res = await captureFile(file, caption, undefined, [
      ...filterTags('inbox'),
      ...tags,
    ]);
    if (!res) return;
    const label =
      res.item.type === 'image'
        ? 'Saved image'
        : res.item.scheduleKind === 'task'
          ? 'Saved task'
          : res.item.startsAt
            ? 'Saved event'
            : 'Saved file';
    showToast(label, {
      label: 'Undo',
      run: () => {
        void deleteItem(res.item.id, res.item).catch(() => {
          showToast("Couldn't undo — open the item to remove it.");
        });
      },
    });
  }

  // A multi-file drop captures only the first; tell the user the rest were
  // skipped so nothing is silently dropped.
  function notifyExtraFiles(ignored: number) {
    showToast(
      `Captured the first file — ignored ${ignored} other${ignored === 1 ? '' : 's'}.`,
    );
  }

  function handleFeedDrop(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (files.length === 0) return;
    void handleFileCapture(files[0]);
    if (files.length > 1) notifyExtraFiles(files.length - 1);
  }

  async function handleOpenEditor(
    text: string,
    kind: 'note' | 'todo' = 'note',
    tags: string[] = [],
  ) {
    // The sidebar can still have a route update settling when the newly
    // mounted inbox capture bar receives its first shortcut. Do not expose
    // activeModal until the lazy component is ready: the route cleanup effect
    // could otherwise clear it while the chunk is loading, leaving the input
    // empty with no editor on screen.
    const openingRoute = routePage;
    const openingNavigation = navigationGeneration;
    await loadAddEntryModal();
    if (
      !AddEntryModalComponent ||
      activeModal !== null ||
      routePage !== openingRoute ||
      navigationGeneration !== openingNavigation
    )
      return false;

    editingItem = undefined;
    // Cmd/Ctrl-Enter is a global quick-key entry, so it deliberately starts
    // in Inbox instead of inheriting the most recently used collection.
    preselectedCollectionId = null;
    prefillFile = undefined;
    captureSheetOpen = false;
    // The typed text becomes the title; the note editor focuses the body.
    notePrefillTitle = text;
    prefillTags = [...filterTags(kind === 'todo' ? 'todos' : 'inbox'), ...tags];
    todoPrefillPlan = null;
    activeModal = kind;
    return true;
  }

  // The ⊕ file picker routes by the chosen file's type: images open the image
  // modal, everything else the document modal — with the file pre-attached.
  function handleFile(file: File) {
    editingItem = undefined;
    preselectedCollectionId = undefined;
    notePrefillTitle = '';
    prefillTags = filterTags('inbox');
    prefillFile = file;
    captureSheetOpen = false;
    activeModal = file.type.startsWith('image/') ? 'image' : 'document';
    void loadAddEntryModal();
  }

  function handleRecord() {
    openAdd('audio');
  }

  /** Open the add-todo modal, optionally pre-filling its title and destination.
      `null` explicitly starts Unfiled; `undefined` allows the modal's normal
      destination selection behavior. */
  function openAddTodo(
    prefillTitle = '',
    collectionId: string | null | undefined = undefined,
    plan: Plan | null = null,
  ) {
    editingItem = undefined;
    todoPrefillPlan = plan;
    preselectedCollectionId = collectionId;
    prefillFile = undefined;
    captureSheetOpen = false;
    // A title sent here from the quick-add brings its `#words` as tags, as
    // it would have had it been added there.
    const typed = splitTitleTags(prefillTitle);
    notePrefillTitle = typed.title;
    prefillTags = [...filterTags('todos'), ...typed.tags];
    activeModal = 'todo';
    void loadAddEntryModal();
  }

  /** Open the add-todo modal with a specific collection pre-selected.
      Callers pass a real collection id to target that collection, or
      `null` to keep the new todo unfiled. */
  function openAddTodoInCollection(collectionId: string | null) {
    editingItem = undefined;
    preselectedCollectionId = collectionId;
    prefillFile = undefined;
    captureSheetOpen = false;
    notePrefillTitle = '';
    prefillTags = filterTags('todos');
    activeModal = 'todo';
    void loadAddEntryModal();
  }

  function openView(item: InboxItem) {
    if (route.page === 'item') {
      navToItem(item.id);
      return;
    }
    if (viewingItemId === item.id) return;
    // Keep the list or board mounted while giving the browser's Back gesture
    // an entry that closes the card.
    const state = { viewingItemId: item.id };
    if (viewingItemId) window.history.replaceState(state, '');
    else window.history.pushState(state, '');
    syncCardHistory();
  }

  // ---- Item links (#/item/:id) ----
  // An item's address opens its card over the page the user was on. Cards
  // opened by clicking them stay off the URL (openView above); the route is
  // what a link from one item to another points at.

  /** Follow a link to an item: its card replaces whatever card is open. */
  function navToItem(itemId: string) {
    if (shownItemId === itemId) return;
    const state = { inApp: true };
    const hash = formatRoute({ page: 'item', itemId });
    // A link from the reader takes over its entry so Back reaches the card.
    if (window.history.state?.reader) window.history.replaceState(state, '', hash);
    else window.history.pushState(state, '', hash);
    syncRoute();
  }

  // The shells highlight the current page; under an item card that is the
  // page it opened over.
  const shellRoute = $derived<Route>(route.page === 'item' ? { page: bodyPage } : route);

  // Listens in the capture phase: the card modal stops clicks inside it from
  // bubbling, and most app links are clicked inside a card or its reader.
  function handleAppLinkClick(e: MouseEvent) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element | null)?.closest?.('a[href^="#/"]');
    const hash = link?.getAttribute('href');
    if (!hash) return;
    const itemId = itemIdFromHref(hash);
    if (!itemId && (!window.history.state?.reader || hash === window.location.hash)) return;
    e.preventDefault();
    // Following a link would discard a half-written new entry (navigation
    // closes that form), so links there are inert until it is saved.
    if (activeModal) return;
    if (!itemId) {
      // Keep the destination reachable on Forward when a reader link leaves the card.
      window.history.replaceState(null, '', hash);
      syncRoute();
    } else if ($items[itemId]) navToItem(itemId);
    else showToast('That item no longer exists.');
  }

  function closeViewModal(itemId = shownItemId) {
    if (!itemId || itemId !== shownItemId) return;
    const state = window.history.state;
    // The browser may have moved before the route's hashchange arrives.
    const currentItemId = state?.viewingItemId ?? parseHash(window.location.hash).itemId;
    if (itemId !== currentItemId) return;
    if (state?.viewingItemId || state?.inApp) {
      window.history.back();
    } else {
      // A direct link or bookmark: there is nothing in-app to go back to.
      // Replace the entry, so Back doesn't reopen the card just closed.
      window.location.replace(formatRoute({ page: lastListPage }));
    }
  }

  function closeModal() {
    activeModal = null;
    editingItem = undefined;
    preselectedCollectionId = undefined;
    notePrefillTitle = '';
    prefillTags = [];
    prefillFile = undefined;
  }

  function openConnectMenu() {
    void userMenu?.openConnectMenu();
  }

  function openSettings(section?: SectionId) {
    settingsInitialSection = section;
    settingsOpen = true;
  }

  // Other parts of the app (a board's "Edit columns…") ask for a section.
  $effect(() => {
    const section = $settingsRequest;
    if (!section) return;
    settingsRequest.set(null);
    // Re-open so the modal's open-effect expands the requested section.
    settingsOpen = false;
    queueMicrotask(() => openSettings(section));
  });

  const commandMod = modLabel();
  const commands = [
    { id: 'search', label: 'Search everything', hint: `${commandMod} K`, keywords: 'find' },
    { id: 'inbox', label: 'Go to Inbox', hint: 'Navigation', keywords: 'gi' },
    { id: 'todos', label: 'Go to Todos', hint: 'Navigation', keywords: 'gt tasks' },
    { id: 'collections', label: 'Go to Collections', hint: 'Navigation', keywords: 'gc' },
    { id: 'note', label: 'Add card', hint: 'Create', keywords: 'new note write' },
    { id: 'todo', label: 'Add todo', hint: 'Create', keywords: 'new task' },
    { id: 'bookmark', label: 'Add bookmark', hint: 'Create', keywords: 'new link' },
    { id: 'audio', label: 'Record audio', hint: 'Create', keywords: 'voice memo' },
    { id: 'settings', label: 'Open settings', hint: `${commandMod} ,`, keywords: 'preferences' },
    { id: 'help', label: 'Keyboard shortcuts', hint: `${commandMod} /`, keywords: 'help keys' },
  ];

  function runCommand(id: string) {
    commandPaletteOpen = false;
    if (id === 'search') navToSearch();
    else if (id === 'inbox' || id === 'todos' || id === 'collections') navTo(id);
    else if (id === 'note' || id === 'bookmark') openAdd(id, null);
    else if (id === 'todo') openAddTodo('', null);
    else if (id === 'audio') handleRecord();
    else if (id === 'settings') openSettings();
    else if (id === 'help') shortcutHelpOpen = true;
  }

  async function handleCreateCollection(col: Collection) {
    try {
      await createCollection(col);
      showCollectionForm = false;
    } catch (error) {
      console.error('Failed to create collection', error);
    }
  }

  async function handleCreateGroup(group: CollectionGroup) {
    try {
      await storeGroup(group);
      showGroupForm = false;
    } catch (error) {
      console.error('Failed to create group', error);
    }
  }

  function openGroupForm() {
    showGroupForm = true;
    void loadGroupFormModal();
  }

  // Todos nav badge. Primary count = open todos within the current
  // group/collection focus (matches the flat Todos page). Secondary =
  // total incomplete todos everywhere, shown greyed when it exceeds the
  // in-view count so a filtered view still hints at what's hidden.
  const viewTodoCount = $derived($visibleOpenTodos.length);
  const totalTodoCount = $derived($openTodos.length);
</script>

{#snippet shellBody()}
  <StorageAuthorizationNotice />
    {#if bodyPage === 'plugins'}
      {#if PluginsPageComponent}
        <PluginsPageComponent />
      {/if}
    {:else}
      {#if $pendingMigrationCount > 0}
        <MigrationAlert count={$pendingMigrationCount} onrun={runAllMigrations} />
      {/if}

      {#if bodyPage === 'inbox'}
        <div class="page-heading">
          <div><h1>Inbox</h1></div>
          <p class="page-description">A home for everything you want to keep.</p>
        </div>
        <div class="page-toolbar">
          <!-- Inbox is a refs-only staging area for unprocessed thoughts.
               Todos are captured from the dedicated Todos surface so they can
               be added quickly, then optionally filed into a collection later.
               Existing notes can still be converted via `makeTodo` when the
               user is ready to commit. -->
          {#if isTouch}
            <button class="capture-trigger" type="button" onclick={() => (captureSheetOpen = true)}>
              Paste a link, jot a note, or drop a file…
            </button>
          {:else}
            <CaptureBar
              focusOnMount
              bind:value={inboxQuickDraft}
              bind:pasted={inboxDraftPasted}
              oncapture={handleQuickCapture}
              onopeneditor={(text, tags) => handleOpenEditor(text, 'note', tags)}
              onfile={handleFile}
              onfilecapture={handleFileCapture}
              onextrafiles={notifyExtraFiles}
              onrecord={handleRecord}
              onopentodo={(title, tags) => handleOpenEditor(title, 'todo', tags)}
              tags={filterTags('inbox')}
            />
          {/if}
        </div>
        {#if isTouch}
          <InboxGrid bind:tagFilter={inboxTagFilter} onselect={openView} onconnect={openConnectMenu} />
        {:else}
          <!-- Desktop: dropping a file anywhere on the feed captures it
               directly (the bar handles its own drops separately). -->
          <div
            class="feed-dropzone"
            class:drag-over={feedDragOver}
            role="group"
            ondragover={(e) => {
              if (!e.dataTransfer?.types.includes('Files')) return;
              e.preventDefault();
              feedDragOver = true;
            }}
            ondragleave={(e) => {
              // Ignore leaves onto child cards so the highlight doesn't flicker.
              if ((e.currentTarget as Node).contains(e.relatedTarget as Node | null)) return;
              feedDragOver = false;
            }}
            ondrop={(e) => {
              feedDragOver = false;
              handleFeedDrop(e);
            }}
          >
            <InboxGrid bind:tagFilter={inboxTagFilter} onselect={openView} onconnect={openConnectMenu} />
          </div>
        {/if}
      {:else if bodyPage === 'todos'}
        {#if TodosPageComponent}
          <TodosPageComponent bind:quickDraft={todoQuickDraft} bind:tagFilter={todosTagFilter} onselect={openView} onaddtodo={openAddTodo} onaddtodoincollection={openAddTodoInCollection} />
        {/if}
      {:else if bodyPage === 'search'}
        {#if SearchPageComponent}
          <SearchPageComponent
            query={searchQuery}
            onquerychange={handleSearchQueryChange}
            onclose={() => navTo('inbox')}
            onselect={openView}
            onfocuscollection={navToCollection}
            focusOnMount={!isTouch}
            focusNonce={searchFocusNonce}
          />
        {/if}
      {:else}
        {#if CollectionsPageComponent}
          <CollectionsPageComponent onselect={openView} onfocuscollection={navToCollection} ongroupboard={navToGroupBoard} />
        {/if}
      {/if}
    {/if}
{/snippet}

<svelte:window onkeydown={handleGlobalKeydown} onclickcapture={handleAppLinkClick} />

{#if $layout === 'sidebar'}
  <SidebarShell bind:this={sidebarShell} route={shellRoute} {navTo} {navToCollection} onsearch={navToSearch} {viewTodoCount} {totalTodoCount} onaddgroup={openGroupForm} onopensettings={openSettings} onopenhelp={() => shortcutHelpOpen = true} bind:userMenu>
    {#snippet children()}{@render shellBody()}{/snippet}
  </SidebarShell>
{:else}
  <ClassicShell route={shellRoute} {navTo} onsearch={navToSearch} {viewTodoCount} {totalTodoCount} onaddgroup={openGroupForm} onopensettings={openSettings} onopenhelp={() => shortcutHelpOpen = true} bind:userMenu>
    {#snippet children()}{@render shellBody()}{/snippet}
  </ClassicShell>
{/if}

<MobileTabBar page={bodyPage} planCount={viewTodoCount} navTo={(page) => { sidebarShell?.collapseSidebar(); navTo(page); }} oncapture={() => bodyPage === 'todos' ? openAddTodo('') : bodyPage === 'collections' ? (showCollectionForm = true) : (captureSheetOpen = true)} />

<!-- Focus mode: a route-driven popup (#/collection/:id) over the page the
     user was on. Rendered here, not in the shell body, so the backdrop can
     dim the whole shell — header, sidebar and all. -->
{#if route.page === 'collection' && route.collectionId}
  {#if CollectionFocusPageComponent}
    <CollectionFocusPageComponent
      collectionId={route.collectionId}
      onselect={openView}
      onexit={exitFocus}
    />
  {/if}
{/if}

{#if route.page === 'groupBoard' && route.groupId}
  {#if GroupBoardPageComponent}
    <GroupBoardPageComponent
      groupId={route.groupId}
      onselect={openView}
      onexit={exitFocus}
      onfocuscollection={navToCollection}
    />
  {/if}
{/if}

{#if shownItem}
  {#if ViewCardModalComponent}
    <!--
      Prefer the live copy from the items store so background updates —
      metadata enrichment, transcription, remote sync — appear in the open
      modal instead of the stale snapshot taken when it was opened. The
      snapshot fallback covers the moment an item is deleted elsewhere
      while the modal is closing.
    -->
    <!-- Keyed: following a link swaps the card, and the modal's own state
         (open menus, its closing latch) must not carry over. -->
    {#key shownItem.id}
      <ViewCardModalComponent item={$items[shownItem.id] ?? shownItem} onclose={closeViewModal} />
    {/key}
  {/if}
{/if}

{#if activeModal}
  {#if AddEntryModalComponent}
    <AddEntryModalComponent
      type={activeModal}
      editItem={editingItem}
      collectionId={preselectedCollectionId}
      prefillTitle={notePrefillTitle}
      {prefillTags}
      prefillPlan={activeModal === 'todo' ? todoPrefillPlan : null}
      {prefillFile}
      onclose={closeModal}
      ondelete={async (item: InboxItem) => { await deleteItem(item.id, item); closeModal(); }}
    />
  {/if}
{/if}

{#if showCollectionForm}
  {#if CollectionFormModalComponent}
    <CollectionFormModalComponent onclose={() => showCollectionForm = false} onsave={handleCreateCollection} />
  {/if}
{/if}

{#if showGroupForm}
  {#if GroupFormModalComponent}
    <GroupFormModalComponent onclose={() => showGroupForm = false} onsave={handleCreateGroup} />
  {/if}
{/if}

{#if captureSheetOpen}
  <CaptureSheet
    oncapture={handleQuickCapture}
    onfile={handleFile}
    onrecord={handleRecord}
    onclose={() => (captureSheetOpen = false)}
    tags={filterTags('inbox')}
  />
{/if}
{#if settingsOpen && SettingsModalComponent}
  <SettingsModalComponent bind:open={settingsOpen} initialSection={settingsInitialSection}/>
{/if}
{#if shortcutHelpOpen && KeyboardShortcutsModalComponent}
  <KeyboardShortcutsModalComponent onclose={() => shortcutHelpOpen = false} />
{/if}
{#if commandPaletteOpen && CommandPaletteComponent}
  <CommandPaletteComponent {commands} onrun={runCommand} onclose={() => commandPaletteOpen = false} />
{/if}
<Toast />

<style>
  /* Inbox add-entry toolbar — the only chrome that lives with the page
     content (rendered into the shell's main slot). All header/footer styling
     belongs to the shell component. */
  /* Wraps the inbox feed so a file dragged anywhere over it can be dropped.
     A dashed accent outline appears on drag-over; no layout shift (the
     outline draws outside the box). */
  .feed-dropzone {
    border-radius: 0.85rem;
    outline: 2px dashed transparent;
    outline-offset: 4px;
    transition: outline-color 0.12s ease;
  }
  .feed-dropzone.drag-over {
    outline-color: var(--accent-text);
  }

  .page-heading {
    display: flex;
    align-items: start;
    flex-direction: column;
    gap: 0.3rem;
    padding: 0.5rem 0 0.5rem;
  }
  .page-heading h1 {
    font-size: clamp(1.8rem, 3vw, 2.35rem);
    font-weight: 650;
    letter-spacing: -0.045em;
    line-height: 1.2;
  }
  .page-description {
    color: var(--text-muted);
    font-size: 0.85rem;
    padding-bottom: 0.25rem;
  }
  @media (max-width: 600px) {
    .page-heading { padding: 0; }
    .page-toolbar.page-toolbar { display: none; }
    .page-heading h1 { font-size: 1.5rem; letter-spacing: -0.03em; }
    .page-description { display: none; }
  }
  .page-toolbar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .capture-trigger {
    display: block;
    width: 100%;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 0.85rem;
    padding: 0.6rem 0.9rem;
    text-align: left;
    color: var(--text-muted);
    font: inherit;
    cursor: pointer;
  }
</style>
