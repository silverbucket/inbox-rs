// @vitest-environment jsdom
import {
  ArticleFetchError,
  type BookmarkItem,
  type InboxItem,
} from '@inbox-rs/rs-module';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  canFetchArticles,
  fetchArticle,
  enrichBookmark,
  storeArticleText,
  cachedArticleText,
  removeFile,
  state,
} = vi.hoisted(() => ({
  canFetchArticles: vi.fn(),
  fetchArticle: vi.fn(),
  enrichBookmark: vi.fn(),
  storeArticleText: vi.fn(),
  cachedArticleText: vi.fn(),
  removeFile: vi.fn(),
  state: {
    items: {} as Record<string, unknown>,
    settings: {} as Record<string, unknown>,
    restoring: false,
    synced: true,
    updateFails: false,
    listeners: new Set<() => void>(),
    previews: true,
  },
}));

vi.mock('./link-metadata', () => ({ canFetchArticles, fetchArticle }));
vi.mock('./enrich', () => ({
  enrichBookmark,
  linkPreviewsEnabled: () => state.previews,
  resolveSockethubEndpoint: () => 'https://hub.example/sockethub-http',
}));
// Readable-store stubs: `get(...)` resolves synchronously, and a test can
// announce a change to whoever subscribed.
vi.mock('./stores', () => {
  const readable = (read: () => unknown) => ({
    subscribe: (run: (value: unknown) => void) => {
      run(read());
      const notify = () => run(read());
      state.listeners.add(notify);
      return () => state.listeners.delete(notify);
    },
  });
  return {
    items: readable(() => state.items),
    userSettings: readable(() => state.settings),
    restoring: readable(() => state.restoring),
    syncedThisSession: readable(() => state.synced),
    updateItem: async (id: string, update: (c: unknown) => unknown) => {
      if (state.updateFails) throw new Error('write refused');
      const next = update(state.items[id]);
      if (next) state.items = { ...state.items, [id]: next };
      return next;
    },
    storeArticleText,
    cachedArticleText,
    removeFile,
  };
});

import {
  articleBody,
  articleCandidates,
  articleCopiesEnabled,
  articleFailureText,
  articleNotes,
  articleSearchText,
  bulkArticleProgress,
  fillNewBookmark,
  keepBookmarkArticle,
  loadArticleSearchText,
  removeBookmarkArticle,
  saveAllBookmarkArticles,
  startArticleCatchUp,
  storeBookmarkArticle,
} from './article-copy';

const NOW = '2026-12-08T12:00:00.000Z';

let nextId = 0;
/** A bookmark in the store, with an id no other test has used. */
function bookmark(overrides: Partial<BookmarkItem> = {}): BookmarkItem {
  const id = `b${++nextId}`;
  const item: BookmarkItem = {
    id,
    type: 'bookmark',
    title: `https://example.com/${id}`,
    url: `https://example.com/${id}`,
    createdAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
  state.items = { ...state.items, [item.id]: item };
  return item;
}

const live = (item: BookmarkItem) => state.items[item.id] as BookmarkItem;

function article(overrides: Record<string, unknown> = {}) {
  return {
    url: 'https://example.com/post',
    title: 'A post',
    markdown: '# A post\n\nFirst paragraph.',
    words: 1830,
    confidence: 'high',
    partial: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW) });
  canFetchArticles.mockResolvedValue(true);
  fetchArticle.mockResolvedValue(article());
  enrichBookmark.mockResolvedValue('none');
  storeArticleText.mockResolvedValue(undefined);
  cachedArticleText.mockResolvedValue(null);
  removeFile.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  state.items = {};
  state.settings = {};
  state.restoring = false;
  state.synced = true;
  state.updateFails = false;
  state.previews = true;
  state.listeners.clear();
  articleNotes.set({});
  articleSearchText.set({});
});

describe('articleCopiesEnabled', () => {
  it('is on unless turned off', () => {
    expect(articleCopiesEnabled()).toBe(true);
    state.settings = { saveArticleText: false };
    expect(articleCopiesEnabled()).toBe(false);
  });

  it('is off while link previews are off: a fetch names the link to the service', () => {
    state.previews = false;
    expect(articleCopiesEnabled()).toBe(false);
  });
});

