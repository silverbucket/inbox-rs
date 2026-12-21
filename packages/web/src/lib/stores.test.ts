// @vitest-environment jsdom

import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardDraftKey, createCardDraft, writeCardDraft } from './card-draft';

// Mock the RS module to prevent RemoteStorage initialization side effects
const { mockFetchFileBlobUrl } = vi.hoisted(() => {
  const mockFetchFileBlobUrl = vi.fn();
  return { mockFetchFileBlobUrl };
});

const { mockRs, mockInbox } = vi.hoisted(() => {
  const mockInbox = {
    getAll: vi.fn().mockResolvedValue({}),
    getConfig: vi.fn().mockResolvedValue({}),
    getAllCollections: vi.fn().mockResolvedValue({}),
    getAllGroups: vi.fn().mockResolvedValue({}),
    getAllColumnSets: vi.fn().mockResolvedValue({}),
    storeColumnSet: vi.fn().mockResolvedValue(undefined),
    removeColumnSet: vi.fn().mockResolvedValue(undefined),
    onChange: vi.fn(),
    store: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    removeFile: vi.fn().mockResolvedValue(undefined),
    getFile: vi.fn().mockResolvedValue(undefined),
    storeCollection: vi.fn().mockResolvedValue(undefined),
    removeCollection: vi.fn().mockResolvedValue(undefined),
    storeGroup: vi.fn().mockResolvedValue(undefined),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    setConfig: vi.fn().mockResolvedValue(undefined),
    getUserSettings: vi.fn().mockResolvedValue(undefined),
    setUserSettings: vi.fn().mockResolvedValue(undefined),
  };
  const mockRs = {
    access: { claim: vi.fn() },
    caching: { enable: vi.fn() },
    on: vi.fn(),
    remote: {},
    startSync: vi.fn(),
    disconnect: vi.fn(),
    inbox: mockInbox,
  };
  return { mockRs, mockInbox };
});

vi.mock('./rs', () => {
  return {
    default: mockRs,
    fetchFileBlobUrl: mockFetchFileBlobUrl,
    fetchFileWithAuth: vi.fn(),
  };
});

const { mockFetchLinkMetadata } = vi.hoisted(() => ({
  mockFetchLinkMetadata: vi.fn(),
}));
vi.mock('./link-metadata', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./link-metadata')>()),
  fetchLinkMetadata: mockFetchLinkMetadata,
}));

// Mock clean-for-storage
vi.mock('./clean-for-storage', () => ({
  cleanForStorage: (x: any) => x,
}));

import type {
  BookmarkItem,
  Collection,
  CollectionGroup,
  ColumnSet,
  InboxItem,
} from '@inbox-rs/rs-module';
import { enrichBookmark } from './enrich';
import {
  activeGroupIds,
  allTodos,
  appConfig,
  archivedCollections,
  archivedGroups,
  authorizationRequired,
  blobUrls,
  clearSessionVisibleTodos,
  collectionItems,
  collections,
  connected,
  connectionStatus,
  createCollection,
  deleteCollection,
  deleteGroup,
  deleteItem,
  enableCollectionFilter,
  explicitTodoPick,
  favoriteCollectionIds,
  groupCollections,
  groups,
  hiddenCollectionIds,
  holdColumnSetMove,
  inactiveCollectionIds,
  items,
  keepTodoVisible,
  loadFileBlobUrl,
  moveCollectionToGroup,
  moveItemToCollection,
  moveStoredItemToDay,
  openTodos,
  orphanCollections,
  pendingMigrationCount,
  removeItemFromCollection,
  reorderCollectionItems,
  reorderGroupCollections,
  reorderGroups,
  reorderTodosGlobal,
  reorderUnfiledTodos,
  restoreItem,
  sessionPinGeneration,
  sessionVisibleTodoIds,
  setActiveGroupFilters,
  setCollectionArchived,
  setGroupArchived,
  setItemArchived,
  setItemPinned,
  setItemPlan,
  soleVisibleCollectionId,
  soloCollectionFilter,
  soloGroupFilter,
  spliceIntoOrder,
  storeArticleText,
  storeCollection,
  storedColumnSets,
  storeGroup,
  storeItem,
  syncedThisSession,
  syncing,
  todoItems,
  toggleCollectionFilter,
  toggleFavoriteCollection,
  toggleGroupFilter,
  triageToTodo,
  updateConfig,
  updateItem,
  updateUserSettings,
  userAddress,
  userSettings,
  visibleGroupedCollections,
  visibleOnCalendarTodos,
  visibleOpenTodos,
  visibleTodos,
} from './stores';

/**
 * rs.on() handlers are registered at module load time.
 * Capture them once before any test clears mocks.
 * Multiple handlers may be registered per event (e.g. sync-done has
 * hideSync, scheduleReload, and a debug logger).
 */
const rsHandlerMap: Record<string, Array<(...args: any[]) => any>> = {};
function captureRsHandlers() {
  if (Object.keys(rsHandlerMap).length > 0) return;
  for (const [event, handler] of mockRs.on.mock.calls as [
    string,
    (...args: any[]) => any,
  ][]) {
    rsHandlerMap[event] ??= [];
    rsHandlerMap[event].push(handler);
  }
}
captureRsHandlers();

/** Fire all registered handlers for an RS event */
function emitRsEvent(event: string, ...args: any[]) {
  for (const handler of rsHandlerMap[event] ?? []) {
    handler(...args);
  }
}

/** Capture the onChange handler registered at module load time (before mocks are cleared) */
const onChangeHandler = mockInbox.onChange.mock.calls[0]?.[0] as
  | ((event: any) => void)
  | undefined;

/** Simulate a remoteStorage module change event with per-item data */
function emitModuleChange(event: {
  relativePath: string;
  origin?: string;
  newValue?: any;
  oldValue?: any;
  lastCommonValue?: any;
}) {
  if (onChangeHandler) onChangeHandler({ origin: 'remote', ...event });
}

/**
 * Item change events are batched (50ms window) before they hit the stores —
 * see the queueItemChange buffer in stores.ts. Await this after
 * emitModuleChange for `items/` paths to observe the applied state.
 */
async function flushItemChangeBatch() {
  await new Promise((resolve) => setTimeout(resolve, 60));
}

/** Backwards-compat: single-handler lookup for events with one handler (e.g. 'connected') */
const rsHandlers = new Proxy({} as Record<string, (...args: any[]) => any>, {
  get: (_target, prop: string) => {
    const handlers = rsHandlerMap[prop];
    return handlers?.[handlers.length - 1];
  },
});

describe('loadFileBlobUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    blobUrls.set({});
    connected.set(true);
  });

  it('fetches file and stores blob URL in blobUrls store', async () => {
    mockFetchFileBlobUrl.mockResolvedValue('blob:test/123');

    loadFileBlobUrl('files/photo.jpg');

    // Wait for the async fetch to complete
    await vi.waitFor(() => {
      expect(get(blobUrls)['files/photo.jpg']).toBe('blob:test/123');
    });

    expect(mockFetchFileBlobUrl).toHaveBeenCalledWith(
      'files/photo.jpg',
      undefined,
    );
  });

  it('forwards mimeType through to fetchFileBlobUrl', async () => {
    // Callers (ImageCard, BookmarkCard, ViewCardModal) pass the item's
    // mimeType so the resulting blob gets a clean type instead of whatever
    // the server echoes back (5apps appends `; charset=binary`, which
    // Chrome refuses to render).
    mockFetchFileBlobUrl.mockResolvedValue('blob:test/typed');

    loadFileBlobUrl('files/photo.jpg', 'image/jpeg');

    await vi.waitFor(() => {
      expect(get(blobUrls)['files/photo.jpg']).toBe('blob:test/typed');
    });

    expect(mockFetchFileBlobUrl).toHaveBeenCalledWith(
      'files/photo.jpg',
      'image/jpeg',
    );
  });

  it('does not fetch if blob URL already exists', () => {
    blobUrls.set({ 'files/photo.jpg': 'blob:existing/456' });

    loadFileBlobUrl('files/photo.jpg');

    expect(mockFetchFileBlobUrl).not.toHaveBeenCalled();
  });

  it('reads from the local cache (not the network) when not connected', async () => {
    // Regression: a file captured while disconnected is persisted to the local
    // cache (alongside its metadata) and must still render after a reload,
    // without hitting the remote.
    connected.set(false);
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    mockInbox.getFile.mockResolvedValue({ data: bytes, mimeType: 'image/png' });
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:cache/photo');

    loadFileBlobUrl('files/photo.jpg', 'image/png');

    await vi.waitFor(() => {
      expect(get(blobUrls)['files/photo.jpg']).toBe('blob:cache/photo');
    });
    expect(mockFetchFileBlobUrl).not.toHaveBeenCalled();
    expect(mockInbox.getFile).toHaveBeenCalledWith('files/photo.jpg');

    createObjectURL.mockRestore();
  });

  it('stores no blob URL when the cache has no bytes while disconnected', async () => {
    connected.set(false);
    mockInbox.getFile.mockResolvedValue(undefined);

    loadFileBlobUrl('files/missing.jpg');

    await vi.waitFor(() => {
      expect(mockInbox.getFile).toHaveBeenCalledWith('files/missing.jpg');
    });
    expect(get(blobUrls)['files/missing.jpg']).toBeUndefined();
  });

  it('does not fetch for empty filePath', () => {
    loadFileBlobUrl('');

    expect(mockFetchFileBlobUrl).not.toHaveBeenCalled();
  });

  it('does not store blob URL when fetch returns null', async () => {
    mockFetchFileBlobUrl.mockResolvedValue(null);

    loadFileBlobUrl('files/missing.jpg');

    // Wait for the async fetch to complete
    await vi.waitFor(() => {
      expect(mockFetchFileBlobUrl).toHaveBeenCalled();
    });

    // Small delay to ensure the .then() callback has run
    await new Promise((r) => setTimeout(r, 10));
    expect(get(blobUrls)['files/missing.jpg']).toBeUndefined();
  });

  it('deduplicates concurrent requests for the same path', async () => {
    let resolveFirst!: (url: string) => void;
    mockFetchFileBlobUrl.mockReturnValue(
      new Promise<string>((r) => {
        resolveFirst = r;
      }),
    );

    loadFileBlobUrl('files/photo.jpg');
    loadFileBlobUrl('files/photo.jpg');
    loadFileBlobUrl('files/photo.jpg');

    // The loader checks the local cache first (async), so the network fetch
    // fires a microtask later — wait for it, then confirm it only fired once.
    await vi.waitFor(() => {
      expect(mockFetchFileBlobUrl).toHaveBeenCalled();
    });
    expect(mockFetchFileBlobUrl).toHaveBeenCalledTimes(1);

    resolveFirst('blob:test/deduped');
    await vi.waitFor(() => {
      expect(get(blobUrls)['files/photo.jpg']).toBe('blob:test/deduped');
    });
  });

  it('allows re-fetch after a failed attempt', async () => {
    mockFetchFileBlobUrl.mockResolvedValueOnce(null);

    loadFileBlobUrl('files/retry.jpg');

    // Wait for first attempt to complete
    await vi.waitFor(() => {
      expect(mockFetchFileBlobUrl).toHaveBeenCalledTimes(1);
    });
    await new Promise((r) => setTimeout(r, 10));

    // Second attempt should be allowed since first failed (no blob URL stored)
    mockFetchFileBlobUrl.mockResolvedValueOnce('blob:test/retry-ok');
    loadFileBlobUrl('files/retry.jpg');

    await vi.waitFor(() => {
      expect(get(blobUrls)['files/retry.jpg']).toBe('blob:test/retry-ok');
    });

    expect(mockFetchFileBlobUrl).toHaveBeenCalledTimes(2);
  });

  it('handles multiple different files independently', async () => {
    mockFetchFileBlobUrl
      .mockResolvedValueOnce('blob:test/a')
      .mockResolvedValueOnce('blob:test/b');

    loadFileBlobUrl('files/a.jpg');
    loadFileBlobUrl('files/b.png');

    await vi.waitFor(() => {
      const urls = get(blobUrls);
      expect(urls['files/a.jpg']).toBe('blob:test/a');
      expect(urls['files/b.png']).toBe('blob:test/b');
    });

    expect(mockFetchFileBlobUrl).toHaveBeenCalledTimes(2);
  });
});

describe('blob URL cleanup (memory leak prevention)', () => {
  let revokeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    blobUrls.set({});
    connected.set(true);
    // Spy on revoke so we can assert cleanup behavior.
    // Do NOT call vi.clearAllMocks() here — it would wipe the captured
    // rs.on() calls that other tests (and emitRsEvent) rely on.
    revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    revokeSpy?.mockRestore();
    blobUrls.set({});
  });

  it('revokes and removes blob URL when deleteItem is called with a file-backed item', async () => {
    blobUrls.set({ 'files/photo.jpg': 'blob:mem/abc123' });

    const fileItem: InboxItem = {
      id: 'note-with-photo',
      type: 'note',
      title: 'test',
      body: '',
      createdAt: new Date().toISOString(),
      filePath: 'files/photo.jpg',
    } as any;

    await deleteItem('note-with-photo', fileItem);

    expect(revokeSpy).toHaveBeenCalledWith('blob:mem/abc123');
    expect(get(blobUrls)['files/photo.jpg']).toBeUndefined();
  });

  it('revokes all blob URLs on disconnect (via captured handler)', () => {
    blobUrls.set({
      'files/a.jpg': 'blob:mem/a',
      'files/b.mp3': 'blob:mem/b',
    });

    // Use the test helper that fires all captured handlers for the event.
    // This avoids mutating mock state.
    emitRsEvent('disconnected');

    expect(revokeSpy).toHaveBeenCalledWith('blob:mem/a');
    expect(revokeSpy).toHaveBeenCalledWith('blob:mem/b');
    expect(get(blobUrls)).toEqual({});
  });

  it('does not throw when revoking during disconnect with no blobs', () => {
    blobUrls.set({});

    expect(() => emitRsEvent('disconnected')).not.toThrow();
    expect(get(blobUrls)).toEqual({});
  });
});

// ---- Helpers for collection/group tests ----

function makeCollection(id: string, groupId?: string): Collection {
  return {
    id,
    name: `Collection ${id}`,
    itemIds: [],
    createdAt: new Date().toISOString(),
    ...(groupId ? { groupId } : {}),
  };
}

function makeGroup(id: string, collectionIds: string[] = []): CollectionGroup {
  return {
    id,
    name: `Group ${id}`,
    collectionIds,
    createdAt: new Date().toISOString(),
  };
}

function makeTodo(id: string, overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    type: 'todo',
    title: `Todo ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as InboxItem;
}

function makeLegacyVoiceMemo(id: string): InboxItem {
  return {
    id,
    type: 'voice-memo',
    title: `Voice memo ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    filePath: `files/${id}.m4a`,
    mimeType: 'audio/mp4',
  } as unknown as InboxItem;
}

describe('archive operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('archives and restores cards with a manual archive reason', async () => {
    items.set({ t1: makeTodo('t1') });

    await setItemArchived('t1', true);
    expect(get(items).t1).toMatchObject({
      archived: true,
      archiveReason: 'manual',
    });
    expect(get(items).t1.archivedAt).toBeTruthy();

    await setItemArchived('t1', false);
    expect(get(items).t1.archived).toBeUndefined();
    expect(get(items).t1.archivedAt).toBeUndefined();
    expect(get(items).t1.archiveReason).toBeUndefined();
  });

  it('hides archived collections and exposes them for restoration', async () => {
    groups.set({ g1: makeGroup('g1', ['c1']) });
    collections.set({ c1: makeCollection('c1', 'g1') });
    items.set({ t1: makeTodo('t1', { collectionId: 'c1' }) });

    await setCollectionArchived('c1', true);
    expect(get(groupCollections).g1).toEqual([]);
    expect(get(visibleTodos)).toEqual([]);
    expect(get(archivedCollections).map((collection) => collection.id)).toEqual(
      ['c1'],
    );

    await setCollectionArchived('c1', false);
    expect(get(groupCollections).g1.map((collection) => collection.id)).toEqual(
      ['c1'],
    );
  });

  it('hides archived groups as a unit without changing their children', async () => {
    groups.set({ g1: makeGroup('g1', ['c1']) });
    collections.set({ c1: makeCollection('c1', 'g1') });

    await setGroupArchived('g1', true);
    expect(get(visibleGroupedCollections)).toEqual([]);
    expect(get(archivedGroups).map((group) => group.id)).toEqual(['g1']);
    expect(get(collections).c1.archived).toBeUndefined();

    await setGroupArchived('g1', false);
    expect(get(visibleGroupedCollections)[0]?.collections[0]?.id).toBe('c1');
  });
});

