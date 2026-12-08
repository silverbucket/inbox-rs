import { describe, expect, it, vi } from 'vitest';
import {
  browserTagNameStorage,
  countTagNames,
  loadTagNames,
  refreshTagNames,
  type TagNameCache,
} from './tag-names.js';

/** A stand-in for the two DirectRS reads, over items held in memory. */
function server(
  items: Record<string, { etag: string; tags?: unknown; broken?: boolean }>,
) {
  const getObject = vi.fn(async (path: string) => {
    const item = items[path.replace('items/', '')];
    if (!item) return undefined;
    if (item.broken) throw new Error('Get failed: 500');
    return { tags: item.tags };
  });
  return {
    listFolder: vi.fn(async () =>
      Object.fromEntries(Object.entries(items).map(([id, i]) => [id, i.etag])),
    ),
    getObject: getObject as never,
  };
}

const empty = (): TagNameCache => ({ account: 'me', items: {} });

describe('refreshTagNames', () => {
  it('reads every item the first time and counts the tags', async () => {
    const rs = server({
      a: { etag: '1', tags: ['garden', 'buy'] },
      b: { etag: '1', tags: ['garden'] },
      c: { etag: '1' },
    });
    const cache = await refreshTagNames(rs, empty());
    expect(rs.getObject).toHaveBeenCalledTimes(3);
    expect(countTagNames(cache)).toEqual([
      { tag: 'garden', count: 2 },
      { tag: 'buy', count: 1 },
    ]);
    // An item without tags is remembered too, so it is not read again.
    expect(cache.items.c).toEqual({ etag: '1' });
  });

  it('fetches only what changed, and drops what is gone', async () => {
    const before: TagNameCache = {
      account: 'me',
      items: {
        a: { etag: '1', tags: ['garden'] },
        b: { etag: '1', tags: ['old'] },
        gone: { etag: '1', tags: ['removed'] },
      },
    };
    const rs = server({
      a: { etag: '1', tags: ['garden'] },
      b: { etag: '2', tags: ['new'] },
      c: { etag: '1', tags: ['garden'] },
    });
    const cache = await refreshTagNames(rs, before);
    expect(rs.getObject.mock.calls.map(([path]) => path).sort()).toEqual([
      'items/b',
      'items/c',
    ]);
    expect(countTagNames(cache)).toEqual([
      { tag: 'garden', count: 2 },
      { tag: 'new', count: 1 },
    ]);
  });

  it('asks for nothing but the listing when nothing changed', async () => {
    const before: TagNameCache = {
      account: 'me',
      items: { a: { etag: '1', tags: ['garden'] } },
    };
    const rs = server({ a: { etag: '1', tags: ['garden'] } });
    const save = vi.fn(async () => {});
    expect(await refreshTagNames(rs, before, { save })).toEqual(before);
    expect(rs.getObject).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('saves the removal when the only change is an item that is gone', async () => {
    const before: TagNameCache = {
      account: 'me',
      items: { a: { etag: '1', tags: ['garden'] } },
    };
    const save = vi.fn(async () => {});
    await refreshTagNames(server({}), before, { save });
    expect(save).toHaveBeenCalledWith({ account: 'me', items: {} });
  });

  it('leaves out an item that cannot be read, to try it again next time', async () => {
    const rs = server({
      a: { etag: '1', tags: ['garden'] },
      b: { etag: '1', broken: true },
    });
    const cache = await refreshTagNames(rs, empty());
    expect(Object.keys(cache.items)).toEqual(['a']);
  });

  it('stores names the way the app does, whatever an item holds', async () => {
    const rs = server({
      a: { etag: '1', tags: ['#Garden', 'garden', 7, ''] },
      b: { etag: '1', tags: 'garden' },
    });
    const cache = await refreshTagNames(rs, empty());
    expect(cache.items.a.tags).toEqual(['garden']);
    expect(cache.items.b.tags).toBeUndefined();
  });

  it('saves progress on the way, so an interrupted read is not lost', async () => {
    const items = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`i${i}`, { etag: '1' }]),
    );
    const sizes: number[] = [];
    await refreshTagNames(server(items), empty(), {
      concurrency: 1,
      saveEvery: 4,
      save: async (cache) => {
        sizes.push(Object.keys(cache.items).length);
      },
    });
    expect(sizes).toEqual([4, 8, 10]);
  });

  it('re-reads an item the listing gives no ETag for', async () => {
    const before: TagNameCache = { account: 'me', items: { a: { etag: '' } } };
    const rs = server({ a: { etag: '', tags: ['garden'] } });
    await refreshTagNames(rs, before);
    expect(rs.getObject).toHaveBeenCalledTimes(1);
  });
});