describe('keepBookmarkArticle', () => {
  it('stores the file, then points the bookmark at it', async () => {
    const item = bookmark();
    // The pointer must not appear while the file is still being written:
    // the card would offer an article that cannot be opened yet.
    let written: () => void = () => {};
    storeArticleText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          written = resolve;
        }),
    );
    const keeping = keepBookmarkArticle(item);
    await vi.advanceTimersByTimeAsync(0);
    expect(storeArticleText).toHaveBeenCalledTimes(1);
    expect(live(item).articlePath).toBeUndefined();
    written();
    await expect(keeping).resolves.toBe('saved');

    expect(fetchArticle).toHaveBeenCalledWith(
      item.url,
      'https://hub.example/sockethub-http',
    );
    expect(storeArticleText).toHaveBeenCalledWith(
      `files/${item.id}.article.md`,
      '# A post\n\nFirst paragraph.',
      // A new file: there is no stored copy to read first.
      false,
    );
    expect(live(item)).toMatchObject({
      articlePath: `files/${item.id}.article.md`,
      articleWords: 1830,
      articleSavedAt: NOW,
    });
    expect(live(item)).not.toHaveProperty('articleArchivedAt');
    expect(live(item)).not.toHaveProperty('articlePartial');
  });

  it('sends the address without its fragment, and never one with a password in it', async () => {
    const anchored = bookmark({ url: 'https://example.com/post#token=abc' });
    await keepBookmarkArticle(anchored);
    expect(fetchArticle).toHaveBeenCalledWith(
      'https://example.com/post',
      'https://hub.example/sockethub-http',
    );
    // The bookmark keeps the address the person saved.
    expect(live(anchored).url).toBe('https://example.com/post#token=abc');
    expect(live(anchored).articlePath).toBeDefined();

    fetchArticle.mockClear();
    for (const url of [
      'https://me:secret@example.com/post',
      'ftp://example.com/a',
    ]) {
      const item = bookmark({ url });
      await expect(keepBookmarkArticle(item)).rejects.toThrow();
      expect(get(articleNotes)[item.id].state).toBe('invalid-url');
      // Nothing to look at again: remembered on the bookmark.
      expect(live(item).articleChecked).toBe(NOW);
    }
    expect(fetchArticle).not.toHaveBeenCalled();
  });

  it("gives a bookmark with a stand-in title the article's own", async () => {
    const untitled = bookmark();
    const titled = bookmark({ title: 'My name for it' });
    await keepBookmarkArticle(untitled);
    await keepBookmarkArticle(titled);
    expect(live(untitled).title).toBe('A post');
    expect(live(titled).title).toBe('My name for it');
  });

  it('records an archived snapshot and a paywall preview on the bookmark', async () => {
    fetchArticle.mockResolvedValue(
      article({
        archived: {
          url: 'https://web.archive.org/web/2024/https://example.com/post',
          time: '2024-03-01T09:00:00Z',
        },
        partial: true,
      }),
    );
    const item = bookmark();
    await keepBookmarkArticle(item);
    expect(live(item)).toMatchObject({
      articleArchivedAt: '2024-03-01T09:00:00Z',
      articleArchiveUrl:
        'https://web.archive.org/web/2024/https://example.com/post',
      articlePartial: true,
    });
  });

  it('does not keep a page that does not read as an article, and remembers it looked', async () => {
    fetchArticle.mockResolvedValue(article({ confidence: 'low' }));
    const item = bookmark();
    await expect(keepBookmarkArticle(item)).resolves.toBe('unsure');

    expect(storeArticleText).not.toHaveBeenCalled();
    expect(live(item).articlePath).toBeUndefined();
    expect(live(item).articleChecked).toBe(NOW);
    expect(get(articleNotes)[item.id]).toEqual({
      url: item.url,
      state: 'unsure',
    });
  });

  it('keeps that page when asked, without fetching it twice', async () => {
    fetchArticle.mockResolvedValue(article({ confidence: 'low', words: 80 }));
    const item = bookmark();
    await keepBookmarkArticle(item);
    await expect(keepBookmarkArticle(live(item), true)).resolves.toBe('saved');

    expect(fetchArticle).toHaveBeenCalledTimes(1);
    expect(live(item)).toMatchObject({ articleWords: 80 });
    // It has a copy now: "looked and kept nothing" no longer holds.
    expect(live(item).articleChecked).toBeUndefined();
    expect(get(articleNotes)[item.id]).toBeUndefined();
  });

  it('notes why a fetch failed, and marks the bookmark only when the page has nothing to give', async () => {
    const none = bookmark();
    fetchArticle.mockRejectedValueOnce(
      new ArticleFetchError('no-article', 'article fetch failed (no-article)'),
    );
    await expect(keepBookmarkArticle(none)).rejects.toThrow();
    expect(get(articleNotes)[none.id].state).toBe('no-article');
    expect(live(none).articleChecked).toBe(NOW);

    const slow = bookmark();
    fetchArticle.mockRejectedValueOnce(
      new ArticleFetchError('timeout', 'article fetch failed (timeout)'),
    );
    await expect(keepBookmarkArticle(slow)).rejects.toThrow();
    expect(get(articleNotes)[slow.id].state).toBe('timeout');
    expect(live(slow).articleChecked).toBeUndefined();

    const down = bookmark();
    fetchArticle.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(keepBookmarkArticle(down)).rejects.toThrow();
    expect(get(articleNotes)[down.id].state).toBe('unreachable');
    expect(live(down).articleChecked).toBeUndefined();
  });

  it('does not mark the bookmark when the person asked and the fetch failed', async () => {
    const item = bookmark();
    fetchArticle.mockRejectedValueOnce(
      new ArticleFetchError('no-article', 'article fetch failed (no-article)'),
    );
    await expect(keepBookmarkArticle(item, true)).rejects.toThrow();
    expect(live(item).articleChecked).toBeUndefined();
  });

  it('fetches nothing when turned off, offline, or not offered by the service', async () => {
    state.settings = { saveArticleText: false };
    await expect(keepBookmarkArticle(bookmark())).resolves.toBe('unavailable');
    state.settings = {};

    canFetchArticles.mockResolvedValue(false);
    await expect(keepBookmarkArticle(bookmark())).resolves.toBe('unavailable');
    canFetchArticles.mockResolvedValue(true);

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(keepBookmarkArticle(bookmark())).resolves.toBe('unavailable');
    online.mockRestore();

    expect(fetchArticle).not.toHaveBeenCalled();
  });

  it('sends nothing when copies were turned off while the request waited its turn', async () => {
    // The first fetch holds the queue; the switch goes off before the
    // second one's turn comes.
    let release: () => void = () => {};
    fetchArticle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(article());
        }),
    );
    const first = keepBookmarkArticle(bookmark());
    const waiting = bookmark();
    const second = keepBookmarkArticle(waiting);
    await vi.advanceTimersByTimeAsync(0);
    state.settings = { saveArticleText: false };
    release();
    await first;
    await expect(second).resolves.toBe('unavailable');
    expect(fetchArticle).toHaveBeenCalledTimes(1);
    expect(live(waiting).articlePath).toBeUndefined();
  });

  it('sends nothing for a bookmark deleted, or looked at elsewhere, while the request waited', async () => {
    let release: () => void = () => {};
    fetchArticle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(article());
        }),
    );
    const first = keepBookmarkArticle(bookmark());
    const deleted = bookmark();
    const checked = bookmark();
    const results = [
      keepBookmarkArticle(deleted),
      keepBookmarkArticle(checked),
    ];
    await vi.advanceTimersByTimeAsync(0);
    const { [deleted.id]: _gone, ...rest } = state.items;
    state.items = {
      ...rest,
      [checked.id]: { ...checked, articleChecked: NOW },
    };
    release();
    await first;
    await expect(Promise.all(results)).resolves.toEqual(['gone', 'gone']);
    expect(fetchArticle).toHaveBeenCalledTimes(1);
  });

  it('does not bring back a copy removed on another device while the fetch was under way', async () => {
    const item = bookmark();
    // The sync delivers the bookmark marked as looked at, mid-fetch.
    fetchArticle.mockImplementation(async () => {
      state.items = {
        ...state.items,
        [item.id]: { ...item, articleChecked: NOW },
      };
      return article();
    });
    await expect(keepBookmarkArticle(item)).resolves.toBe('gone');
    expect(storeArticleText).not.toHaveBeenCalled();
    expect(live(item).articlePath).toBeUndefined();

    // Asking from the card is a decision, and keeps the text all the same.
    await expect(keepBookmarkArticle(live(item), true)).resolves.toBe('saved');
  });

  it('removes a new file again when the bookmark could not be written', async () => {
    const item = bookmark();
    state.updateFails = true;
    await expect(keepBookmarkArticle(item, true)).rejects.toThrow(
      'write refused',
    );
    expect(removeFile).toHaveBeenCalledWith(`files/${item.id}.article.md`);
    expect(get(articleNotes)[item.id].state).toBe('storage');
  });

  it('keeps a file the bookmark came to point at, even when its own write was refused', async () => {
    const item = bookmark();
    const path = `files/${item.id}.article.md`;
    // A sync delivers the pointer while the file is being written.
    storeArticleText.mockImplementation(async () => {
      state.items = {
        ...state.items,
        [item.id]: { ...item, articlePath: path },
      };
      state.updateFails = true;
    });
    await expect(
      storeBookmarkArticle(item, article() as never, true),
    ).rejects.toThrow('write refused');
    expect(removeFile).not.toHaveBeenCalled();
  });

  it('asking from the card is not swallowed by a fetch that was still waiting for the first sync', async () => {
    state.synced = false;
    const item = bookmark();
    // The automatic attempt is under way when the button is pressed.
    const automatic = keepBookmarkArticle(item);
    const asked = keepBookmarkArticle(item, true);
    await expect(automatic).resolves.toBe('unavailable');
    await expect(asked).resolves.toBe('saved');
    expect(fetchArticle).toHaveBeenCalledTimes(1);
  });

  it('waits for the first sync before a fetch nobody asked for, but not when asked', async () => {
    state.synced = false;
    const item = bookmark();
    await expect(keepBookmarkArticle(item)).resolves.toBe('unavailable');
    expect(canFetchArticles).not.toHaveBeenCalled();
    expect(fetchArticle).not.toHaveBeenCalled();

    await expect(keepBookmarkArticle(item, true)).resolves.toBe('saved');
  });

  it('sends nothing when an account connects while the request waited its turn', async () => {
    let release: () => void = () => {};
    fetchArticle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(article());
        }),
    );
    const first = keepBookmarkArticle(bookmark());
    const second = keepBookmarkArticle(bookmark());
    await vi.advanceTimersByTimeAsync(0);
    // Connecting starts a session that has not synced yet.
    state.synced = false;
    release();
    await first;
    await expect(second).resolves.toBe('unavailable');
    expect(fetchArticle).toHaveBeenCalledTimes(1);
  });

  it('leaves a bookmark that already has a copy alone', async () => {
    const item = bookmark({ articlePath: 'files/x.article.md' });
    await expect(keepBookmarkArticle(item)).resolves.toBe('gone');
    expect(fetchArticle).not.toHaveBeenCalled();
  });

  it('stores nothing for a bookmark whose address changed during the fetch', async () => {
    const item = bookmark();
    fetchArticle.mockImplementation(async () => {
      state.items = {
        ...state.items,
        [item.id]: { ...item, url: 'https://example.com/elsewhere' },
      };
      return article();
    });
    await expect(keepBookmarkArticle(item)).resolves.toBe('gone');
    expect(storeArticleText).not.toHaveBeenCalled();
    expect(live(item).articlePath).toBeUndefined();
  });

  it('removes the file again when the bookmark was deleted while it was stored', async () => {
    const item = bookmark();
    storeArticleText.mockImplementation(async () => {
      const { [item.id]: _gone, ...rest } = state.items;
      state.items = rest;
    });
    await expect(keepBookmarkArticle(item)).resolves.toBe('gone');
    expect(removeFile).toHaveBeenCalledWith(`files/${item.id}.article.md`);
  });

  it('says so when the text could not be stored', async () => {
    const item = bookmark();
    storeArticleText.mockRejectedValue(new Error('quota'));
    await expect(keepBookmarkArticle(item, true)).rejects.toThrow('quota');
    expect(get(articleNotes)[item.id].state).toBe('storage');
    expect(live(item).articlePath).toBeUndefined();
  });

  it('runs one attempt per bookmark at a time', async () => {
    const item = bookmark();
    const [first, second] = await Promise.all([
      keepBookmarkArticle(item),
      keepBookmarkArticle(item),
    ]);
    expect([first, second]).toEqual(['saved', 'saved']);
    expect(fetchArticle).toHaveBeenCalledTimes(1);
  });

  it('fetches one article at a time', async () => {
    let inFlight = 0;
    let most = 0;
    fetchArticle.mockImplementation(async () => {
      most = Math.max(most, ++inFlight);
      await Promise.resolve();
      inFlight--;
      return article();
    });
    await Promise.all(
      [bookmark(), bookmark(), bookmark()].map((b) => keepBookmarkArticle(b)),
    );
    expect(fetchArticle).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });
});