describe('setItemPlan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
  });

  it('planning a dated, posted todo drops the schedule and calendar receipt', async () => {
    const dated = makeTodo('t1', {
      title: 'Renew passport',
      pinned: true,
      collectionId: 'c1',
      startsAt: '2026-11-20T09:00:00.000Z',
      endsAt: '2026-11-20T10:00:00.000Z',
      allDay: false,
      scheduleKind: 'task',
      eventUrl: 'https://cal.example.org/t1.ics',
      eventEtag: '"e1"',
      archived: true,
      archivedAt: '2026-11-01T00:00:00.000Z',
      archiveReason: 'calendar',
    });
    items.set({ t1: dated });

    await setItemPlan(dated, { planKind: 'week', planStart: '2026-11-09' });

    const saved = get(items).t1;
    expect(saved).toMatchObject({
      title: 'Renew passport',
      pinned: true,
      collectionId: 'c1',
      planKind: 'week',
      planStart: '2026-11-09',
    });
    for (const key of [
      'startsAt',
      'endsAt',
      'allDay',
      'scheduleKind',
      'eventUrl',
      'eventEtag',
      'archived',
      'archivedAt',
      'archiveReason',
    ] as const) {
      expect(saved[key]).toBeUndefined();
    }
  });

  it('keeps a manual archive when planning a dated todo', async () => {
    const dated = makeTodo('t1', {
      startsAt: '2026-11-20T09:00:00.000Z',
      scheduleKind: 'task',
      archived: true,
      archivedAt: '2026-11-01T00:00:00.000Z',
      archiveReason: 'manual',
    });
    items.set({ t1: dated });

    await setItemPlan(dated, { planKind: 'next' });

    expect(get(items).t1).toMatchObject({
      planKind: 'next',
      archived: true,
      archiveReason: 'manual',
    });
    expect(get(items).t1.startsAt).toBeUndefined();
  });

  it('clearing a plan leaves every other field alone', async () => {
    const planned = makeTodo('t1', {
      title: 'Learn sourdough',
      pinned: true,
      collectionId: 'c1',
      location: 'Kitchen',
      planKind: 'someday',
    });
    items.set({ t1: planned });

    await setItemPlan(planned, null);

    const saved = get(items).t1;
    expect(saved.planKind).toBeUndefined();
    expect(saved.planStart).toBeUndefined();
    expect(saved).toMatchObject({
      title: 'Learn sourdough',
      pinned: true,
      collectionId: 'c1',
      location: 'Kitchen',
    });
  });
});

describe('moveStoredItemToDay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
  });

  it('builds on the stored copy and keeps the time and length', async () => {
    const stale = makeTodo('t1', {
      title: 'Old title',
      startsAt: new Date(2026, 10, 6, 14, 0).toISOString(),
      endsAt: new Date(2026, 10, 6, 15, 30).toISOString(),
      scheduleKind: 'event',
    });
    items.set({ t1: { ...stale, title: 'Edited elsewhere' } });

    await moveStoredItemToDay(stale, new Date(2026, 10, 12));

    const saved = get(items).t1;
    const start = new Date(saved.startsAt as string);
    const end = new Date(saved.endsAt as string);
    expect(saved.title).toBe('Edited elsewhere');
    expect(saved.scheduleKind).toBe('event');
    expect([start.getDate(), start.getHours()]).toEqual([12, 14]);
    expect((end.getTime() - start.getTime()) / 60_000).toBe(90);
  });
});

describe('triageToTodo / restoreItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
  });

  const card = () =>
    ({
      ...makeTodo('n1', { title: 'Plan the gig' }),
      type: 'note',
      body: 'Book the room',
      isTodo: undefined,
      completed: undefined,
      cancelled: true,
    }) as unknown as InboxItem;

  it('makes an inbox card a planned todo, keeping its content', async () => {
    const before = card();
    items.set({ n1: before });
    const change = await triageToTodo(before, {
      plan: { planKind: 'week', planStart: '2026-11-02' },
    });
    const saved = get(items).n1;
    expect(saved).toMatchObject({
      isTodo: true,
      completed: false,
      title: 'Plan the gig',
      planKind: 'week',
      planStart: '2026-11-02',
    });
    expect(saved).not.toHaveProperty('cancelled');
    expect(change.before).toEqual(before);
    expect(change.after).toEqual(saved);
  });

  it('dates a todo for a day and drops a calendar receipt', async () => {
    const before = {
      ...card(),
      startsAt: new Date(2026, 10, 1, 18).toISOString(),
      scheduleKind: 'event',
      eventUrl: 'https://cal.example.org/n1.ics',
      eventEtag: '"e"',
    } as InboxItem;
    items.set({ n1: before });
    await triageToTodo(before, { day: new Date(2026, 10, 6) });
    const saved = get(items).n1;
    const start = new Date(saved.startsAt as string);
    expect(saved.isTodo).toBe(true);
    expect(saved.scheduleKind).toBe('task');
    expect([start.getDate(), start.getHours()]).toEqual([6, 18]);
    expect(saved.eventUrl).toBeUndefined();
    expect(saved.eventEtag).toBeUndefined();
  });

  it('undo puts the card back as it was', async () => {
    const before = card();
    items.set({ n1: before });
    const change = await triageToTodo(before, {
      plan: { planKind: 'someday' },
    });
    await expect(restoreItem(change)).resolves.toBe(true);
    const saved = get(items).n1;
    expect(saved.isTodo).toBeFalsy();
    expect(saved.planKind).toBeUndefined();
    expect(saved.title).toBe('Plan the gig');
  });

  it('undo keeps an edit that synced in after the action', async () => {
    const before = card();
    items.set({ n1: before });
    const change = await triageToTodo(before, {
      plan: { planKind: 'someday' },
    });
    // Another device renames the card before Undo is pressed.
    items.update((all) => ({
      ...all,
      n1: { ...all.n1, title: 'Plan the tour' },
    }));
    vi.mocked(mockInbox.store).mockClear();
    await restoreItem(change);
    const saved = get(items).n1;
    expect(saved.title).toBe('Plan the tour');
    expect(saved.isTodo).toBeFalsy();
    expect(saved.planKind).toBeUndefined();
    expect(mockInbox.store).toHaveBeenCalledOnce();
  });

  it('undoing a filing writes the card once and empties the collection', async () => {
    const before = card();
    items.set({ n1: before });
    collections.set({ c1: makeCollection('c1') });
    await moveItemToCollection('n1', 'c1');
    expect(get(collections).c1.itemIds).toEqual(['n1']);
    const change = { before, after: get(items).n1 };
    vi.mocked(mockInbox.store).mockClear();
    await restoreItem(change);
    expect(get(items).n1.collectionId).toBeUndefined();
    expect(get(collections).c1.itemIds).toEqual([]);
    expect(mockInbox.store).toHaveBeenCalledOnce();
    expect(mockInbox.storeCollection).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'c1', itemIds: [] }),
    );
  });

  it('undo does nothing once the card is gone', async () => {
    const before = card();
    items.set({ n1: before });
    const change = await triageToTodo(before, {
      plan: { planKind: 'someday' },
    });
    items.set({});
    await expect(restoreItem(change)).resolves.toBe(false);
    expect(get(items).n1).toBeUndefined();
  });
  it('undo sends the card to the inbox when its old collection is gone', async () => {
    const before = { ...card(), collectionId: 'gone' } as InboxItem;
    const after = { ...card(), collectionId: 'here' } as InboxItem;
    collections.set({
      here: { id: 'here', name: 'Here', itemIds: ['n1'], createdAt: '' },
    } as never);
    items.set({ n1: after });
    await expect(restoreItem({ before, after })).resolves.toBe(true);
    expect(get(items).n1).not.toHaveProperty('collectionId');
    expect(get(collections).here.itemIds).toEqual([]);
  });
});

describe('config update races', () => {
  beforeEach(() => {
    appConfig.set({});
    mockInbox.setConfig.mockReset().mockResolvedValue(undefined);
  });

  it('keeps favorites when startup cache replay arrives after an edit', async () => {
    await updateConfig({ favoriteCollectionIds: ['c1'] });
    emitModuleChange({
      relativePath: 'config/app',
      origin: 'local',
      newValue: {},
    });
    expect(get(appConfig).favoriteCollectionIds).toEqual(['c1']);
  });

  it('keeps a remote removal authoritative over startup cache replay', () => {
    emitModuleChange({ relativePath: 'config/app', newValue: {} });
    emitModuleChange({
      relativePath: 'config/app',
      origin: 'local',
      newValue: { favoriteCollectionIds: ['c1'] },
    });
    expect(get(appConfig).favoriteCollectionIds).toBeUndefined();
  });

  it('keeps favorites changed while another settings write fails', async () => {
    let rejectWrite!: (error: Error) => void;
    mockInbox.setConfig.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
    appConfig.set({ groupsOrder: ['g1'] });
    const pending = updateConfig({ groupsOrder: ['g2'] });
    await updateConfig({ favoriteCollectionIds: ['c1'] });
    rejectWrite(new Error('write failed'));
    await expect(pending).rejects.toThrow('write failed');
    expect(get(appConfig)).toEqual({
      groupsOrder: ['g1'],
      favoriteCollectionIds: ['c1'],
    });
  });

  it('preserves saved favorites and both toggles made during startup', async () => {
    let resolveRead!: (config: object) => void;
    mockInbox.getConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const loading = rsHandlers.connected();
    const first = toggleFavoriteCollection('c2');
    const second = toggleFavoriteCollection('c3');
    resolveRead({ favoriteCollectionIds: ['c1'] });
    await Promise.all([loading, first, second]);
    expect(get(appConfig).favoriteCollectionIds).toEqual(['c1', 'c2', 'c3']);
    expect(mockInbox.setConfig).toHaveBeenLastCalledWith({
      favoriteCollectionIds: ['c1', 'c2', 'c3'],
    });
  });

  it('loads saved favorites before an overlapping edit that fails', async () => {
    let resolveRead!: (config: object) => void;
    mockInbox.getConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const loading = rsHandlers.connected();
    mockInbox.setConfig.mockRejectedValueOnce(new Error('write failed'));
    const editing = updateConfig({ groupsOrder: ['g1'] });
    const failedEdit = expect(editing).rejects.toThrow('write failed');
    expect(mockInbox.setConfig).not.toHaveBeenCalled();
    resolveRead({ favoriteCollectionIds: ['c1'] });
    await loading;
    await failedEdit;
    expect(get(appConfig)).toEqual({ favoriteCollectionIds: ['c1'] });
    await updateConfig({ groupsOrder: ['g2'] });
    expect(mockInbox.setConfig).toHaveBeenLastCalledWith({
      favoriteCollectionIds: ['c1'],
      groupsOrder: ['g2'],
    });
  });

  it('keeps favorites received while the initial config read is pending', async () => {
    let resolveRead!: (config: object) => void;
    mockInbox.getConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const pending = rsHandlers.connected();
    emitModuleChange({
      relativePath: 'config/app',
      newValue: { favoriteCollectionIds: ['c1'] },
    });
    resolveRead({});
    await pending;
    expect(get(appConfig).favoriteCollectionIds).toEqual(['c1']);
  });
});