describe('loadTagNames', () => {
  function memory(initial?: unknown) {
    let value = initial;
    return {
      read: async () => value,
      write: async (cache: TagNameCache) => {
        value = cache;
      },
      get value() {
        return value;
      },
    };
  }

  it('offers what is remembered at once, then what the server has now', async () => {
    const storage = memory({
      account: 'me',
      items: { a: { etag: '1', tags: ['garden'] } },
    });
    const rs = server({
      a: { etag: '1', tags: ['garden'] },
      b: { etag: '1', tags: ['buy', 'garden'] },
    });
    const seen: string[][] = [];
    await loadTagNames(rs, 'me', storage, (tags) =>
      seen.push(tags.map((t) => `${t.tag}:${t.count}`)),
    );
    expect(seen[0]).toEqual(['garden:1']);
    expect(seen.at(-1)).toEqual(['garden:2', 'buy:1']);
    expect((storage.value as TagNameCache).items.b.tags).toEqual([
      'buy',
      'garden',
    ]);
  });

  it("starts over when the remembered tags are another account's", async () => {
    const storage = memory({
      account: 'someone-else',
      items: { z: { etag: '1', tags: ['theirs'] } },
    });
    const seen: string[][] = [];
    await loadTagNames(
      server({ a: { etag: '1', tags: ['mine'] } }),
      'me',
      storage,
      (tags) => seen.push(tags.map((t) => t.tag)),
    );
    expect(seen.flat()).not.toContain('theirs');
    expect(seen.at(-1)).toEqual(['mine']);
    expect((storage.value as TagNameCache).account).toBe('me');
  });

  it('keeps what is remembered when the server cannot be reached', async () => {
    const storage = memory({
      account: 'me',
      items: { a: { etag: '1', tags: ['garden'] } },
    });
    const rs = {
      listFolder: vi.fn(async () => {
        throw new Error('offline');
      }),
      getObject: vi.fn() as never,
    };
    const seen: string[][] = [];
    await expect(
      loadTagNames(rs, 'me', storage, (tags) =>
        seen.push(tags.map((t) => t.tag)),
      ),
    ).resolves.toBeUndefined();
    expect(seen).toEqual([['garden']]);
  });

  it('survives a stored value that is not a cache', async () => {
    const seen: string[][] = [];
    await loadTagNames(server({}), 'me', memory('nonsense'), (tags) =>
      seen.push(tags.map((t) => t.tag)),
    );
    expect(seen).toEqual([[]]);
  });
});

describe('browserTagNameStorage', () => {
  it('reads and writes one key of a browser storage area', async () => {
    const held: Record<string, unknown> = {};
    const area = {
      get: async (key: string) => ({ [key]: held[key] }),
      set: async (values: Record<string, unknown>) => {
        Object.assign(held, values);
      },
      remove: async (key: string) => {
        delete held[key];
      },
    };
    const storage = browserTagNameStorage(area);
    expect(await storage.read()).toBeUndefined();
    await storage.write({ account: 'me', items: {} });
    expect(await storage.read()).toEqual({ account: 'me', items: {} });
    expect(Object.keys(held)).toEqual(['inbox-rs-tag-names']);
  });
});