describe('storeBookmarkArticle with replace', () => {
  it('tells the store it is overwriting a file that is already there', async () => {
    const item = bookmark();
    state.items = {
      ...state.items,
      [item.id]: { ...item, articlePath: `files/${item.id}.article.md` },
    };
    await storeBookmarkArticle(live(item), article() as never, true);
    expect(storeArticleText).toHaveBeenCalledWith(
      `files/${item.id}.article.md`,
      '# A post\n\nFirst paragraph.',
      true,
    );
  });

  it('keeps the file when a replacement could not be recorded: it is still the copy', async () => {
    const fresh = bookmark();
    const item = { ...fresh, articlePath: `files/${fresh.id}.article.md` };
    state.items = { ...state.items, [item.id]: item };
    state.updateFails = true;
    await expect(
      storeBookmarkArticle(item, article() as never, true),
    ).rejects.toThrow('write refused');
    expect(removeFile).not.toHaveBeenCalled();
  });

  it('overwrites the copy and what is said about it', async () => {
    const item = bookmark({
      articlePath: 'files/old.article.md',
      articleWords: 10,
      articleSavedAt: '2026-01-01T00:00:00.000Z',
      articleArchivedAt: '2024-03-01T09:00:00Z',
      articleArchiveUrl: 'https://web.archive.org/x',
      articlePartial: true,
    });
    await expect(
      storeBookmarkArticle(item, article() as never, true),
    ).resolves.toBe(true);
    expect(live(item)).toMatchObject({
      articlePath: `files/${item.id}.article.md`,
      articleWords: 1830,
      articleSavedAt: NOW,
    });
    // The copy it had under another name is not left behind.
    expect(removeFile).toHaveBeenCalledWith('files/old.article.md');
    expect(live(item)).not.toHaveProperty('articleArchivedAt');
    expect(live(item)).not.toHaveProperty('articleArchiveUrl');
    expect(live(item)).not.toHaveProperty('articlePartial');
  });
});