describe('favoriteCollectionIds', () => {
  beforeEach(() => {
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('skips missing, archived and archived-group collections but keeps their ids', () => {
    groups.set({
      g1: makeGroup('g1', ['c1']),
      g2: { ...makeGroup('g2', ['c2']), archived: true },
    });
    collections.set({
      c1: makeCollection('c1', 'g1'),
      c2: makeCollection('c2', 'g2'),
      c3: { ...makeCollection('c3', 'g1'), archived: true },
    });
    appConfig.set({ favoriteCollectionIds: ['c2', 'gone', 'c3', 'c1'] });

    expect(get(favoriteCollectionIds)).toEqual(['c1']);
    expect(get(appConfig).favoriteCollectionIds).toEqual([
      'c2',
      'gone',
      'c3',
      'c1',
    ]);

    groups.update((g) => ({ ...g, g2: { ...g.g2, archived: false } }));
    expect(get(favoriteCollectionIds)).toEqual(['c2', 'c1']);
  });
});

function makeVersionedNote(id: string, version: number): InboxItem {
  return {
    id,
    type: 'note',
    title: `Note ${id}`,
    body: `Body ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    _migrateVersion: version,
  } as InboxItem;
}

describe('groupCollections', () => {
  beforeEach(() => {
    collections.set({});
    groups.set({});
  });

  it('shows collections listed in group.collectionIds', () => {
    const col1 = makeCollection('c1', 'g1');
    const col2 = makeCollection('c2', 'g1');
    const group = makeGroup('g1', ['c1', 'c2']);

    collections.set({ c1: col1, c2: col2 });
    groups.set({ g1: group });

    const result = get(groupCollections);
    expect(result.g1).toHaveLength(2);
    expect(result.g1[0].id).toBe('c1');
    expect(result.g1[1].id).toBe('c2');
  });

  it('shows collections with groupId but missing from collectionIds', () => {
    const col1 = makeCollection('c1', 'g1');
    const col2 = makeCollection('c2', 'g1');
    // Group only knows about c1, but c2 also has groupId pointing here
    const group = makeGroup('g1', ['c1']);

    collections.set({ c1: col1, c2: col2 });
    groups.set({ g1: group });

    const result = get(groupCollections);
    expect(result.g1).toHaveLength(2);
    expect(result.g1[0].id).toBe('c1');
    expect(result.g1[1].id).toBe('c2');
  });

  it('preserves collectionIds order and appends orphans after', () => {
    const col1 = makeCollection('c1', 'g1');
    const col2 = makeCollection('c2', 'g1');
    const col3 = makeCollection('c3', 'g1');
    // Group has c2 then c1 in order; c3 is orphaned
    const group = makeGroup('g1', ['c2', 'c1']);

    collections.set({ c1: col1, c2: col2, c3: col3 });
    groups.set({ g1: group });

    const result = get(groupCollections);
    expect(result.g1.map((c) => c.id)).toEqual(['c2', 'c1', 'c3']);
  });

  it('filters out stale collectionIds entries', () => {
    const col1 = makeCollection('c1', 'g1');
    // Group references c1 and c_deleted, but c_deleted doesn't exist
    const group = makeGroup('g1', ['c1', 'c_deleted']);

    collections.set({ c1: col1 });
    groups.set({ g1: group });

    const result = get(groupCollections);
    expect(result.g1).toHaveLength(1);
    expect(result.g1[0].id).toBe('c1');
  });

  it('does not show collection in stale group after move', () => {
    // Partial write: collection moved to g2 but g1.collectionIds still references it
    const col1 = makeCollection('c1', 'g2');
    const oldGroup = makeGroup('g1', ['c1']);
    const newGroup = makeGroup('g2', []);

    collections.set({ c1: col1 });
    groups.set({ g1: oldGroup, g2: newGroup });

    const result = get(groupCollections);
    // c1 should only appear in g2 (its actual groupId), not g1
    expect(result.g1).toHaveLength(0);
    expect(result.g2).toHaveLength(1);
    expect(result.g2[0].id).toBe('c1');
  });

  it('returns empty array for group with no collections', () => {
    const group = makeGroup('g1', []);
    groups.set({ g1: group });

    const result = get(groupCollections);
    expect(result.g1).toEqual([]);
  });
});

describe('todoItems ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    appConfig.set({});
  });

  it('stores a new todo while disconnected without groups or collections as unfiled', async () => {
    connected.set(false);
    collections.set({});
    groups.set({});
    const todo = makeTodo('quick', {
      title: 'Quick thought',
      completed: false,
      isTodo: true,
    });

    await storeItem(todo);

    expect(mockInbox.store).toHaveBeenCalledWith(todo, undefined, undefined);
    expect(get(items).quick).toMatchObject({
      id: 'quick',
      title: 'Quick thought',
      type: 'todo',
      completed: false,
      isTodo: true,
    });
    expect(get(items).quick.collectionId).toBeUndefined();
    expect(get(todoItems).map((t) => t.id)).toEqual(['quick']);
  });

  it('keeps configured open todo order and falls back to newest-first for new todos', () => {
    items.set({
      t1: makeTodo('t1', { createdAt: '2026-01-01T00:00:00.000Z' }),
      t2: makeTodo('t2', { createdAt: '2026-01-02T00:00:00.000Z' }),
      t3: makeTodo('t3', { createdAt: '2026-01-03T00:00:00.000Z' }),
    });
    appConfig.set({ todosGlobalOrder: ['t2'] });

    expect(get(todoItems).map((todo) => todo.id)).toEqual(['t2', 't3', 't1']);
  });

  it('keeps completed todos after open todos and sorts them by completion time', () => {
    items.set({
      open: makeTodo('open', { createdAt: '2026-01-01T00:00:00.000Z' }),
      'done-older': makeTodo('done-older', {
        createdAt: '2026-01-02T00:00:00.000Z',
        completed: true,
        completedAt: '2026-01-04T00:00:00.000Z',
      }),
      'done-newer': makeTodo('done-newer', {
        createdAt: '2026-01-03T00:00:00.000Z',
        completed: true,
        completedAt: '2026-01-05T00:00:00.000Z',
      }),
    });

    expect(get(todoItems).map((todo) => todo.id)).toEqual([
      'open',
      'done-newer',
      'done-older',
    ]);
  });

  it('persists reordered unfiled todo ids into todosGlobalOrder', async () => {
    appConfig.set({});
    items.set({
      t1: makeTodo('t1'),
      t2: makeTodo('t2'),
      t3: makeTodo('t3'),
    });

    await reorderUnfiledTodos(['t3', 't1', 't2']);

    expect(get(appConfig).todosGlobalOrder).toEqual(['t3', 't1', 't2']);
    expect(mockInbox.setConfig).toHaveBeenCalledWith({
      todosGlobalOrder: ['t3', 't1', 't2'],
    });
  });

  it('splices unfiled reorders into todosGlobalOrder without moving filed todos', async () => {
    // Two filed todos (c1, c2) flanking three unfiled (u1, u2, u3).
    // Reordering the unfiled subset must preserve c1/c2's global
    // positions — the flat /todos page relies on that to not scramble the
    // order of todos it doesn't see.
    items.set({
      c1: makeTodo('c1', { collectionId: 'col-a' }),
      c2: makeTodo('c2', { collectionId: 'col-b' }),
      u1: makeTodo('u1'),
      u2: makeTodo('u2'),
      u3: makeTodo('u3'),
    });
    appConfig.set({ todosGlobalOrder: ['u1', 'c1', 'u2', 'c2', 'u3'] });

    await reorderUnfiledTodos(['u3', 'u1', 'u2']);

    // u1/u2/u3 occupy the same global slots they did before; only their
    // relative order has changed. c1 and c2 stay exactly where they were.
    expect(get(appConfig).todosGlobalOrder).toEqual([
      'u3',
      'c1',
      'u1',
      'c2',
      'u2',
    ]);
  });
});

describe('collection todo consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
    mockInbox.getAll.mockResolvedValue({});
    mockInbox.getConfig.mockResolvedValue({});
    mockInbox.getAllCollections.mockResolvedValue({});
    mockInbox.getAllGroups.mockResolvedValue({});
    mockInbox.getUserSettings.mockResolvedValue(undefined);
  });

  it('ignores item records whose storage key does not match the item id', async () => {
    const canonical = makeTodo('t1', { collectionId: 'c1' });
    const stale = makeTodo('t1');
    mockInbox.getAll.mockResolvedValue({
      stale_copy: stale,
      t1: canonical,
    });

    await rsHandlers.connected();

    expect(get(items)).toEqual({ t1: canonical });
    expect(get(todoItems)).toEqual([]);
  });

  it('does not surface stale collection refs when an item is not actually in that collection', () => {
    const inboxTodo = makeTodo('t1');
    const collection = {
      ...makeCollection('c1'),
      itemIds: ['t1'],
    };

    items.set({ t1: inboxTodo });
    collections.set({ c1: collection });

    expect(get(collectionItems).c1).toEqual([]);
    expect(get(todoItems).map((todo) => todo.id)).toEqual(['t1']);
  });

  it('lists an item by its saved collectionId when the collection itemIds lack it', () => {
    // A pre-filed item whose collection write failed (or has not synced yet)
    // must still show up in its collection, after the ordered items.
    const ordered = makeTodo('t1', { collectionId: 'c1' });
    const straggler = makeTodo('t2', { collectionId: 'c1' });
    const collection = { ...makeCollection('c1'), itemIds: ['t1'] };

    items.set({ t2: straggler, t1: ordered });
    collections.set({ c1: collection });

    expect(get(collectionItems).c1.map((i) => i.id)).toEqual(['t1', 't2']);
  });
});

describe('moveItemToCollection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('scrubs the source collection itemIds when moving between collections', async () => {
    // Regression: `convertToTodoInCollection` used to call `storeItem` with
    // the new collectionId BEFORE `moveItemToCollection`, which made the
    // helper see the target as the source and skip scrubbing. Callers should
    // always route the collection change through `moveItemToCollection` while
    // the store still has the old collectionId.
    const item = makeTodo('t1', { collectionId: 'source' });
    const source = { ...makeCollection('source'), itemIds: ['t1'] };
    const target = { ...makeCollection('target'), itemIds: [] };

    items.set({ t1: item });
    collections.set({ source, target: target });

    await moveItemToCollection('t1', 'target');

    expect(get(collections).source.itemIds).toEqual([]);
    expect(get(collections).target.itemIds).toEqual(['t1']);
    expect(get(items).t1.collectionId).toBe('target');
  });

  it('adds to the target collection itemIds when moving from unfiled', async () => {
    const item = makeTodo('t1'); // no collectionId
    const target = { ...makeCollection('target'), itemIds: [] };

    items.set({ t1: item });
    collections.set({ target: target });

    await moveItemToCollection('t1', 'target');

    expect(get(collections).target.itemIds).toEqual(['t1']);
    expect(get(items).t1.collectionId).toBe('target');
  });

  it('does not rewrite an item that already carries the target collection', async () => {
    // Creators store the item pre-filed and call the helper only to register
    // it in itemIds. A second PUT to the same path right after the first can
    // 412 and lose the filing, so the item must be written once.
    const item = makeTodo('t1', { collectionId: 'target' });
    const target = { ...makeCollection('target'), itemIds: [] };

    items.set({ t1: item });
    collections.set({ target });

    await moveItemToCollection('t1', 'target');

    expect(mockInbox.store).not.toHaveBeenCalled();
    expect(mockInbox.storeCollection).toHaveBeenCalledOnce();
    expect(get(collections).target.itemIds).toEqual(['t1']);
    expect(get(items).t1.collectionId).toBe('target');
  });

  it('unfiles an item whose pre-filed collection no longer exists', async () => {
    // The collection was deleted while the pre-filed item write was in
    // flight. A dangling collectionId would list the item in no view, so it
    // falls back to unfiled rather than vanishing.
    const item = makeTodo('t1', { collectionId: 'gone' });
    items.set({ t1: item });
    collections.set({});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await moveItemToCollection('t1', 'gone');

    expect(get(items).t1.collectionId).toBeUndefined();
    expect(mockInbox.store).toHaveBeenCalledOnce();
    expect(
      (mockInbox.store.mock.calls[0][0] as { collectionId?: string })
        .collectionId,
    ).toBeUndefined();
  });

  it('leaves an item alone when a missing target was never applied to it', async () => {
    const item = makeTodo('t1', { collectionId: 'source' });
    items.set({ t1: item });
    collections.set({
      source: { ...makeCollection('source'), itemIds: ['t1'] },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await moveItemToCollection('t1', 'gone');

    expect(get(items).t1.collectionId).toBe('source');
    expect(mockInbox.store).not.toHaveBeenCalled();
  });
});

describe('deleteGroup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('refuses to delete a group when collections reference it via groupId (even if collectionIds is empty)', async () => {
    const col = makeCollection('c1', 'g1');
    const group = makeGroup('g1', []); // collectionIds is empty but col has groupId

    collections.set({ c1: col });
    groups.set({ g1: group });

    const result = await deleteGroup('g1');

    expect(result).toBe(false);
    expect(get(groups).g1).toBeDefined();
  });

  it('refuses to delete a group when collectionIds and groupId both reference it', async () => {
    const col = makeCollection('c1', 'g1');
    const group = makeGroup('g1', ['c1']);

    collections.set({ c1: col });
    groups.set({ g1: group });

    const result = await deleteGroup('g1');

    expect(result).toBe(false);
    expect(get(groups).g1).toBeDefined();
  });

  it('allows deleting a group with no collections referencing it', async () => {
    const group = makeGroup('g1', []);

    groups.set({ g1: group });

    const result = await deleteGroup('g1');

    expect(result).toBe(true);
    expect(get(groups).g1).toBeUndefined();
  });

  it('allows deleting a group where collectionIds has stale entries but no collection has matching groupId', async () => {
    // collectionIds references c_deleted which doesn't exist, and c1 has groupId pointing elsewhere
    const col = makeCollection('c1', 'g2');
    const group = makeGroup('g1', ['c_deleted']);

    collections.set({ c1: col });
    groups.set({ g1: group, g2: makeGroup('g2', ['c1']) });

    const result = await deleteGroup('g1');

    expect(result).toBe(true);
    expect(get(groups).g1).toBeUndefined();
  });

  it('drops the deleted id from the filter allow-list', async () => {
    groups.set({ g1: makeGroup('g1', []), g2: makeGroup('g2', []) });
    appConfig.set({ activeGroupFilters: ['g1', 'g2'] });

    await deleteGroup('g1');

    expect(get(appConfig).activeGroupFilters).toEqual(['g2']);
  });

  it('resets filters to all-active rather than empty when the last id goes', async () => {
    groups.set({ g1: makeGroup('g1', []), g2: makeGroup('g2', []) });
    // Only g1 was visible; deleting it must not leave [] ("show nothing").
    appConfig.set({ activeGroupFilters: ['g1'] });

    await deleteGroup('g1');

    expect(get(appConfig).activeGroupFilters).toBeUndefined();
    expect(get(activeGroupIds)).toEqual(new Set(['g2']));
  });
});

describe('pendingMigrationCount visibility timing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    // Trigger the disconnected handler so private stores (rawItems used by
    // pendingMigrationCount) are reset alongside the public ones — loadItems
    // now merges into rawItems instead of replacing, so leftover entries
    // from prior tests in this file would otherwise leak in here.
    rsHandlers.disconnected?.();
    connected.set(false);
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
    mockInbox.getAll.mockResolvedValue({});
    mockInbox.getConfig.mockResolvedValue({});
    mockInbox.getAllCollections.mockResolvedValue({});
    mockInbox.getAllGroups.mockResolvedValue({});
    mockInbox.getUserSettings.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps migration count hidden until initial sync settles', async () => {
    mockInbox.getAll.mockResolvedValue({
      legacy: makeLegacyVoiceMemo('legacy'),
    });

    await rsHandlers.connected();

    expect(get(pendingMigrationCount)).toBe(0);

    emitRsEvent('sync-done');

    expect(get(pendingMigrationCount)).toBe(1);
  });

  it('shows migration count after the fallback timeout when no sync signal arrives', async () => {
    mockInbox.getAll.mockResolvedValue({
      legacy: makeLegacyVoiceMemo('legacy'),
    });

    await rsHandlers.connected();

    expect(get(pendingMigrationCount)).toBe(0);

    await vi.advanceTimersByTimeAsync(2500);

    expect(get(pendingMigrationCount)).toBe(1);
  });

  it('does not count docs that only need a version bump with no content change', async () => {
    mockInbox.getAll.mockResolvedValue({
      note1: makeVersionedNote('note1', 1),
    });

    await rsHandlers.connected();
    emitRsEvent('sync-done');

    expect(get(pendingMigrationCount)).toBe(0);
  });
});

describe('no group recreation after deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
    mockInbox.getAll.mockResolvedValue({});
    mockInbox.getConfig.mockResolvedValue({});
    mockInbox.getAllCollections.mockResolvedValue({});
    mockInbox.getAllGroups.mockResolvedValue({});
    mockInbox.getUserSettings.mockResolvedValue(undefined);
  });

  it('does not recreate a group after deletion when unrelated changes arrive', async () => {
    const group = makeGroup('g1', []);
    groups.set({ g1: group });

    await deleteGroup('g1');
    expect(get(groups).g1).toBeUndefined();

    // An unrelated item change should not recreate the deleted group
    emitModuleChange({
      relativePath: 'items/i1',
      newValue: {
        id: 'i1',
        type: 'note',
        title: 'X',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    });

    expect(Object.keys(get(groups))).toHaveLength(0);
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
  });
});

describe('per-item change handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('adds an incoming item to the store', async () => {
    const item = {
      id: 'i1',
      type: 'note',
      title: 'Test',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    emitModuleChange({ relativePath: 'items/i1', newValue: item });
    await flushItemChangeBatch();

    expect(get(items).i1).toBeDefined();
    expect(get(items).i1.title).toBe('Test');
  });

  it('removes a deleted item from the store', async () => {
    items.set({
      i1: {
        id: 'i1',
        type: 'note',
        title: 'Old',
        createdAt: '2026-01-01T00:00:00.000Z',
      } as InboxItem,
    });

    emitModuleChange({
      relativePath: 'items/i1',
      newValue: undefined,
      oldValue: { id: 'i1' },
    });
    await flushItemChangeBatch();

    expect(get(items).i1).toBeUndefined();
  });

  it('adds an incoming collection with itemIds normalization', () => {
    const col = {
      id: 'c1',
      name: 'Test',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    emitModuleChange({ relativePath: 'collections/c1', newValue: col });

    expect(get(collections).c1).toBeDefined();
    expect(get(collections).c1.itemIds).toEqual([]);
  });

  it('adds an incoming group with collectionIds normalization', () => {
    const grp = {
      id: 'g1',
      name: 'Test Group',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    emitModuleChange({ relativePath: 'groups/g1', newValue: grp });

    expect(get(groups).g1).toBeDefined();
    expect(get(groups).g1.collectionIds).toEqual([]);
  });

  it('updates appConfig on config/app change', () => {
    emitModuleChange({
      relativePath: 'config/app',
      newValue: { todosGlobalOrder: ['t1', 't2'] },
    });

    expect(get(appConfig).todosGlobalOrder).toEqual(['t1', 't2']);
  });

  it('updates userSettings on config/user change', () => {
    emitModuleChange({
      relativePath: 'config/user',
      newValue: { theme: 'dark' },
    });

    expect((get(userSettings) as any).theme).toBe('dark');
  });

  it('keeps a settings edit from a stale copy when another device saved first', () => {
    emitModuleChange({
      relativePath: 'config/user',
      origin: 'conflict',
      lastCommonValue: { theme: 'light' },
      oldValue: { theme: 'dark' },
      newValue: { theme: 'light', abbreviation: 'NJ' },
    });

    expect(get(userSettings)).toEqual({ theme: 'dark', abbreviation: 'NJ' });
    expect(mockInbox.setUserSettings).toHaveBeenLastCalledWith({
      theme: 'dark',
      abbreviation: 'NJ',
    });
  });

  it('ignores window-origin events (local writes already update stores)', () => {
    emitModuleChange({
      relativePath: 'items/i1',
      origin: 'window',
      newValue: { id: 'i1', type: 'note', title: 'X', createdAt: '' },
    });

    expect(get(items).i1).toBeUndefined();
  });

  it('handles multiple incoming items without calling getAll', async () => {
    for (let i = 0; i < 5; i++) {
      emitModuleChange({
        relativePath: `items/i${i}`,
        newValue: {
          id: `i${i}`,
          type: 'note',
          title: `Note ${i}`,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
    }
    await flushItemChangeBatch();

    expect(Object.keys(get(items))).toHaveLength(5);
    expect(mockInbox.getAll).not.toHaveBeenCalled();
  });

  it('removes a deleted collection from the store', () => {
    collections.set({ c1: makeCollection('c1') });

    emitModuleChange({
      relativePath: 'collections/c1',
      newValue: undefined,
      oldValue: { id: 'c1' },
    });

    expect(get(collections).c1).toBeUndefined();
  });

  it('removes a deleted group from the store', () => {
    groups.set({ g1: makeGroup('g1') });

    emitModuleChange({
      relativePath: 'groups/g1',
      newValue: undefined,
      oldValue: { id: 'g1' },
    });

    expect(get(groups).g1).toBeUndefined();
  });
});

describe('deleteGroup preserves collections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('does not delete collections when deleting an empty group', async () => {
    const col = makeCollection('c1', 'g2');
    const group1 = makeGroup('g1', []);
    const group2 = makeGroup('g2', ['c1']);

    collections.set({ c1: col });
    groups.set({ g1: group1, g2: group2 });

    await deleteGroup('g1');

    // g1 is gone, g2 and c1 are untouched
    expect(get(groups).g1).toBeUndefined();
    expect(get(groups).g2).toBeDefined();
    expect(get(collections).c1).toBeDefined();
    expect(get(collections).c1.groupId).toBe('g2');
  });

  it('does not modify any collection groupId when deleting a group', async () => {
    const col1 = makeCollection('c1', 'g2');
    const col2 = makeCollection('c2');
    const emptyGroup = makeGroup('g1', []);
    const otherGroup = makeGroup('g2', ['c1']);

    collections.set({ c1: col1, c2: col2 });
    groups.set({ g1: emptyGroup, g2: otherGroup });

    await deleteGroup('g1');

    // All collection groupIds unchanged
    expect(get(collections).c1.groupId).toBe('g2');
    expect(get(collections).c2.groupId).toBeUndefined();
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });
});

describe('deleteGroup with non-existent group', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('returns false and skips backend call for non-existent group', async () => {
    groups.set({ g1: makeGroup('g1', []) });

    const result = await deleteGroup('g_nonexistent');

    expect(result).toBe(false);
    expect(get(groups).g1).toBeDefined();
    expect(mockInbox.removeGroup).not.toHaveBeenCalled();
  });
});

// ---- Direct storeCollection writes leave groupId untouched ----
// `storeCollection` is the low-level write. It does not repair legacy
// collection group membership; the app-load repair path handles that once
// collections and groups have both been loaded.

describe('storeCollection: raw groupId handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('preserves an undefined groupId without creating a group', async () => {
    const col = makeCollection('c1');

    await storeCollection(col);

    expect(get(collections).c1).toBeDefined();
    expect(get(collections).c1.groupId).toBeUndefined();
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
  });

  it('preserves an empty-string groupId without creating a group', async () => {
    const col: Collection = {
      id: 'c1',
      name: 'Test',
      itemIds: [],
      createdAt: new Date().toISOString(),
      groupId: '',
    };

    await storeCollection(col);

    expect(get(collections).c1.groupId).toBe('');
  });
});

describe('reorderGroupCollections with invalid group ids', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('reorderGroupCollections with empty groupId does not modify any group', async () => {
    const group = makeGroup('g1', ['c1', 'c2']);
    const col1 = makeCollection('c1', 'g1');
    const col2 = makeCollection('c2', 'g1');

    collections.set({ c1: col1, c2: col2 });
    groups.set({ g1: group });

    await reorderGroupCollections('', ['c2', 'c1']);

    // g1 should be untouched
    expect(get(groups).g1.collectionIds).toEqual(['c1', 'c2']);
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
  });

  it('reorderGroupCollections with valid groupId works normally', async () => {
    const group = makeGroup('g1', ['c1', 'c2']);
    const col1 = makeCollection('c1', 'g1');
    const col2 = makeCollection('c2', 'g1');

    collections.set({ c1: col1, c2: col2 });
    groups.set({ g1: group });

    await reorderGroupCollections('g1', ['c2', 'c1']);

    expect(get(groups).g1.collectionIds).toEqual(['c2', 'c1']);
    expect(mockInbox.storeGroup).toHaveBeenCalled();
  });

  it('keeps a collection the caller could not see in its own slot', async () => {
    // `groupCollections` filters archived collections out, so `archived` is
    // never in the list the sidebar or the Collections page hands back.
    const group = makeGroup('g1', ['c1', 'archived', 'c2']);
    collections.set({
      c1: makeCollection('c1', 'g1'),
      c2: makeCollection('c2', 'g1'),
      archived: { ...makeCollection('archived', 'g1'), archived: true },
    });
    groups.set({ g1: group });

    await reorderGroupCollections('g1', ['c2', 'c1']);

    expect(get(groups).g1.collectionIds).toEqual(['c2', 'archived', 'c1']);
  });
});

describe('activeGroupIds', () => {
  beforeEach(() => {
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('returns all group ids when activeGroupFilters is undefined', () => {
    groups.set({
      g1: makeGroup('g1'),
      g2: makeGroup('g2'),
    });
    const ids = get(activeGroupIds);
    expect(ids.has('g1')).toBe(true);
    expect(ids.has('g2')).toBe(true);
    expect(ids.size).toBe(2);
  });

  it('returns empty set when activeGroupFilters is empty array', () => {
    groups.set({ g1: makeGroup('g1') });
    appConfig.set({ activeGroupFilters: [] });
    expect(get(activeGroupIds).size).toBe(0);
  });

  it('returns only listed ids when activeGroupFilters is set', () => {
    groups.set({
      g1: makeGroup('g1'),
      g2: makeGroup('g2'),
      g3: makeGroup('g3'),
    });
    appConfig.set({ activeGroupFilters: ['g1', 'g3'] });
    const ids = get(activeGroupIds);
    expect(ids.has('g1')).toBe(true);
    expect(ids.has('g2')).toBe(false);
    expect(ids.has('g3')).toBe(true);
  });

  it('drops ids that no longer correspond to real groups', () => {
    groups.set({ g1: makeGroup('g1') });
    appConfig.set({ activeGroupFilters: ['g1', 'g_deleted'] });
    const ids = get(activeGroupIds);
    expect(ids.has('g1')).toBe(true);
    expect(ids.has('g_deleted')).toBe(false);
  });
});

describe('visibleGroupedCollections', () => {
  beforeEach(() => {
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('returns all groups by default preserving the configured collection order', () => {
    const c1 = makeCollection('c1', 'g1');
    const c2 = makeCollection('c2', 'g1');
    collections.set({ c1, c2 });
    groups.set({ g1: makeGroup('g1', ['c2', 'c1']) });

    const sections = get(visibleGroupedCollections);
    expect(sections).toHaveLength(1);
    expect(sections[0].group.id).toBe('g1');
    expect(sections[0].collections.map((c) => c.id)).toEqual(['c2', 'c1']);
  });

  it('omits groups that are filtered out', () => {
    collections.set({});
    groups.set({
      g1: makeGroup('g1', []),
      g2: makeGroup('g2', []),
    });
    appConfig.set({ activeGroupFilters: ['g2'] });

    const sections = get(visibleGroupedCollections);
    expect(sections.map((s) => s.group.id)).toEqual(['g2']);
  });

  it('returns empty when all groups are filtered out', () => {
    groups.set({ g1: makeGroup('g1', []) });
    appConfig.set({ activeGroupFilters: [] });
    expect(get(visibleGroupedCollections)).toHaveLength(0);
  });

  it('hides individual collections switched off via the sidebar', () => {
    const c1 = makeCollection('c1', 'g1');
    const c2 = makeCollection('c2', 'g1');
    collections.set({ c1, c2 });
    groups.set({ g1: makeGroup('g1', ['c1', 'c2']) });
    appConfig.set({ inactiveCollectionFilters: ['c1'] });

    const sections = get(visibleGroupedCollections);
    expect(sections).toHaveLength(1);
    expect(sections[0].collections.map((c) => c.id)).toEqual(['c2']);
  });

  it('exposes the sole visible collection as a capture default', () => {
    const c1 = makeCollection('c1', 'g1');
    const c2 = makeCollection('c2', 'g1');
    collections.set({ c1, c2 });
    groups.set({ g1: makeGroup('g1', ['c1', 'c2']) });
    appConfig.set({ inactiveCollectionFilters: ['c2'] });

    expect(get(soleVisibleCollectionId)).toBe('c1');
  });

  it('has no sole collection default when multiple collections are visible', () => {
    const c1 = makeCollection('c1', 'g1');
    const c2 = makeCollection('c2', 'g1');
    collections.set({ c1, c2 });
    groups.set({ g1: makeGroup('g1', ['c1', 'c2']) });

    expect(get(soleVisibleCollectionId)).toBeUndefined();
  });

  it('lists the collections the filters keep out of view', () => {
    const c1 = makeCollection('c1', 'g1');
    const c2 = makeCollection('c2', 'g1');
    const c3 = makeCollection('c3', 'g2');
    collections.set({ c1, c2, c3 });
    groups.set({
      g1: makeGroup('g1', ['c1', 'c2']),
      g2: makeGroup('g2', ['c3']),
    });
    appConfig.set({
      activeGroupFilters: ['g1'],
      inactiveCollectionFilters: ['c2'],
    });

    expect([...get(hiddenCollectionIds)].sort()).toEqual(['c2', 'c3']);
  });
});

describe('collection filter (sidebar)', () => {
  beforeEach(() => {
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
    vi.clearAllMocks();
    mockInbox.setConfig.mockResolvedValue(undefined);
  });

  it('inactiveCollectionIds reflects the configured deny-list', () => {
    appConfig.set({ inactiveCollectionFilters: ['c1', 'c2'] });
    const ids = get(inactiveCollectionIds);
    expect(ids.has('c1')).toBe(true);
    expect(ids.has('c2')).toBe(true);
    expect(ids.has('c3')).toBe(false);
  });

  it('is empty when no collections are switched off', () => {
    appConfig.set({});
    expect(get(inactiveCollectionIds).size).toBe(0);
  });

  it('toggleCollectionFilter adds then removes an id', async () => {
    appConfig.set({});
    await toggleCollectionFilter('c1');
    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c1']);
    expect(get(appConfig).expandedCollections).toBeUndefined();

    await toggleCollectionFilter('c1');
    expect(get(appConfig).inactiveCollectionFilters).toEqual([]);
    expect(get(appConfig).expandedCollections).toEqual(['c1']);
  });

  it('toggleCollectionFilter preserves existing expansions when re-activating', async () => {
    appConfig.set({
      inactiveCollectionFilters: ['c1'],
      expandedCollections: ['c2'],
    });

    await toggleCollectionFilter('c1');

    expect(get(appConfig).inactiveCollectionFilters).toEqual([]);
    expect(get(appConfig).expandedCollections).toEqual(['c2', 'c1']);
  });

  it('toggleCollectionFilter does not collapse when hiding a collection', async () => {
    appConfig.set({ expandedCollections: ['c1'] });

    await toggleCollectionFilter('c1');

    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c1']);
    expect(get(appConfig).expandedCollections).toEqual(['c1']);
  });
});

describe('orphanCollections', () => {
  beforeEach(() => {
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('is empty when every collection has a real group', () => {
    collections.set({
      c1: makeCollection('c1', 'g1'),
      c2: makeCollection('c2', 'g1'),
    });
    groups.set({ g1: makeGroup('g1', ['c1', 'c2']) });

    expect(get(orphanCollections)).toEqual([]);
  });

  it('surfaces collections with no groupId', () => {
    const c1 = makeCollection('c1');
    delete (c1 as any).groupId;
    collections.set({ c1 });

    expect(get(orphanCollections).map((c) => c.id)).toEqual(['c1']);
  });

  it('surfaces collections whose groupId points at a deleted group', () => {
    collections.set({
      c1: makeCollection('c1', 'g1'),
      stale: makeCollection('stale', 'g_deleted'),
    });
    groups.set({ g1: makeGroup('g1', ['c1']) });

    expect(get(orphanCollections).map((c) => c.id)).toEqual(['stale']);
  });

  it('orders orphans by createdAt for a stable display order', () => {
    const newer = makeCollection('newer');
    const older = makeCollection('older');
    delete (newer as any).groupId;
    delete (older as any).groupId;
    newer.createdAt = '2026-03-01T00:00:00.000Z';
    older.createdAt = '2026-01-01T00:00:00.000Z';
    collections.set({ newer, older });

    expect(get(orphanCollections).map((c) => c.id)).toEqual(['older', 'newer']);
  });
});

// ---- Offline-create-then-login flow ----
//
// Bug report: a user offline-creates a group + a collection inside it.
// On login, the collection appears as an orphan ("Needs a group") even
// though both records still exist. These tests simulate the post-login
// data-loading and change-event sequence to verify groupId survives.

describe('offline-create-then-login: group association is preserved', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
    mockInbox.getAll.mockResolvedValue({});
    mockInbox.getConfig.mockResolvedValue({});
    mockInbox.getAllCollections.mockResolvedValue({});
    mockInbox.getAllGroups.mockResolvedValue({});
    mockInbox.getUserSettings.mockResolvedValue(undefined);
  });

  it('keeps groupId after the connected handler loads from IDB', async () => {
    // Cache state we'd see after offline create+move: collection has
    // groupId pointing at the local group, and the group's collectionIds
    // lists the collection.
    mockInbox.getAllCollections.mockResolvedValue({
      c1: makeCollection('c1', 'g1'),
    });
    mockInbox.getAllGroups.mockResolvedValue({
      g1: makeGroup('g1', ['c1']),
    });

    await rsHandlers.connected();

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(groups).g1.collectionIds).toEqual(['c1']);
    expect(get(orphanCollections)).toEqual([]);
  });

  it('keeps groupId when fireInitial replays cached docs as local events', async () => {
    // After connect, RS replays every cached document as an `origin: local`
    // change event (see remoteStorage.fireInitial). The handler must merge
    // these in without dropping the groupId off the in-memory record.
    mockInbox.getAllCollections.mockResolvedValue({
      c1: makeCollection('c1', 'g1'),
    });
    mockInbox.getAllGroups.mockResolvedValue({
      g1: makeGroup('g1', ['c1']),
    });

    await rsHandlers.connected();

    // Now simulate the fireInitial replay — emits a 'local' event for every
    // cached document. Both group and collection are replayed.
    emitModuleChange({
      relativePath: 'groups/g1',
      origin: 'local',
      newValue: makeGroup('g1', ['c1']),
      oldValue: undefined,
    });
    emitModuleChange({
      relativePath: 'collections/c1',
      origin: 'local',
      newValue: makeCollection('c1', 'g1'),
      oldValue: undefined,
    });

    expect(get(orphanCollections)).toEqual([]);
    expect(get(collections).c1.groupId).toBe('g1');
  });

  it('survives collection-before-group event ordering during fireInitial', async () => {
    // RS iterates the cached node tree in `forAllNodes`. The order isn't
    // alphabetical — a collection event can arrive before its parent group
    // event. The store handlers must not drop groupId based on the (still
    // empty) groups store at the moment the collection event arrives.
    mockInbox.getAllCollections.mockResolvedValue({});
    mockInbox.getAllGroups.mockResolvedValue({});

    await rsHandlers.connected();

    // Collection arrives first, before the group is in the store.
    emitModuleChange({
      relativePath: 'collections/c1',
      origin: 'local',
      newValue: makeCollection('c1', 'g1'),
      oldValue: undefined,
    });
    // Group arrives second.
    emitModuleChange({
      relativePath: 'groups/g1',
      origin: 'local',
      newValue: makeGroup('g1', ['c1']),
      oldValue: undefined,
    });

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(orphanCollections)).toEqual([]);
  });

  it('does not drop groupId when getAll merges into a partially-populated store', async () => {
    // Simulate the in-flight race: the change handler put c1 into the
    // store via fireInitial *before* loadCollections resolved. Then
    // loadEntities merges its getAll result on top — and must not strip
    // groupId.
    collections.set({ c1: makeCollection('c1', 'g1') });

    mockInbox.getAllCollections.mockResolvedValue({
      c1: makeCollection('c1', 'g1'),
    });
    mockInbox.getAllGroups.mockResolvedValue({
      g1: makeGroup('g1', ['c1']),
    });

    await rsHandlers.connected();

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(orphanCollections)).toEqual([]);
  });

  it('does not drop groupId when sync emits a remote event with the same body', async () => {
    // After PUT completes for a fresh sync, RS does NOT emit a change for
    // the document — completePush updates node.common.body silently. But
    // some related codepaths (folder GET on first connect) can emit
    // 'remote' events with the merged body. Verify the handler preserves
    // groupId even on a 'remote' replay.
    mockInbox.getAllCollections.mockResolvedValue({
      c1: makeCollection('c1', 'g1'),
    });
    mockInbox.getAllGroups.mockResolvedValue({
      g1: makeGroup('g1', ['c1']),
    });

    await rsHandlers.connected();

    emitModuleChange({
      relativePath: 'collections/c1',
      origin: 'remote',
      newValue: makeCollection('c1', 'g1'),
      oldValue: undefined,
    });

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(orphanCollections)).toEqual([]);
  });

  it('does not orphan when getAllCollections returns a folder-listing fallback', async () => {
    // remotestoragejs's getAll('collections/', false) returns the folder
    // listing first, then fans out per-document GETs. If the per-document
    // fetches haven't filled in the bodies yet, getAll can return
    // `{ c1: true }` (the folder itemsMap with placeholder values).
    // loadEntities filters non-objects out, so the store stays unchanged
    // for c1 — and any earlier insert (e.g. via change events) is
    // preserved.
    collections.set({ c1: makeCollection('c1', 'g1') });
    groups.set({ g1: makeGroup('g1', ['c1']) });

    mockInbox.getAllCollections.mockResolvedValue({
      c1: true as unknown as Collection,
    });
    mockInbox.getAllGroups.mockResolvedValue({
      g1: true as unknown as CollectionGroup,
    });

    await rsHandlers.connected();

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(orphanCollections)).toEqual([]);
  });

  it('keeps the offline-created collection visible when synced appConfig has only stale filter ids', async () => {
    // The actual orphaning bug as observed in user data:
    //   - The offline cache (or the synced server appConfig) has
    //     `activeGroupFilters` containing only ids of long-deleted groups.
    //   - The user offline-creates a fresh group `Zg` and a collection `Zc`
    //     in it; `storeGroup` only appends to `activeGroupFilters` when the
    //     filter is already defined — and even when it does, sync may
    //     replace local config with the server's older copy.
    //   - After login, `activeGroupIds` would historically return `∅`, and
    //     `visibleGroupedCollections` would hide `Zg`/`Zc` entirely.
    // Verify that with the stale-filter fallback, every real group becomes
    // active again so the offline-created data is visible.
    groups.set({
      A: makeGroup('A'),
      Zg: makeGroup('Zg', ['Zc']),
    });
    collections.set({
      Zc: makeCollection('Zc', 'Zg'),
    });
    appConfig.set({ activeGroupFilters: ['stale-deleted-group-id'] });

    expect(get(activeGroupIds)).toEqual(new Set(['A', 'Zg']));
    expect(get(visibleGroupedCollections).map((s) => s.group.id)).toEqual([
      'A',
      'Zg',
    ]);
    expect(
      get(visibleGroupedCollections)
        .find((s) => s.group.id === 'Zg')
        ?.collections.map((c) => c.id),
    ).toEqual(['Zc']);
  });

  it('keeps the explicit "show nothing" state distinct from the stale-only state', async () => {
    // Symmetric guard: an empty array (length === 0) is the user's explicit
    // "no groups visible" choice from toggling every pill off, and must
    // continue to hide everything. The fallback only triggers when the
    // configured ids are all stale.
    groups.set({ A: makeGroup('A') });
    collections.set({});
    appConfig.set({ activeGroupFilters: [] });

    expect(get(activeGroupIds)).toEqual(new Set());
    expect(get(visibleGroupedCollections)).toEqual([]);
  });

  it('honors a partially valid filter without falling back to all', async () => {
    // If even one configured id matches a real group, that group wins —
    // the fallback only kicks in when every id is stale. Stale ids
    // continue to be ignored at read time.
    groups.set({
      A: makeGroup('A'),
      B: makeGroup('B'),
    });
    collections.set({});
    appConfig.set({ activeGroupFilters: ['A', 'stale-id'] });

    expect(get(activeGroupIds)).toEqual(new Set(['A']));
  });
});

describe('toggleGroupFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('flips an id off when starting from default-all (undefined)', async () => {
    groups.set({ g1: makeGroup('g1'), g2: makeGroup('g2') });
    expect(get(appConfig).activeGroupFilters).toBeUndefined();

    await toggleGroupFilter('g1');

    // Should materialize the full list and remove g1
    expect(get(appConfig).activeGroupFilters).toEqual(['g2']);
  });

  it('adds an id back when toggling a hidden group', async () => {
    groups.set({ g1: makeGroup('g1'), g2: makeGroup('g2') });
    appConfig.set({ activeGroupFilters: ['g1'] });

    await toggleGroupFilter('g2');

    expect(get(appConfig).activeGroupFilters).toEqual(['g1', 'g2']);
  });

  it('clears the group’s collection hides when activating it', async () => {
    collections.set({
      c1: makeCollection('c1', 'g2'),
      c2: makeCollection('c2', 'g2'),
      c3: makeCollection('c3', 'g1'),
    });
    groups.set({
      g1: makeGroup('g1', ['c3']),
      g2: makeGroup('g2', ['c1', 'c2']),
    });
    // g2 is off; c1/c2 (its collections) and c3 (another group) are hidden.
    appConfig.set({
      activeGroupFilters: ['g1'],
      inactiveCollectionFilters: ['c1', 'c2', 'c3'],
    });

    await toggleGroupFilter('g2');

    expect(get(appConfig).activeGroupFilters).toEqual(['g1', 'g2']);
    // c1/c2 revealed; c3 (belongs to another group) untouched.
    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c3']);
  });

  it('leaves the deny-list alone when deactivating a group', async () => {
    collections.set({ c1: makeCollection('c1', 'g1') });
    groups.set({ g1: makeGroup('g1', ['c1']) });
    appConfig.set({
      activeGroupFilters: ['g1'],
      inactiveCollectionFilters: ['c1'],
    });

    await toggleGroupFilter('g1');

    expect(get(appConfig).activeGroupFilters).toEqual([]);
    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c1']);
  });

  // Regression: with an all-stale filter list, `activeGroupIds` falls back to
  // all-active so every pill renders selected — but the raw array holds none of
  // the real ids. Reading the raw array here scored the click as an activation,
  // leaving only the clicked group visible: every pill "soloed" its group and
  // no group could be switched off.
  it('switches a group off when the stored filters are all stale', async () => {
    groups.set({ g1: makeGroup('g1'), g2: makeGroup('g2') });
    appConfig.set({ activeGroupFilters: ['gone'] });
    // Precondition: the UI shows both groups as active.
    expect(get(activeGroupIds)).toEqual(new Set(['g1', 'g2']));

    await toggleGroupFilter('g1');

    // g1 hidden, g2 still visible — and the stale id is pruned on write.
    expect(get(appConfig).activeGroupFilters).toEqual(['g2']);
    expect(get(activeGroupIds)).toEqual(new Set(['g2']));
  });
});

describe('soloGroupFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('hides every other group', async () => {
    groups.set({
      g1: makeGroup('g1'),
      g2: makeGroup('g2'),
      g3: makeGroup('g3'),
    });

    await soloGroupFilter('g2');

    expect(get(appConfig).activeGroupFilters).toEqual(['g2']);
    expect(get(activeGroupIds)).toEqual(new Set(['g2']));
  });

  it('restores all groups when soloing the group that is already alone', async () => {
    groups.set({ g1: makeGroup('g1'), g2: makeGroup('g2') });
    appConfig.set({ activeGroupFilters: ['g2'] });

    await soloGroupFilter('g2');

    // undefined, not ['g1','g2'] — back to the default-all state.
    expect(get(appConfig).activeGroupFilters).toBeUndefined();
    expect(get(activeGroupIds)).toEqual(new Set(['g1', 'g2']));
  });

  it('reveals the soloed group’s hidden collections, leaving others alone', async () => {
    collections.set({
      c1: makeCollection('c1', 'g2'),
      c2: makeCollection('c2', 'g2'),
      c3: makeCollection('c3', 'g1'),
    });
    groups.set({
      g1: makeGroup('g1', ['c3']),
      g2: makeGroup('g2', ['c1', 'c2']),
    });
    appConfig.set({ inactiveCollectionFilters: ['c1', 'c2', 'c3'] });

    await soloGroupFilter('g2');

    expect(get(appConfig).activeGroupFilters).toEqual(['g2']);
    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c3']);
  });

  it('solos from an all-stale filter list rather than adding to it', async () => {
    groups.set({ g1: makeGroup('g1'), g2: makeGroup('g2') });
    appConfig.set({ activeGroupFilters: ['gone'] });

    await soloGroupFilter('g1');

    expect(get(appConfig).activeGroupFilters).toEqual(['g1']);
  });
});

describe('enableCollectionFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('activates the parent group and shows only the clicked collection', async () => {
    collections.set({
      c1: makeCollection('c1', 'g1'),
      c2: makeCollection('c2', 'g1'),
      c3: makeCollection('c3', 'g1'),
    });
    groups.set({ g1: makeGroup('g1', ['c1', 'c2', 'c3']) });
    // g1 is off (only g2-less world here) → group inactive.
    appConfig.set({ activeGroupFilters: [] });

    await enableCollectionFilter('c2');

    expect(get(appConfig).activeGroupFilters).toEqual(['g1']);
    expect(get(appConfig).expandedCollections).toEqual(['c2']);
    // Siblings hidden, c2 visible.
    expect(get(appConfig).inactiveCollectionFilters?.sort()).toEqual([
      'c1',
      'c3',
    ]);
  });

  it('additively reveals a collection when its group is already active', async () => {
    collections.set({
      c1: makeCollection('c1', 'g1'),
      c2: makeCollection('c2', 'g1'),
    });
    groups.set({ g1: makeGroup('g1', ['c1', 'c2']) });
    appConfig.set({
      activeGroupFilters: ['g1'],
      inactiveCollectionFilters: ['c2'],
      expandedCollections: ['c1'],
    });

    await enableCollectionFilter('c2');

    // Group unchanged; c2 un-hidden; siblings untouched.
    expect(get(appConfig).activeGroupFilters).toEqual(['g1']);
    expect(get(appConfig).inactiveCollectionFilters).toEqual([]);
    expect(get(appConfig).expandedCollections).toEqual(['c1', 'c2']);

    await enableCollectionFilter('c2');
    expect(get(appConfig).expandedCollections).toEqual(['c1', 'c2']);
  });

  it('reveals a collection under a default-all (undefined) group filter', async () => {
    collections.set({ c1: makeCollection('c1', 'g1') });
    groups.set({ g1: makeGroup('g1', ['c1']) });
    appConfig.set({ inactiveCollectionFilters: ['c1'] });

    await enableCollectionFilter('c1');

    // Default-all means the group is already active — no materialization.
    expect(get(appConfig).activeGroupFilters).toBeUndefined();
    expect(get(appConfig).inactiveCollectionFilters).toEqual([]);
    expect(get(appConfig).expandedCollections).toEqual(['c1']);
  });

  it('just un-hides an orphan collection (no group)', async () => {
    collections.set({ c1: makeCollection('c1') });
    appConfig.set({ inactiveCollectionFilters: ['c1'] });

    await enableCollectionFilter('c1');

    expect(get(appConfig).activeGroupFilters).toBeUndefined();
    expect(get(appConfig).inactiveCollectionFilters).toEqual([]);
    expect(get(appConfig).expandedCollections).toEqual(['c1']);
  });
});

describe('soloCollectionFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({
      c1: makeCollection('c1', 'g1'),
      c2: makeCollection('c2', 'g1'),
      c3: makeCollection('c3', 'g2'),
    });
    groups.set({
      g1: makeGroup('g1', ['c1', 'c2']),
      g2: makeGroup('g2', ['c3']),
    });
    appConfig.set({});
  });

  it('hides every other group and sibling collection', async () => {
    appConfig.set({ expandedCollections: ['c3'] });
    await soloCollectionFilter('c1');

    expect(get(appConfig).activeGroupFilters).toEqual(['g1']);
    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c2']);
    expect(get(appConfig).expandedCollections).toEqual(['c3', 'c1']);
  });

  it('restores all groups when the collection is already alone', async () => {
    appConfig.set({
      activeGroupFilters: ['g1'],
      inactiveCollectionFilters: ['c2', 'c3'],
      expandedCollections: ['c1', 'c3'],
    });

    await soloCollectionFilter('c1');

    expect(get(appConfig).activeGroupFilters).toBeUndefined();
    expect(get(appConfig).inactiveCollectionFilters).toEqual(['c3']);
    expect(get(appConfig).expandedCollections).toEqual(['c1', 'c3']);
  });
});

describe('setActiveGroupFilters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('persists the filter list and dedupes', async () => {
    groups.set({ g1: makeGroup('g1'), g2: makeGroup('g2') });

    await setActiveGroupFilters(['g1', 'g2', 'g1']);

    expect(get(appConfig).activeGroupFilters).toEqual(['g1', 'g2']);
  });

  it('preserves unknown ids so URL filters survive cold refreshes before groups load', async () => {
    // Cold-refresh race: URL→config sync runs before `groups` populates from
    // the cached load. Filtering against the (still-empty) groups set here
    // would wipe valid filters and immediately rewrite the URL to `?g=`.
    // `activeGroupIds` filters stale ids at read time, so we keep them in
    // config.
    groups.set({ g1: makeGroup('g1') });

    await setActiveGroupFilters(['g1', 'g_unknown']);

    expect(get(appConfig).activeGroupFilters).toEqual(['g1', 'g_unknown']);
  });

  it('skips persistence when value is unchanged (avoids URL ↔ config loops)', async () => {
    groups.set({ g1: makeGroup('g1') });
    appConfig.set({ activeGroupFilters: ['g1'] });

    await setActiveGroupFilters(['g1']);

    // setConfig should not be called for an unchanged value
    expect(mockInbox.setConfig).not.toHaveBeenCalled();
  });
});

describe('storeGroup keeps new groups visible in filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('does not touch filters when activeGroupFilters is undefined (default-all)', async () => {
    await storeGroup(makeGroup('g_new'));
    expect(get(appConfig).activeGroupFilters).toBeUndefined();
  });

  it('appends new group id when activeGroupFilters is explicitly set', async () => {
    appConfig.set({ activeGroupFilters: ['g1'] });

    await storeGroup(makeGroup('g_new'));

    expect(get(appConfig).activeGroupFilters).toEqual(['g1', 'g_new']);
  });

  it('does not duplicate the id on update', async () => {
    appConfig.set({ activeGroupFilters: ['g1'] });
    groups.set({ g1: makeGroup('g1') });

    // "Update" of an existing group should not append again
    await storeGroup(makeGroup('g1'));

    expect(get(appConfig).activeGroupFilters).toEqual(['g1']);
  });
});

describe('moveCollectionToGroup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    collections.set({});
    groups.set({});
  });

  it('updates collection groupId and group collectionIds', async () => {
    const col = makeCollection('c1');
    const group = makeGroup('g1', []);

    collections.set({ c1: col });
    groups.set({ g1: group });

    await moveCollectionToGroup('c1', 'g1');

    const updatedCol = get(collections).c1;
    expect(updatedCol.groupId).toBe('g1');

    const updatedGroup = get(groups).g1;
    expect(updatedGroup.collectionIds).toContain('c1');
  });

  it('removes collection from old group when moving to new group', async () => {
    const col = makeCollection('c1', 'g1');
    const oldGroup = makeGroup('g1', ['c1']);
    const newGroup = makeGroup('g2', []);

    collections.set({ c1: col });
    groups.set({ g1: oldGroup, g2: newGroup });

    await moveCollectionToGroup('c1', 'g2');

    const updatedOldGroup = get(groups).g1;
    expect(updatedOldGroup.collectionIds).not.toContain('c1');

    const updatedNewGroup = get(groups).g2;
    expect(updatedNewGroup.collectionIds).toContain('c1');

    expect(get(collections).c1.groupId).toBe('g2');
  });

  it('does not rewrite a collection that already carries the target group', async () => {
    // createCollection stores the collection with its groupId first; a second
    // PUT to the same path right after can 412, so only the group is written.
    const col = makeCollection('c1', 'g1');
    const group = makeGroup('g1', []);

    collections.set({ c1: col });
    groups.set({ g1: group });

    await moveCollectionToGroup('c1', 'g1');

    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
    expect(mockInbox.storeGroup).toHaveBeenCalledTimes(1);
    expect(get(groups).g1.collectionIds).toContain('c1');
  });

  it('throws without mutating when target group is missing', async () => {
    const col = makeCollection('c1', 'g1');
    const group = makeGroup('g1', ['c1']);

    collections.set({ c1: col });
    groups.set({ g1: group });

    await expect(moveCollectionToGroup('c1', 'missing')).rejects.toThrow(
      'Cannot move collection to missing group',
    );

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(groups).g1.collectionIds).toEqual(['c1']);
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
  });
});

describe('allTodos / openTodos', () => {
  beforeEach(() => {
    items.set({});
    appConfig.set({});
  });

  it('returns every todo-like item across filed and unfiled items', () => {
    items.set({
      a: makeTodo('a', { collectionId: 'c1' }),
      b: makeTodo('b'), // unfiled
      c: {
        id: 'c',
        type: 'note',
        title: 'Note-but-todo',
        body: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        isTodo: true,
      } as InboxItem,
      // reference item — must not be surfaced as a todo
      d: {
        id: 'd',
        type: 'note',
        title: 'Plain note',
        body: '',
        createdAt: '2026-01-01T00:00:00.000Z',
      } as InboxItem,
    });

    const all = get(allTodos)
      .map((t) => t.id)
      .sort();
    expect(all).toEqual(['a', 'b', 'c']);
  });

  it('openTodos excludes completed todos', () => {
    items.set({
      open: makeTodo('open'),
      done: makeTodo('done', {
        completed: true,
        completedAt: '2026-01-02T00:00:00.000Z',
      }),
    });

    expect(get(openTodos).map((t) => t.id)).toEqual(['open']);
  });

  it('openTodos excludes calendar-archived todos', () => {
    items.set({
      open: makeTodo('open'),
      moved: makeTodo('moved', {
        archived: true,
        archivedAt: '2026-01-02T00:00:00.000Z',
      }),
    });

    expect(get(openTodos).map((t) => t.id)).toEqual(['open']);
  });
});

describe('visibleTodos', () => {
  beforeEach(() => {
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('shows unfiled todos', () => {
    items.set({
      u1: makeTodo('u1', { createdAt: '2026-01-01T00:00:00.000Z' }),
      u2: makeTodo('u2', { createdAt: '2026-01-02T00:00:00.000Z' }),
    });

    // Newest first as the fallback sort
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['u2', 'u1']);
  });

  it("keeps a list's todos off the plan, except its plan column as Someday", () => {
    items.set({
      plain: makeTodo('plain', { collectionId: 'movies' }),
      picked: makeTodo('picked', {
        collectionId: 'movies',
        boardColumns: { watch: 'want' },
      }),
      dated: makeTodo('dated', {
        collectionId: 'movies',
        boardColumns: { watch: 'want' },
        planKind: 'week',
        planStart: '2026-11-02',
      }),
      other: makeTodo('other', { collectionId: 'work' }),
    });
    collections.set({
      movies: {
        ...makeCollection('movies', 'g1'),
        offPlan: true,
        boardSetId: 'watch',
        planColumnId: 'want',
      },
      work: makeCollection('work', 'g1'),
    });
    groups.set({ g1: makeGroup('g1', ['movies', 'work']) });
    storedColumnSets.set({
      watch: {
        id: 'watch',
        name: 'Watch list',
        createdAt: '2026-01-01T00:00:00.000Z',
        columns: [
          { id: 'unsorted', name: 'Unsorted', color: '#888' },
          { id: 'want', name: 'Want to watch', color: '#d97706' },
        ],
      },
    });

    const shown = get(visibleTodos);
    expect(shown.map((t) => t.id).sort()).toEqual(['dated', 'other', 'picked']);
    expect(shown.find((t) => t.id === 'picked')?.planKind).toBe('someday');
    // An existing plan wins over the Someday default.
    expect(shown.find((t) => t.id === 'dated')?.planKind).toBe('week');

    // Without a plan column, nothing from the list shows.
    collections.update((c) => ({
      ...c,
      movies: { ...c.movies, planColumnId: undefined },
    }));
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['other']);
  });

  it('hides collection todos whose group is filtered out', () => {
    items.set({
      c1: makeTodo('c1', { collectionId: 'col-active' }),
      c2: makeTodo('c2', { collectionId: 'col-hidden' }),
    });
    collections.set({
      'col-active': { ...makeCollection('col-active', 'g-active') },
      'col-hidden': { ...makeCollection('col-hidden', 'g-hidden') },
    });
    groups.set({
      'g-active': makeGroup('g-active', ['col-active']),
      'g-hidden': makeGroup('g-hidden', ['col-hidden']),
    });
    appConfig.set({
      activeGroupFilters: ['g-active'],
    });

    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c1']);
  });

  it('keeps a todo deliberately filed into a hidden collection, until the filter changes', () => {
    clearSessionVisibleTodos();
    items.set({
      c1: makeTodo('c1', { collectionId: 'col-active' }),
      c2: makeTodo('c2', { collectionId: 'col-hidden' }),
    });
    collections.set({
      'col-active': { ...makeCollection('col-active', 'g-active') },
      'col-hidden': { ...makeCollection('col-hidden', 'g-hidden') },
    });
    groups.set({
      'g-active': makeGroup('g-active', ['col-active']),
      'g-hidden': makeGroup('g-hidden', ['col-hidden']),
    });
    appConfig.set({ activeGroupFilters: ['g-active'] });
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c1']);

    keepTodoVisible('c2');
    expect(
      get(visibleTodos)
        .map((t) => t.id)
        .sort(),
    ).toEqual(['c1', 'c2']);

    // Unrelated config churn leaves the pin alone…
    appConfig.set({
      activeGroupFilters: ['g-active'],
      todosGlobalOrder: ['c1'],
    });
    expect(get(sessionVisibleTodoIds).has('c2')).toBe(true);

    // …archiving the collection still removes it: pins bypass the filter,
    // not archiving.
    collections.update((c) => ({
      ...c,
      'col-hidden': { ...c['col-hidden'], archived: true },
    }));
    expect(get(sessionVisibleTodoIds).has('c2')).toBe(true);
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c1']);
    collections.update((c) => ({
      ...c,
      'col-hidden': { ...c['col-hidden'], archived: undefined },
    }));
    // …and so does archiving its whole group (which leaves the
    // collection's own flag unset).
    groups.update((g) => ({
      ...g,
      'g-hidden': { ...g['g-hidden'], archived: true },
    }));
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c1']);
    groups.update((g) => ({
      ...g,
      'g-hidden': { ...g['g-hidden'], archived: undefined },
    }));

    // …a filter change hands the list back to the filter.
    explicitTodoPick.set('col-hidden');
    appConfig.set({ activeGroupFilters: ['g-hidden'] });
    expect(get(sessionVisibleTodoIds).size).toBe(0);
    expect(get(explicitTodoPick)).toBeUndefined();
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c2']);
  });

  it('keeps pins when a group merely arrives under the default filter', () => {
    clearSessionVisibleTodos();
    items.set({ c2: makeTodo('c2', { collectionId: 'col-hidden' }) });
    collections.set({
      'col-hidden': { ...makeCollection('col-hidden', 'g-hidden') },
    });
    groups.set({ 'g-hidden': makeGroup('g-hidden', ['col-hidden']) });
    appConfig.set({ inactiveCollectionFilters: ['col-hidden'] });
    expect(get(visibleTodos)).toEqual([]);
    keepTodoVisible('c2');
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c2']);

    // A synced-in group changes the active group set, not the filter.
    groups.update((g) => ({ ...g, 'g-new': makeGroup('g-new') }));
    expect(get(sessionVisibleTodoIds).has('c2')).toBe(true);
    expect(get(visibleTodos).map((t) => t.id)).toEqual(['c2']);
  });

  it('does not treat a reordered group filter as a filter change', () => {
    clearSessionVisibleTodos();
    items.set({ c2: makeTodo('c2', { collectionId: 'col-hidden' }) });
    collections.set({
      'col-a': makeCollection('col-a', 'g-a'),
      'col-hidden': makeCollection('col-hidden', 'g-b'),
    });
    groups.set({
      'g-a': makeGroup('g-a', ['col-a']),
      'g-b': makeGroup('g-b', ['col-hidden']),
    });
    appConfig.set({
      activeGroupFilters: ['g-a', 'g-b'],
      inactiveCollectionFilters: ['col-hidden'],
    });
    keepTodoVisible('c2');
    const before = get(sessionPinGeneration);
    appConfig.set({
      activeGroupFilters: ['g-b', 'g-a'],
      inactiveCollectionFilters: ['col-hidden'],
    });
    expect(get(sessionPinGeneration)).toBe(before);
    expect(get(sessionVisibleTodoIds).has('c2')).toBe(true);
    // Dropping to the default "all groups" filter is a change.
    appConfig.set({ inactiveCollectionFilters: ['col-hidden'] });
    expect(get(sessionPinGeneration)).toBe(before + 1);
    expect(get(sessionVisibleTodoIds).size).toBe(0);
  });

  it('hides todos from collections without a real group', () => {
    items.set({
      orphan: makeTodo('orphan', { collectionId: 'col-orphan' }),
    });
    collections.set({
      'col-orphan': makeCollection('col-orphan'), // no groupId
    });
    groups.set({ g1: makeGroup('g1', []) });
    appConfig.set({
      activeGroupFilters: [],
    });

    expect(get(visibleTodos)).toEqual([]);
  });

  it('keeps a todo visible when its collection is missing', () => {
    items.set({
      stale: makeTodo('stale', { collectionId: 'deleted' }),
    });
    collections.set({});

    expect(get(visibleTodos).map((t) => t.id)).toEqual(['stale']);
  });

  it('respects persisted todosGlobalOrder and falls back to newest-first for missing ids', () => {
    items.set({
      t1: makeTodo('t1', { createdAt: '2026-01-01T00:00:00.000Z' }),
      t2: makeTodo('t2', { createdAt: '2026-01-02T00:00:00.000Z' }),
      t3: makeTodo('t3', { createdAt: '2026-01-03T00:00:00.000Z' }),
    });
    // Only t2 is in the persisted order; t1/t3 fall back to createdAt desc
    appConfig.set({ todosGlobalOrder: ['t2'] });

    expect(get(visibleTodos).map((t) => t.id)).toEqual(['t2', 't3', 't1']);
  });

  it('pins due todos above the manual order, earliest due first', () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const earlierToday = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
    items.set({
      plain: makeTodo('plain'),
      dueOld: makeTodo('dueOld', {
        startsAt: yesterday,
        scheduleKind: 'task',
      }),
      dueToday: makeTodo('dueToday', {
        startsAt: earlierToday,
        scheduleKind: 'task',
      }),
      future: makeTodo('future', { startsAt: nextWeek, scheduleKind: 'task' }),
    });
    // Manual order puts the due items last — the band overrides it.
    appConfig.set({
      todosGlobalOrder: ['plain', 'future', 'dueToday', 'dueOld'],
    });

    expect(get(visibleTodos).map((t) => t.id)).toEqual([
      'dueOld',
      'dueToday',
      'plain',
      'future',
    ]);
  });

  it('hides calendar-archived todos; visibleOnCalendarTodos lists them newest-move-first', () => {
    items.set({
      open: makeTodo('open'),
      m1: makeTodo('m1', {
        archived: true,
        archivedAt: '2026-01-02T00:00:00.000Z',
      }),
      m2: makeTodo('m2', {
        archived: true,
        archivedAt: '2026-01-03T00:00:00.000Z',
      }),
    });

    expect(get(visibleTodos).map((t) => t.id)).toEqual(['open']);
    expect(get(visibleOnCalendarTodos).map((t) => t.id)).toEqual(['m2', 'm1']);
  });

  it('visibleOnCalendarTodos honours the group filter like visibleTodos', () => {
    items.set({
      filedMoved: makeTodo('filedMoved', {
        collectionId: 'col-hidden',
        archived: true,
        archivedAt: '2026-01-02T00:00:00.000Z',
      }),
    });
    collections.set({
      'col-hidden': makeCollection('col-hidden', 'g-hidden'),
    });
    groups.set({
      'g-active': makeGroup('g-active', []),
      'g-hidden': makeGroup('g-hidden', ['col-hidden']),
    });
    appConfig.set({ activeGroupFilters: ['g-active'] });

    expect(get(visibleOnCalendarTodos)).toEqual([]);
  });
});

describe('visibleOpenTodos (nav badge count)', () => {
  beforeEach(() => {
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('excludes completed todos from the visible set', () => {
    items.set({
      open: makeTodo('open'),
      done: makeTodo('done', { completed: true }),
    });

    expect(get(visibleOpenTodos).map((t) => t.id)).toEqual(['open']);
  });

  it('counts only todos in the focused group, matching the Todos page', () => {
    items.set({
      c1: makeTodo('c1', { collectionId: 'col-active' }),
      c2: makeTodo('c2', { collectionId: 'col-hidden' }),
      done: makeTodo('done', {
        collectionId: 'col-active',
        completed: true,
      }),
      unfiled: makeTodo('unfiled'),
    });
    collections.set({
      'col-active': makeCollection('col-active', 'g-active'),
      'col-hidden': makeCollection('col-hidden', 'g-hidden'),
    });
    groups.set({
      'g-active': makeGroup('g-active', ['col-active']),
      'g-hidden': makeGroup('g-hidden', ['col-hidden']),
    });
    // Focus only g-active: the hidden group's open todo must not be counted.
    appConfig.set({ activeGroupFilters: ['g-active'] });

    const ids = get(visibleOpenTodos)
      .map((t) => t.id)
      .sort();
    // c1 (focused) + unfiled (always visible); c2 hidden, done completed.
    expect(ids).toEqual(['c1', 'unfiled']);
  });
});

describe('reorderTodosGlobal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appConfig.set({});
  });

  it('persists the new order to appConfig.todosGlobalOrder', async () => {
    await reorderTodosGlobal(['t2', 't1', 't3']);

    expect(get(appConfig).todosGlobalOrder).toEqual(['t2', 't1', 't3']);
    expect(mockInbox.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ todosGlobalOrder: ['t2', 't1', 't3'] }),
    );
  });

  it('overwrites a previous order', async () => {
    appConfig.set({ todosGlobalOrder: ['t1', 't2'] });

    await reorderTodosGlobal(['t2', 't1']);

    expect(get(appConfig).todosGlobalOrder).toEqual(['t2', 't1']);
  });

  it('keeps todos the page did not have on screen', async () => {
    // The Todos page hands back only the open rows in the current group
    // filter. Persisting that list verbatim would evict the rest, and
    // clearing the filter would find them dumped at the end.
    appConfig.set({ todosGlobalOrder: ['hidden', 't1', 'done', 't2'] });

    await reorderTodosGlobal(['t2', 't1']);

    expect(get(appConfig).todosGlobalOrder).toEqual([
      'hidden',
      't2',
      'done',
      't1',
    ]);
  });

  it('leaves the stored order alone when given an empty array', async () => {
    appConfig.set({ todosGlobalOrder: ['t1', 't2'] });

    await reorderTodosGlobal([]);

    expect(get(appConfig).todosGlobalOrder).toEqual(['t1', 't2']);
  });
});

// ---- deleteCollection: must-be-empty guard ----
//
// Mirrors the deleteGroup rule so the UI can't silently orphan filed items on
// an accidental tap. Items are matched by their live `collectionId` rather
// than the collection's `itemIds` array, which can drift out of sync after
// partial writes.

describe('deleteCollection: empty-only guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('refuses to delete a collection that still has items', async () => {
    collections.set({ c1: makeCollection('c1') });
    items.set({
      i1: {
        id: 'i1',
        type: 'note',
        title: 'kept',
        body: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        collectionId: 'c1',
      } as InboxItem,
    });

    const ok = await deleteCollection('c1');

    expect(ok).toBe(false);
    expect(get(collections).c1).toBeDefined();
    expect(get(items).i1.collectionId).toBe('c1'); // item untouched
    expect(mockInbox.removeCollection).not.toHaveBeenCalled();
    expect(mockInbox.store).not.toHaveBeenCalled(); // no orphaning side effect
  });

  it('deletes an empty collection and removes it from collectionsOrder', async () => {
    collections.set({ c1: makeCollection('c1'), c2: makeCollection('c2') });
    appConfig.set({ collectionsOrder: ['c1', 'c2'] });

    const ok = await deleteCollection('c1');

    expect(ok).toBe(true);
    expect(get(collections).c1).toBeUndefined();
    expect(get(collections).c2).toBeDefined();
    expect(get(appConfig).collectionsOrder).toEqual(['c2']);
    expect(mockInbox.removeCollection).toHaveBeenCalledWith('c1');
  });

  it('returns false for a non-existent collection without touching storage', async () => {
    const ok = await deleteCollection('does-not-exist');
    expect(ok).toBe(false);
    expect(mockInbox.removeCollection).not.toHaveBeenCalled();
  });

  it('checks live item.collectionId rather than the (possibly stale) itemIds array', async () => {
    // Collection still lists i1 in itemIds, but the item itself was moved
    // elsewhere — the collection is effectively empty and should delete.
    const col = makeCollection('c1');
    col.itemIds = ['i1'];
    collections.set({ c1: col, c2: makeCollection('c2') });
    items.set({
      i1: {
        id: 'i1',
        type: 'note',
        title: 'moved away',
        body: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        collectionId: 'c2',
      } as InboxItem,
    });

    const ok = await deleteCollection('c1');

    expect(ok).toBe(true);
    expect(get(collections).c1).toBeUndefined();
  });
});

describe('createCollection: group assignment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('honours an explicit groupId and wires up the back-reference', async () => {
    groups.set({ g1: makeGroup('g1') });
    const col = makeCollection('c1', 'g1');

    const stored = await createCollection(col);

    expect(stored.groupId).toBe('g1');
    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(groups).g1.collectionIds).toContain('c1');
    expect(get(groupCollections).g1.map((c) => c.id)).toEqual(['c1']);
    // No new group was auto-created
    expect(Object.keys(get(groups))).toEqual(['g1']);
  });

  it('rejects collection creation without a real group', async () => {
    await expect(createCollection(makeCollection('c1'))).rejects.toThrow(
      'Cannot create collection without a real group',
    );
    expect(get(collections).c1).toBeUndefined();
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
  });

  it('rejects collection creation with a missing group', async () => {
    await expect(
      createCollection(makeCollection('c1', 'missing')),
    ).rejects.toThrow('Cannot create collection without a real group');
    expect(get(collections).c1).toBeUndefined();
  });
});

describe('load-time collection/group loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
    mockInbox.getAll.mockResolvedValue({});
    mockInbox.getConfig.mockResolvedValue({});
    mockInbox.getUserSettings.mockResolvedValue(undefined);
  });

  it('loads collections without a group without creating or assigning organization', async () => {
    mockInbox.getAllCollections.mockResolvedValue({ c1: makeCollection('c1') });
    mockInbox.getAllGroups.mockResolvedValue({});

    await rsHandlers.connected();

    expect(get(collections).c1.groupId).toBeUndefined();
    expect(get(groups)).toEqual({});
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });

  it('loads collections with a missing groupId without rewriting them', async () => {
    const g1 = makeGroup('g1');
    mockInbox.getAllCollections.mockResolvedValue({
      c1: makeCollection('c1', 'deleted-group'),
    });
    mockInbox.getAllGroups.mockResolvedValue({ g1 });

    await rsHandlers.connected();

    expect(get(collections).c1.groupId).toBe('deleted-group');
    expect(get(groups)).toEqual({ g1 });
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });

  it('does not mutate collections when groups fail to load', async () => {
    const existing = makeGroup('g1', ['c1']);
    groups.set({ g1: existing });
    collections.set({ c1: makeCollection('c1', 'g1') });
    mockInbox.getAllCollections.mockResolvedValue({
      c1: makeCollection('c1', 'g1'),
    });
    mockInbox.getAllGroups.mockRejectedValue(
      new Error('temporary groups read failure'),
    );

    await rsHandlers.connected();

    expect(get(collections).c1.groupId).toBe('g1');
    expect(get(groups).g1).toBeDefined();
    expect(mockInbox.storeGroup).not.toHaveBeenCalled();
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });
});

describe('removeItemFromCollection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('clears collectionId on the item and removes it from the collection itemIds', async () => {
    const item = makeTodo('t1', { collectionId: 'c1' });
    const col = { ...makeCollection('c1'), itemIds: ['t1'] };

    items.set({ t1: item });
    collections.set({ c1: col });

    await removeItemFromCollection('t1');

    expect(get(items).t1.collectionId).toBeUndefined();
    expect(get(collections).c1.itemIds).toEqual([]);
    // Through storeItem now, so the shared write's (item, file, thumb) shape.
    expect(mockInbox.store).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1' }),
      undefined,
      undefined,
    );
    expect(mockInbox.storeCollection).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', itemIds: [] }),
    );
  });

  it('is a no-op when the item does not exist in the store', async () => {
    collections.set({ c1: { ...makeCollection('c1'), itemIds: [] } });

    await removeItemFromCollection('nonexistent');

    expect(mockInbox.store).not.toHaveBeenCalled();
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });

  it('works for an unfiled item (no-op on collections)', async () => {
    // Item has no collectionId — removing from collection is essentially a no-op
    // on the collections side but should not throw.
    const item = makeTodo('t1');
    items.set({ t1: item });

    await removeItemFromCollection('t1');

    // item.collectionId stays absent and no collection write occurs
    expect(get(items).t1.collectionId).toBeUndefined();
    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });

  it('leaves the item visible as an unfiled todo after removal', async () => {
    const item = makeTodo('t1', { collectionId: 'c1' });
    const col = { ...makeCollection('c1'), itemIds: ['t1'] };

    items.set({ t1: item });
    collections.set({ c1: col });

    await removeItemFromCollection('t1');

    // Should now appear in todoItems (unfiled todos)
    expect(get(todoItems).map((t) => t.id)).toContain('t1');
  });

  it('rolls back the item and collection on persistence error', async () => {
    const item = makeTodo('t1', { collectionId: 'c1' });
    const col = { ...makeCollection('c1'), itemIds: ['t1'] };

    items.set({ t1: item });
    collections.set({ c1: col });

    // The item write succeeds; the follow-up source-collection write fails
    // mid-flight (delegated through moveItemToCollection).
    mockInbox.storeCollection.mockRejectedValueOnce(new Error('write failed'));

    await expect(removeItemFromCollection('t1')).rejects.toThrow(
      'write failed',
    );

    // Both stores must roll back: the item stays filed in c1 and c1 still lists it.
    expect(get(items).t1.collectionId).toBe('c1');
    expect(get(collections).c1.itemIds).toEqual(['t1']);
  });
});

describe('reorderCollectionItems', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
    collections.set({});
    groups.set({});
    appConfig.set({});
  });

  it('updates collection itemIds in the store and persists to storage', async () => {
    const col = { ...makeCollection('c1'), itemIds: ['t1', 't2', 't3'] };
    collections.set({ c1: col });

    await reorderCollectionItems('c1', ['t3', 't1', 't2']);

    expect(get(collections).c1.itemIds).toEqual(['t3', 't1', 't2']);
    expect(mockInbox.storeCollection).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', itemIds: ['t3', 't1', 't2'] }),
    );
  });

  it('is a no-op when the collection does not exist', async () => {
    collections.set({});

    await reorderCollectionItems('missing', ['t1', 't2']);

    expect(mockInbox.storeCollection).not.toHaveBeenCalled();
  });

  it('accepts an empty itemIds array', async () => {
    const col = { ...makeCollection('c1'), itemIds: ['t1', 't2'] };
    collections.set({ c1: col });

    await reorderCollectionItems('c1', []);

    expect(get(collections).c1.itemIds).toEqual([]);
    expect(mockInbox.storeCollection).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', itemIds: [] }),
    );
  });

  it('does not affect other collections', async () => {
    const c1 = { ...makeCollection('c1'), itemIds: ['t1', 't2'] };
    const c2 = { ...makeCollection('c2'), itemIds: ['t3', 't4'] };
    collections.set({ c1, c2 });

    await reorderCollectionItems('c1', ['t2', 't1']);

    expect(get(collections).c1.itemIds).toEqual(['t2', 't1']);
    expect(get(collections).c2.itemIds).toEqual(['t3', 't4']);
  });

  it('rolls back store on persistence error', async () => {
    const col = { ...makeCollection('c1'), itemIds: ['t1', 't2'] };
    collections.set({ c1: col });
    mockInbox.storeCollection.mockRejectedValueOnce(new Error('write failed'));

    await expect(reorderCollectionItems('c1', ['t2', 't1'])).rejects.toThrow(
      'write failed',
    );

    // Should be rolled back to the original order
    expect(get(collections).c1.itemIds).toEqual(['t1', 't2']);
  });
});

/**
 * Every list a user drags is a filtered view — archived collections and groups
 * are never in it, and the Collections page also drops whatever the filter row
 * has switched off. Persisting the dragged list verbatim would evict all of
 * those from the stored order.
 */
describe('spliceIntoOrder', () => {
  it('applies the new order when the caller saw everything', () => {
    expect(spliceIntoOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('keeps ids the caller never saw in their own slots', () => {
    // `hidden` sat second and stays second; the visible ids move around it.
    expect(spliceIntoOrder(['a', 'hidden', 'b', 'c'], ['c', 'b', 'a'])).toEqual(
      ['c', 'hidden', 'b', 'a'],
    );
  });

  it('never drops a hidden id, however the visible ones move', () => {
    const existing = ['archived1', 'a', 'b', 'archived2', 'c'];
    const result = spliceIntoOrder(existing, ['c', 'b', 'a']);
    expect(result).toContain('archived1');
    expect(result).toContain('archived2');
    expect(result).toHaveLength(existing.length);
  });

  it('appends ids that had no slot yet', () => {
    // A collection reachable through `groupId` but missing from
    // `collectionIds` — `groupCollections` shows it, storage hasn't filed it.
    expect(spliceIntoOrder(['a'], ['a', 'newcomer'])).toEqual([
      'a',
      'newcomer',
    ]);
  });

  it('takes the new order wholesale when nothing is stored yet', () => {
    expect(spliceIntoOrder([], ['b', 'a'])).toEqual(['b', 'a']);
  });
});

describe('reorderGroups', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    groups.set({});
    appConfig.set({});
  });

  it('persists the new group order into appConfig.groupsOrder', async () => {
    groups.set({
      g1: makeGroup('g1'),
      g2: makeGroup('g2'),
      g3: makeGroup('g3'),
    });

    await reorderGroups(['g3', 'g1', 'g2']);

    expect(get(appConfig).groupsOrder).toEqual(['g3', 'g1', 'g2']);
    expect(mockInbox.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ groupsOrder: ['g3', 'g1', 'g2'] }),
    );
  });

  it('overwrites a previous groupsOrder', async () => {
    appConfig.set({ groupsOrder: ['g1', 'g2'] });

    await reorderGroups(['g2', 'g1']);

    expect(get(appConfig).groupsOrder).toEqual(['g2', 'g1']);
  });

  it('leaves the stored order alone when given an empty array', async () => {
    // The caller passes the order of what it had on screen, which is always a
    // filtered view. Seeing nothing is not an instruction to forget the order
    // of everything — deletion goes through `removeFromOrderConfig`.
    appConfig.set({ groupsOrder: ['g1', 'g2'] });

    await reorderGroups([]);

    expect(get(appConfig).groupsOrder).toEqual(['g1', 'g2']);
  });

  it('keeps archived groups in place while the visible ones move', async () => {
    // `sortedGroups` filters archived groups out, so they are never in the
    // list the sidebar hands back. Persisting that list verbatim would evict
    // them, and unarchiving would find the group dumped at the end.
    appConfig.set({ groupsOrder: ['g1', 'archived', 'g2'] });

    await reorderGroups(['g2', 'g1']);

    expect(get(appConfig).groupsOrder).toEqual(['g2', 'archived', 'g1']);
  });

  it('does not touch other config keys', async () => {
    appConfig.set({ todosGlobalOrder: ['t1'], groupsOrder: ['g1'] });

    await reorderGroups(['g2', 'g1']);

    expect(get(appConfig).todosGlobalOrder).toEqual(['t1']);
  });

  it('rolls back groupsOrder on persistence error', async () => {
    appConfig.set({ groupsOrder: ['g1', 'g2'] });
    // reorderGroups delegates to updateConfig, which rolls appConfig back
    // when setConfig rejects.
    mockInbox.setConfig.mockRejectedValueOnce(new Error('write failed'));

    await expect(reorderGroups(['g2', 'g1'])).rejects.toThrow('write failed');

    expect(get(appConfig).groupsOrder).toEqual(['g1', 'g2']);
  });
});

describe('remoteStorage authorization expiry', () => {
  beforeEach(() => {
    mockRs.disconnect.mockClear();
  });

  afterEach(() => {
    authorizationRequired.set(false);
    connected.set(false);
    syncing.set(false);
  });

  it('shows authorization failure without discarding the account or local items', () => {
    connected.set(true);
    userAddress.set('alice@example.com');
    const cached = {
      id: 'unsynced',
      type: 'note',
      title: 'Local draft',
    } as InboxItem;
    items.set({ unsynced: cached });
    emitRsEvent('wire-busy');
    expect(get(syncing)).toBe(true);
    emitRsEvent('error', { name: 'Unauthorized' });
    expect(mockRs.disconnect).not.toHaveBeenCalled();
    expect(get(authorizationRequired)).toBe(true);
    expect(get(syncing)).toBe(false);
    expect(get(connected)).toBe(true);
    expect(get(userAddress)).toBe('alice@example.com');
    expect(get(items).unsynced).toEqual(cached);
    emitRsEvent('wire-busy');
    emitRsEvent('sync-done');
    expect(get(syncing)).toBe(false);
    expect(get(authorizationRequired)).toBe(true);
  });

  it('recognizes remotestoragejs UnauthorizedError-shaped errors', () => {
    connected.set(true);
    userAddress.set('alice@example.com');
    const error = new Error('The bearer token is invalid or expired');
    error.name = 'Unauthorized';
    emitRsEvent('error', error);
    expect(get(authorizationRequired)).toBe(true);
    expect(get(connected)).toBe(true);
    expect(get(userAddress)).toBe('alice@example.com');
  });

  it('disconnects when OAuth access is explicitly denied', () => {
    emitRsEvent('error', { name: 'Unauthorized', code: 'access_denied' });
    expect(mockRs.disconnect).toHaveBeenCalledOnce();
    expect(get(authorizationRequired)).toBe(false);
    expect(get(syncing)).toBe(false);
  });

  it('offers reconnection for other authorization error codes', () => {
    emitRsEvent('error', { name: 'Unauthorized', code: 'invalid_token' });
    expect(mockRs.disconnect).not.toHaveBeenCalled();
    expect(get(authorizationRequired)).toBe(true);
  });

  it('does not classify network or discovery errors as revoked access', () => {
    for (const error of [
      new Error('Network error'),
      { name: 'DiscoveryError' },
      null,
    ]) {
      emitRsEvent('error', error);
      expect(get(authorizationRequired)).toBe(false);
    }
  });

  it('clears the warning after authorization succeeds or the user disconnects', () => {
    authorizationRequired.set(true);
    emitRsEvent('connected');
    expect(get(authorizationRequired)).toBe(false);
    authorizationRequired.set(true);
    emitRsEvent('disconnected');
    expect(get(authorizationRequired)).toBe(false);
  });
});

describe('connection status during network outages', () => {
  beforeEach(() => {
    connected.set(true);
    authorizationRequired.set(false);
    syncing.set(false);
    window.dispatchEvent(new Event('online'));
    emitRsEvent('network-online');
  });

  afterEach(() => {
    window.dispatchEvent(new Event('online'));
    emitRsEvent('network-online');
    emitRsEvent('disconnected');
  });

  it('immediately stops the activity indicator offline and ignores retry activity', () => {
    emitRsEvent('wire-busy');
    expect(get(connectionStatus)).toBe('Syncing…');
    window.dispatchEvent(new Event('offline'));
    expect(get(syncing)).toBe(false);
    expect(get(connectionStatus)).toBe('Offline');
    emitRsEvent('wire-busy');
    emitRsEvent('wire-done');
    emitRsEvent('sync-done');
    expect(get(syncing)).toBe(false);
    expect(get(connectionStatus)).toBe('Offline');
  });

  it('waits for server reachability after the browser comes back online', () => {
    window.dispatchEvent(new Event('offline'));
    emitRsEvent('network-offline');
    window.dispatchEvent(new Event('online'));
    expect(get(connectionStatus)).toBe('Storage unreachable');
    emitRsEvent('wire-busy');
    emitRsEvent('sync-done');
    expect(get(connectionStatus)).toBe('Storage unreachable');
    emitRsEvent('network-online');
    expect(get(connectionStatus)).toBe('Connected');
  });

  it('does not hide an authorization failure behind restored connectivity', () => {
    authorizationRequired.set(true);
    window.dispatchEvent(new Event('offline'));
    emitRsEvent('network-offline');
    window.dispatchEvent(new Event('online'));
    emitRsEvent('network-online');
    expect(get(connectionStatus)).toBe('Reconnect required');
  });

  it('cancels the pending activity timer on disconnect', () => {
    emitRsEvent('wire-busy');
    emitRsEvent('wire-done');
    emitRsEvent('disconnected');
    expect(get(syncing)).toBe(false);
    expect(get(connectionStatus)).toBe('Not connected');
  });
});

describe('storeItem write ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items.set({});
  });

  it('enrichment merges against a user edit whose save is still in flight', async () => {
    const bookmark: BookmarkItem = {
      id: 'race',
      type: 'bookmark',
      title: 'https://example.com',
      url: 'https://example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    items.set({ race: bookmark });

    let resolveFetch!: (meta: unknown) => void;
    mockFetchLinkMetadata.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const enrichment = enrichBookmark(bookmark);

    let resolveUserSave!: () => void;
    mockInbox.store.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveUserSave = resolve;
      }),
    );
    const userSave = storeItem({
      ...bookmark,
      startsAt: '2026-02-01T10:00:00.000Z',
    } as BookmarkItem);

    resolveFetch({ description: 'From the page' });
    await Promise.resolve();
    resolveUserSave();
    await userSave;
    await enrichment;

    expect(get(items).race).toMatchObject({
      startsAt: '2026-02-01T10:00:00.000Z',
      description: 'From the page',
    });
    const lastWrite = mockInbox.store.mock.calls.at(-1)?.[0];
    expect(lastWrite).toMatchObject({
      startsAt: '2026-02-01T10:00:00.000Z',
      description: 'From the page',
    });
  });

  it('starts the write synchronously when nothing is queued for the item', () => {
    // A pagehide flush calls storeItem as the page unloads; a deferred
    // write would never reach storage.
    const p = storeItem(makeTodo('sync', { title: 'A' }));
    expect(mockInbox.store).toHaveBeenCalledTimes(1);
    return p;
  });

  it('updateItem reads the live item only after queued saves have landed', async () => {
    const todo = makeTodo('chain', { title: 'A' });
    let resolveFirst!: () => void;
    mockInbox.store.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    void storeItem(todo);
    const second = storeItem({ ...todo, title: 'B' } as InboxItem);
    const seen: string[] = [];
    const update = updateItem('chain', (current) => {
      seen.push((current as { title: string }).title);
      return null;
    });
    resolveFirst();
    await second;
    await update;
    expect(seen).toEqual(['B']);
  });

  it('a move made while a save is landing files the saved item', async () => {
    const todo = makeTodo('mv', { title: 'A' });
    items.set({ mv: todo });
    collections.set({ c1: makeCollection('c1') });
    let resolveFirst!: () => void;
    mockInbox.store.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    const save = storeItem({ ...todo, title: 'B' } as InboxItem);
    const move = moveItemToCollection('mv', 'c1');
    resolveFirst();
    await save;
    await move;
    expect(get(items).mv).toMatchObject({ title: 'B', collectionId: 'c1' });
    expect(mockInbox.store.mock.calls.at(-1)?.[0]).toMatchObject({
      title: 'B',
      collectionId: 'c1',
    });
  });

  it('a pin queued behind a delete does not resurrect the item', async () => {
    const todo = makeTodo('pinned', { title: 'A' });
    items.set({ pinned: todo });
    let resolveRemove!: () => void;
    mockInbox.remove.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveRemove = resolve;
      }),
    );
    const removal = deleteItem('pinned', todo);
    const pin = setItemPinned(todo, true);
    resolveRemove();
    await removal;
    await pin;
    expect(get(items).pinned).toBeUndefined();
    expect(mockInbox.store).not.toHaveBeenCalled();
  });

  it('deleteItem waits for queued saves so none resurrects the item', async () => {
    const todo = makeTodo('gone', { title: 'A' });
    let resolveFirst!: () => void;
    mockInbox.store.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    void storeItem(todo);
    const queued = storeItem({ ...todo, title: 'B' } as InboxItem);
    const removal = deleteItem('gone', todo);
    resolveFirst();
    await queued;
    await removal;
    // Removes what is stored now (the queued 'B'), not the caller's snapshot.
    expect(mockInbox.remove).toHaveBeenCalledWith(
      'gone',
      expect.objectContaining({ title: 'B' }),
    );
    expect(get(items).gone).toBeUndefined();
  });

  it('a failed save rejects to its caller without blocking the next write', async () => {
    const todo = makeTodo('fail', { title: 'A' });
    mockInbox.store.mockRejectedValueOnce(new Error('boom'));
    const first = storeItem(todo);
    const second = storeItem({ ...todo, title: 'B' } as InboxItem);
    await expect(first).rejects.toThrow('boom');
    await expect(second).resolves.toBeUndefined();
    expect(get(items).fail).toMatchObject({ title: 'B' });
  });
});

describe('updateUserSettings', () => {
  const inbox = mockInbox as typeof mockInbox & {
    setUserSettings: ReturnType<typeof vi.fn>;
  };
  /** One pending write per call, settled by hand in any order. */
  function pendingWrites() {
    const writes: Array<{ resolve: () => void; reject: (e: Error) => void }> =
      [];
    inbox.setUserSettings = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          writes.push({ resolve, reject });
        }),
    );
    return writes;
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // What storage holds: the switch is on.
    emitModuleChange({
      relativePath: 'config/user',
      newValue: { saveArticleText: undefined, theme: 'dark' },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    emitModuleChange({ relativePath: 'config/user', newValue: {} });
  });

  it('keeps a saved change', async () => {
    const writes = pendingWrites();
    const saving = updateUserSettings({ saveArticleText: false });
    expect(get(userSettings).saveArticleText).toBe(false);
    writes[0].resolve();
    await saving;
    expect(get(userSettings).saveArticleText).toBe(false);
  });

  it('shows the stored value again after a failed change', async () => {
    const writes = pendingWrites();
    const saving = updateUserSettings({ saveArticleText: false });
    writes[0].reject(new Error('offline'));
    await expect(saving).rejects.toThrow('offline');
    expect(get(userSettings)).toEqual({
      saveArticleText: undefined,
      theme: 'dark',
    });
  });

  it('two quick changes that both fail leave the stored value, in either order', async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const writes = pendingWrites();
      const off = updateUserSettings({ saveArticleText: false });
      const on = updateUserSettings({ saveArticleText: undefined });
      for (const index of order) writes[index].reject(new Error('offline'));
      await expect(off).rejects.toThrow();
      await expect(on).rejects.toThrow();
      // Before the fix, the second call rolled back to the first call's
      // unsaved "off": the switch showed off while storage said on.
      expect(get(userSettings).saveArticleText).toBeUndefined();
    }
  });

  it('shows what the surviving write stored when only one of two fails', async () => {
    const writes = pendingWrites();
    const off = updateUserSettings({ saveArticleText: false });
    const theme = updateUserSettings({ theme: 'light' } as never);
    // The later write fails first; the earlier one then succeeds, so
    // storage holds exactly what the earlier one wrote.
    writes[1].reject(new Error('offline'));
    await expect(theme).rejects.toThrow();
    writes[0].resolve();
    await off;
    expect(get(userSettings)).toEqual({
      saveArticleText: false,
      theme: 'dark',
    });
  });

  it('does not roll back while a later write may still save what is shown', async () => {
    const writes = pendingWrites();
    const off = updateUserSettings({ saveArticleText: false });
    const theme = updateUserSettings({ theme: 'light' } as never);
    writes[0].reject(new Error('offline'));
    await expect(off).rejects.toThrow();
    expect(get(userSettings)).toEqual({
      saveArticleText: false,
      theme: 'light',
    });
    writes[1].resolve();
    await theme;
    // The second write stored the whole settings object as shown.
    expect(get(userSettings)).toEqual({
      saveArticleText: false,
      theme: 'light',
    });
  });
});

describe('syncedThisSession', () => {
  afterEach(() => {
    emitRsEvent('disconnected');
  });

  it('recovers a title only after a complete sync delivers the newer body', async () => {
    const note = {
      id: 'replay',
      type: 'note' as const,
      title: 'Old',
      body: 'Cached',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    const baseline = createCardDraft(note);
    writeCardDraft({ ...baseline, title: 'Typed' }, localStorage, baseline);
    mockInbox.getAll.mockResolvedValueOnce({ replay: note });
    mockInbox.store.mockClear();
    await rsHandlers.connected();
    emitRsEvent('sync-done', { completed: false });
    expect(mockInbox.store).not.toHaveBeenCalled();
    expect(localStorage.getItem(cardDraftKey(note.id))).not.toBeNull();

    emitModuleChange({
      relativePath: 'items/replay',
      newValue: { ...note, body: 'Remote' },
    });
    emitRsEvent('sync-done', { completed: true });
    await vi.waitFor(() =>
      expect(localStorage.getItem(cardDraftKey(note.id))).toBeNull(),
    );
    expect(get(items)[note.id]).toMatchObject({
      title: 'Typed',
      body: 'Remote',
    });
  });

  it('is false from connecting until a sync has finished', () => {
    expect(get(syncedThisSession)).toBe(true);
    emitRsEvent('connected');
    expect(get(syncedThisSession)).toBe(false);
    // Cut short: not everything has arrived.
    emitRsEvent('sync-done', { completed: false });
    expect(get(syncedThisSession)).toBe(false);
    emitRsEvent('sync-done', { completed: true });
    expect(get(syncedThisSession)).toBe(true);
  });

  it('is true again with no account', () => {
    emitRsEvent('connected');
    emitRsEvent('disconnected');
    expect(get(syncedThisSession)).toBe(true);
  });
});

describe('moving boards out of config/app', () => {
  afterEach(() => {
    emitRsEvent('disconnected');
  });

  it('copies them once this session has synced, so the list is the server one', async () => {
    const board = { id: 's1', name: 'Movies', columns: [], createdAt: '' };
    mockInbox.storeColumnSet.mockClear();
    emitRsEvent('connected');
    await vi.waitFor(() => expect(get(connected)).toBe(true));
    appConfig.set({ columnSets: [board] });
    await Promise.resolve();
    expect(mockInbox.storeColumnSet).not.toHaveBeenCalled();

    emitRsEvent('sync-done', { completed: true });
    await vi.waitFor(() => expect(get(appConfig).columnSetsMoved).toBe(true));
    expect(mockInbox.storeColumnSet).toHaveBeenCalledTimes(1);
    expect(mockInbox.storeColumnSet).toHaveBeenCalledWith(board);
    expect(get(storedColumnSets)).toEqual({ s1: board });
    // The old list stays for older versions.
    expect(get(appConfig).columnSets).toEqual([board]);
  });

  // The first board copy waits until the test lets it finish.
  async function startMoveHeldOnFirstCopy(sets: ColumnSet[]) {
    let finish!: () => void;
    mockInbox.storeColumnSet.mockClear();
    mockInbox.storeColumnSet.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    emitRsEvent('connected');
    await vi.waitFor(() => expect(get(connected)).toBe(true));
    appConfig.set({ columnSets: sets });
    emitRsEvent('sync-done', { completed: true });
    await vi.waitFor(() =>
      expect(mockInbox.storeColumnSet).toHaveBeenCalledTimes(1),
    );
    return () => finish();
  }

  it('keeps a board another device saved while an earlier one was copied', async () => {
    const a = { id: 'k-a', name: 'A', columns: [], createdAt: '' };
    const b = { id: 'k-b', name: 'B', columns: [], createdAt: '' };
    const finish = await startMoveHeldOnFirstCopy([a, b]);
    const newer = { ...b, name: 'B, renamed elsewhere' };
    emitModuleChange({ relativePath: 'boards/k-b', newValue: newer });
    finish();
    await vi.waitFor(() => expect(get(appConfig).columnSetsMoved).toBe(true));
    expect(mockInbox.storeColumnSet).toHaveBeenCalledTimes(1);
    expect(get(storedColumnSets)['k-b']).toEqual(newer);
  });

  it('copies the newer version of a board that changed while it was copied', async () => {
    const v1 = { id: 'r-a', name: 'Old', columns: [], createdAt: '' };
    const finish = await startMoveHeldOnFirstCopy([v1]);
    const v2 = { ...v1, name: 'New' };
    appConfig.set({ columnSets: [v2] });
    finish();
    await vi.waitFor(() => expect(get(appConfig).columnSetsMoved).toBe(true));
    expect(get(storedColumnSets)['r-a']).toEqual(v2);
    expect(mockInbox.storeColumnSet).toHaveBeenLastCalledWith(v2);
  });

  it('pauses while an import replaces everything', async () => {
    const a = { id: 'h-a', name: 'A', columns: [], createdAt: '' };
    const b = { id: 'h-b', name: 'B', columns: [], createdAt: '' };
    const finish = await startMoveHeldOnFirstCopy([a, b]);
    const seen: unknown[] = [];
    const held = holdColumnSetMove(async () => {
      seen.push(mockInbox.storeColumnSet.mock.calls.length);
      // What an import leaves: its own boards, already moved.
      appConfig.set({ columnSets: [b], columnSetsMoved: true });
    });
    await Promise.resolve();
    expect(seen).toEqual([]);
    finish();
    await held;
    expect(seen).toEqual([1]);
    expect(mockInbox.storeColumnSet).toHaveBeenCalledTimes(1);
  });
});

describe('storeArticleText', () => {
  const inbox = mockInbox as typeof mockInbox & {
    getTextFile: ReturnType<typeof vi.fn>;
    storeFile: ReturnType<typeof vi.fn>;
  };
  beforeEach(() => {
    inbox.getTextFile = vi.fn();
    inbox.storeFile = vi.fn().mockResolvedValue(undefined);
  });

  it('stores a new copy as UTF-8 markdown without reading anything first', async () => {
    await storeArticleText('files/a.article.md', 'Café — 日本語');
    expect(inbox.getTextFile).not.toHaveBeenCalled();
    const [path, type, data] = inbox.storeFile.mock.calls[0];
    expect(path).toBe('files/a.article.md');
    expect(type).toBe('text/markdown; charset=utf-8');
    expect(new TextDecoder().decode(data)).toBe('Café — 日本語');
  });

  it('reads the stored copy before replacing it, so the upload is not taken for a new file', async () => {
    inbox.getTextFile.mockResolvedValue('the old text');
    await storeArticleText('files/a.article.md', 'the new text', true);
    // Not from this device's copy alone: fetched when it has none.
    expect(inbox.getTextFile).toHaveBeenCalledWith('files/a.article.md', false);
    expect(inbox.storeFile).toHaveBeenCalledTimes(1);
  });

  it('replaces nothing when the stored copy cannot be read', async () => {
    inbox.getTextFile.mockResolvedValue(undefined);
    await expect(
      storeArticleText('files/a.article.md', 'the new text', true),
    ).rejects.toThrow('not replaced');
    inbox.getTextFile.mockRejectedValue(new Error('request failed'));
    await expect(
      storeArticleText('files/a.article.md', 'the new text', true),
    ).rejects.toThrow('not replaced');
    expect(inbox.storeFile).not.toHaveBeenCalled();
  });
});