describe('removeBookmarkArticle', () => {
  it('drops the pointer, then the file, and marks the bookmark as looked at', async () => {
    const item = bookmark({
      articlePath: 'files/a.article.md',
      articleWords: 10,
      articleSavedAt: '2026-01-01T00:00:00.000Z',
      articlePartial: true,
    });
    await expect(removeBookmarkArticle(item)).resolves.toBe(true);
    expect(live(item)).toEqual({
      id: item.id,
      type: 'bookmark',
      title: item.title,
      url: item.url,
      createdAt: item.createdAt,
      articleChecked: NOW,
    });
    expect(removeFile).toHaveBeenCalledWith('files/a.article.md', true);
  });

  it('puts the pointer back when the file could not be deleted, so it can be removed again', async () => {
    const item = bookmark({
      articlePath: 'files/a.article.md',
      articleWords: 10,
      articleSavedAt: '2026-01-01T00:00:00.000Z',
      articlePartial: true,
    });
    removeFile.mockRejectedValueOnce(new Error('Deleting failed: HTTP 503'));
    await expect(removeBookmarkArticle(item)).rejects.toThrow('503');
    // Exactly as it was: the text is still on the server.
    expect(live(item)).toEqual(item);

    await expect(removeBookmarkArticle(live(item))).resolves.toBe(true);
    expect(live(item).articlePath).toBeUndefined();
  });

  it('a save right after a removal waits until the old file is deleted', async () => {
    // The copy is stored where a new one would go: the same path.
    const fresh = bookmark();
    const item = { ...fresh, articlePath: `files/${fresh.id}.article.md` };
    state.items = { ...state.items, [item.id]: item };
    const order: string[] = [];
    let deleted: () => void = () => {};
    removeFile.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          deleted = () => {
            order.push('delete');
            resolve();
          };
        }),
    );
    storeArticleText.mockImplementation(async () => {
      order.push('store');
    });
    const removing = removeBookmarkArticle(item);
    await vi.advanceTimersByTimeAsync(0);
    // The pointer is gone, so the card already offers to save again.
    expect(live(item).articlePath).toBeUndefined();
    const saving = keepBookmarkArticle(live(item), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([]);
    deleted();
    await removing;
    await expect(saving).resolves.toBe('saved');
    expect(order).toEqual(['delete', 'store']);
    expect(removeFile).toHaveBeenCalledWith(item.articlePath, true);
    expect(storeArticleText.mock.calls[0][0]).toBe(item.articlePath);
  });

  it('does nothing for a bookmark without a copy', async () => {
    await expect(removeBookmarkArticle(bookmark())).resolves.toBe(false);
    expect(removeFile).not.toHaveBeenCalled();
  });
});

describe('fillNewBookmark', () => {
  it('fetches the preview first, then the article', async () => {
    const order: string[] = [];
    enrichBookmark.mockImplementation(async () => {
      order.push('preview');
      return 'updated';
    });
    fetchArticle.mockImplementation(async () => {
      order.push('article');
      return article();
    });
    const item = bookmark();
    await fillNewBookmark(item);
    expect(order).toEqual(['preview', 'article']);
    expect(live(item).articlePath).toBeDefined();
  });

  it('keeps the article when the preview failed, and never rejects', async () => {
    enrichBookmark.mockRejectedValue(new Error('metadata server down'));
    const item = bookmark();
    await expect(fillNewBookmark(item)).resolves.toBeUndefined();
    expect(live(item).articlePath).toBeDefined();

    fetchArticle.mockRejectedValue(new Error('article server down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(fillNewBookmark(bookmark())).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it('sends nothing for a capture undone while its preview was fetched', async () => {
    const item = bookmark();
    enrichBookmark.mockImplementation(async () => {
      const { [item.id]: _undone, ...rest } = state.items;
      state.items = rest;
      return 'none';
    });
    await fillNewBookmark(item);
    expect(fetchArticle).not.toHaveBeenCalled();
    // Not even asked what it offers: nothing is waiting any more.
    expect(canFetchArticles).not.toHaveBeenCalled();
  });

  it('can skip the preview', async () => {
    await fillNewBookmark(bookmark(), false);
    expect(enrichBookmark).not.toHaveBeenCalled();
    expect(fetchArticle).toHaveBeenCalledTimes(1);
  });
});

describe('startArticleCatchUp', () => {
  const announce = () => {
    for (const notify of [...state.listeners]) notify();
  };

  it('keeps the article of a recent bookmark that arrived without one', async () => {
    const stop = startArticleCatchUp();
    const shared = bookmark();
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    expect(fetchArticle).toHaveBeenCalledTimes(1);
    expect(live(shared).articlePath).toBe(`files/${shared.id}.article.md`);
  });

  it('leaves alone what has a copy, was looked at, or is older than 30 days', async () => {
    const stop = startArticleCatchUp();
    bookmark({ articlePath: 'files/x.article.md' });
    bookmark({ articleChecked: '2026-12-01T00:00:00.000Z' });
    bookmark({ createdAt: '2026-10-01T00:00:00.000Z' });
    state.items = {
      ...state.items,
      n1: { id: 'n1', type: 'note', title: 'n', body: 'x', createdAt: NOW },
    };
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    expect(fetchArticle).not.toHaveBeenCalled();
  });

  it('tries a bookmark once per session, and leaves new ones to the capture that made them', async () => {
    fetchArticle.mockRejectedValue(
      new ArticleFetchError('timeout', 'article fetch failed (timeout)'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = startArticleCatchUp();
    bookmark();
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetchArticle).toHaveBeenCalledTimes(1);

    // A bookmark this app is already filling in is not fetched twice.
    fetchArticle.mockClear();
    fetchArticle.mockResolvedValue(article());
    const mine = bookmark();
    const filling = fillNewBookmark(mine);
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    await filling;
    stop();
    warn.mockRestore();
    expect(fetchArticle).toHaveBeenCalledTimes(1);
  });

  it('waits for startup to finish, and does nothing while copies are off', async () => {
    state.restoring = true;
    const stop = startArticleCatchUp();
    const waiting = bookmark();
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetchArticle).not.toHaveBeenCalled();

    state.restoring = false;
    state.settings = { saveArticleText: false };
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetchArticle).not.toHaveBeenCalled();

    state.settings = {};
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    expect(live(waiting).articlePath).toBeDefined();
  });

  it('waits for this session to sync: the opt-out may have been set on another device', async () => {
    state.synced = false;
    const stop = startArticleCatchUp();
    const waiting = bookmark();
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    expect(canFetchArticles).not.toHaveBeenCalled();
    expect(fetchArticle).not.toHaveBeenCalled();

    // The sync delivers the switch turned off: still nothing.
    state.synced = true;
    state.settings = { saveArticleText: false };
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetchArticle).not.toHaveBeenCalled();

    state.settings = {};
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    expect(live(waiting).articlePath).toBeDefined();
  });

  it('takes up a link whose request was still waiting when the connection dropped', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    let release: () => void = () => {};
    fetchArticle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(article());
        }),
    );
    const stop = startArticleCatchUp();
    const first = keepBookmarkArticle(bookmark());
    const waiting = bookmark();
    const second = keepBookmarkArticle(waiting);
    await vi.advanceTimersByTimeAsync(0);
    online.mockReturnValue(false);
    release();
    await first;
    await expect(second).resolves.toBe('unavailable');
    expect(fetchArticle).toHaveBeenCalledTimes(1);

    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    online.mockRestore();
    expect(live(waiting).articlePath).toBeDefined();
  });

  it('takes up a link captured while offline once the connection is back', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const stop = startArticleCatchUp();
    const item = bookmark();
    await fillNewBookmark(item, false);
    expect(fetchArticle).not.toHaveBeenCalled();

    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    online.mockRestore();
    expect(live(item).articlePath).toBeDefined();
  });

  it('asks the link preview service nothing while no link is waiting', async () => {
    const stop = startArticleCatchUp();
    bookmark({ articlePath: 'files/x.article.md' });
    bookmark({ createdAt: '2026-10-01T00:00:00.000Z' });
    announce();
    await vi.advanceTimersByTimeAsync(3100);
    stop();
    expect(canFetchArticles).not.toHaveBeenCalled();
  });

  it('stops when told to', async () => {
    const stop = startArticleCatchUp();
    bookmark();
    announce();
    stop();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetchArticle).not.toHaveBeenCalled();
  });
});

describe('saveAllBookmarkArticles', () => {
  it('looks at every bookmark nobody has looked at, whatever its age', async () => {
    const old = bookmark({ createdAt: '2025-01-01T00:00:00.000Z' });
    const listing = bookmark();
    const slow = bookmark();
    bookmark({ articlePath: 'files/x.article.md' });
    bookmark({ articleChecked: '2026-12-01T00:00:00.000Z' });
    expect(
      articleCandidates(state.items as Record<string, InboxItem>),
    ).toHaveLength(3);

    fetchArticle.mockImplementation(async (url: string) => {
      if (url === listing.url) return article({ confidence: 'low' });
      if (url === slow.url) {
        throw new ArticleFetchError(
          'timeout',
          'article fetch failed (timeout)',
        );
      }
      return article();
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const summary = await saveAllBookmarkArticles();
    warn.mockRestore();

    expect(summary).toEqual({ saved: 1, none: 1, failed: 1, total: 3 });
    expect(live(old).articlePath).toBeDefined();
    expect(get(bulkArticleProgress)).toBeNull();
    // Only the one that may pass is still a candidate.
    expect(
      articleCandidates(state.items as Record<string, InboxItem>).map(
        (b) => b.id,
      ),
    ).toEqual([slow.id]);
  });

  it('runs one pass at a time, however fast the button is pressed twice', async () => {
    bookmark();
    const [first, second] = await Promise.all([
      saveAllBookmarkArticles(),
      saveAllBookmarkArticles(),
    ]);
    expect(first).toEqual({ saved: 1, none: 0, failed: 0, total: 1 });
    expect(second).toBeNull();
    expect(fetchArticle).toHaveBeenCalledTimes(1);
    expect(get(bulkArticleProgress)).toBeNull();
  });

  it('does not start when articles cannot be fetched', async () => {
    canFetchArticles.mockResolvedValue(false);
    bookmark();
    await expect(saveAllBookmarkArticles()).resolves.toBeNull();
    expect(fetchArticle).not.toHaveBeenCalled();
    expect(get(bulkArticleProgress)).toBeNull();
  });
});

describe('reading and searching', () => {
  it('drops the title an article copy starts with', () => {
    expect(articleBody('# A post\n\nFirst paragraph.')).toBe(
      'First paragraph.',
    );
    expect(articleBody('First paragraph.\n\n# Later')).toBe(
      'First paragraph.\n\n# Later',
    );
    expect(articleBody('## Section\n\nText')).toBe('## Section\n\nText');
    expect(articleBody('# Only a title')).toBe('');
  });

  it('has words for every failure', () => {
    expect(articleFailureText('origin-refused')).toMatch(/refused/);
    expect(articleFailureText('unknown')).toMatch(/couldn’t be fetched/);
  });

  it("reads saved articles for search: this device's copy first, else from the server", async () => {
    const cached = bookmark({ articlePath: 'files/c.article.md' });
    const remote = bookmark({ articlePath: 'files/r.article.md' });
    const unreadable = bookmark({ articlePath: 'files/u.article.md' });
    cachedArticleText.mockImplementation(
      async (path: string, fetchMissing = false) => {
        if (path === 'files/c.article.md') return 'Café Crème';
        if (path === 'files/r.article.md' && fetchMissing) return 'From afar';
        return null;
      },
    );

    await loadArticleSearchText();
    expect(get(articleSearchText)).toEqual({
      [cached.id]: 'cafe creme',
      [remote.id]: 'from afar',
    });
    expect(cachedArticleText).not.toHaveBeenCalledWith(
      'files/c.article.md',
      true,
    );

    // Nothing is read twice; what could not be read is asked for again.
    cachedArticleText.mockClear();
    await loadArticleSearchText();
    expect(cachedArticleText.mock.calls.map(([path]) => path)).toEqual([
      'files/u.article.md',
      'files/u.article.md',
    ]);
    expect(get(articleSearchText)).not.toHaveProperty(unreadable.id);
  });

  it('reads a replaced copy again and forgets a removed one', async () => {
    const item = bookmark({
      articlePath: 'files/a.article.md',
      articleSavedAt: '2026-12-01T00:00:00.000Z',
    });
    cachedArticleText.mockResolvedValue('first');
    await loadArticleSearchText();
    expect(get(articleSearchText)[item.id]).toBe('first');

    state.items = {
      ...state.items,
      [item.id]: { ...item, articleSavedAt: '2026-12-08T00:00:00.000Z' },
    };
    cachedArticleText.mockResolvedValue('second');
    await loadArticleSearchText();
    expect(get(articleSearchText)[item.id]).toBe('second');

    await removeBookmarkArticle(live(item));
    expect(get(articleSearchText)).not.toHaveProperty(item.id);
  });

  it('does not index text read while the copy was being replaced', async () => {
    const item = bookmark({
      articlePath: 'files/a.article.md',
      articleSavedAt: '2026-12-01T00:00:00.000Z',
    });
    cachedArticleText.mockImplementationOnce(async () => {
      // A replacement lands during the read.
      state.items = {
        ...state.items,
        [item.id]: { ...item, articleSavedAt: '2026-12-08T00:00:00.000Z' },
      };
      return 'the old text';
    });
    await loadArticleSearchText();
    expect(get(articleSearchText)).not.toHaveProperty(item.id);

    cachedArticleText.mockResolvedValue('the new text');
    await loadArticleSearchText();
    expect(get(articleSearchText)[item.id]).toBe('the new text');
  });

  it('makes a copy searchable as soon as it is stored', async () => {
    const item = bookmark();
    await keepBookmarkArticle(item);
    expect(get(articleSearchText)[item.id]).toBe('# a post first paragraph.');
  });
});
