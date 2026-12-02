import { beforeEach, describe, expect, it, vi } from 'vitest';
import InboxModule from './index.js';
import type { BookmarkItem, ImageItem, NoteItem } from './types.js';

/**
 * The parts of a remotestoragejs private client `remove` actually touches.
 * `getFile(..., false)` is the local-cache read: no `data` means this device
 * has never held the file, which is when a cache `remove` would no-op.
 */
function fakeClient(connected = true) {
  const cached = new Map<string, ArrayBuffer>();
  const remove = vi.fn(async (_path: string) => undefined);
  const remoteDelete = vi.fn(async (_path: string) => ({ statusCode: 200 }));
  const client = {
    declareType: () => undefined,
    getFile: vi.fn(async (path: string, maxAge?: false | number) => {
      expect(maxAge).toBe(false);
      const data = cached.get(path);
      return data === undefined ? { data: undefined } : { data };
    }),
    remove,
    makePath: (path: string) => `/inbox/${path}`,
    storage: {
      remote: {
        connected,
        delete: remoteDelete,
      },
    },
  };
  const inbox = InboxModule.builder(
    client as unknown as Parameters<typeof InboxModule.builder>[0],
  ).exports;
  return { inbox, cached, remove, remoteDelete };
}

const image: ImageItem = {
  id: 'img-1',
  type: 'image',
  title: 'Scan',
  filePath: 'files/img-1.jpg',
  mimeType: 'image/jpeg',
  thumbPath: 'files/img-1.thumb.jpg',
  thumbMimeType: 'image/jpeg',
  createdAt: '2026-11-01T00:00:00.000Z',
};

const note: NoteItem = {
  id: 'note-1',
  type: 'note',
  title: 'Hello',
  body: '',
  createdAt: '2026-11-01T00:00:00.000Z',
};

describe('inbox remove', () => {
  let env: ReturnType<typeof fakeClient>;

  beforeEach(() => {
    env = fakeClient();
  });

  it('deletes an uncached file and thumbnail on the server when the card goes', async () => {
    await env.inbox.remove(image.id, image);

    expect(env.remove).toHaveBeenCalledTimes(1);
    expect(env.remove).toHaveBeenCalledWith('items/img-1');
    expect(env.remoteDelete).toHaveBeenCalledTimes(2);
    expect(env.remoteDelete).toHaveBeenNthCalledWith(
      1,
      '/inbox/files/img-1.jpg',
    );
    expect(env.remoteDelete).toHaveBeenNthCalledWith(
      2,
      '/inbox/files/img-1.thumb.jpg',
    );
  });

  it('deletes a cached file through the cache, which is what sync pushes', async () => {
    env.cached.set(image.filePath as string, new ArrayBuffer(4));
    env.cached.set(image.thumbPath as string, new ArrayBuffer(2));

    await env.inbox.remove(image.id, image);

    expect(env.remoteDelete).not.toHaveBeenCalled();
    expect(env.remove.mock.calls.map((c) => c[0])).toEqual([
      'items/img-1',
      'files/img-1.jpg',
      'files/img-1.thumb.jpg',
    ]);
  });

  it('treats a file the server no longer has as deleted', async () => {
    env.remoteDelete.mockResolvedValueOnce({ statusCode: 404 });

    // Through `removeFile`, which would reject: `remove` logs a failure.
    await expect(
      env.inbox.removeFile('files/orphan.png'),
    ).resolves.toBeUndefined();
  });

  it('removes the card and still tries the thumbnail when the original cannot be deleted', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    env.remoteDelete.mockResolvedValueOnce({ statusCode: 500 });

    await expect(env.inbox.remove(image.id, image)).resolves.toBeUndefined();

    expect(env.remove).toHaveBeenCalledWith('items/img-1');
    expect(env.remoteDelete).toHaveBeenCalledTimes(2);
    expect(env.remoteDelete).toHaveBeenLastCalledWith(
      '/inbox/files/img-1.thumb.jpg',
    );
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][2])).toContain(
      'Deleting files/img-1.jpg failed: HTTP 500',
    );
    logged.mockRestore();
  });

  it('removes the card when the network is down, where `connected` stays true', async () => {
    // `remote.connected` means an account is configured, not that the server
    // can be reached: offline, the direct delete is attempted and rejects.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    env.remoteDelete.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(env.inbox.remove(image.id, image)).resolves.toBeUndefined();

    expect(env.remove.mock.calls.map((c) => c[0])).toEqual(['items/img-1']);
    expect(env.remoteDelete).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  it('falls back to the cache with no account connected, where there is no server to ask', async () => {
    env = fakeClient(false);

    await env.inbox.remove(image.id, image);

    expect(env.remoteDelete).not.toHaveBeenCalled();
    expect(env.remove.mock.calls.map((c) => c[0])).toEqual([
      'items/img-1',
      'files/img-1.jpg',
      'files/img-1.thumb.jpg',
    ]);
  });

  it("deletes a bookmark's article copy along with its image copy", async () => {
    const bookmark: BookmarkItem = {
      id: 'bm-1',
      type: 'bookmark',
      title: 'A post',
      url: 'https://example.com/a-post',
      filePath: 'files/bm-1.jpg',
      mimeType: 'image/jpeg',
      articlePath: 'files/bm-1.article.md',
      createdAt: '2026-11-01T00:00:00.000Z',
    };

    await env.inbox.remove(bookmark.id, bookmark);

    expect(env.remove).toHaveBeenCalledWith('items/bm-1');
    expect(env.remoteDelete.mock.calls.map((c) => c[0])).toEqual([
      '/inbox/files/bm-1.jpg',
      '/inbox/files/bm-1.article.md',
    ]);
  });

  it('deletes a lone uncached file the same way', async () => {
    await env.inbox.removeFile('files/orphan.png');

    expect(env.remoteDelete).toHaveBeenCalledWith('/inbox/files/orphan.png');
    expect(env.remove).not.toHaveBeenCalled();
  });

  it('reports a lone file that could not be deleted', async () => {
    env.remoteDelete.mockResolvedValueOnce({ statusCode: 500 });

    await expect(env.inbox.removeFile('files/orphan.png')).rejects.toThrow(
      'Deleting files/orphan.png failed: HTTP 500',
    );
  });

  it('does not look for a file on a card that has none', async () => {
    await env.inbox.remove(note.id, note);

    expect(env.remove).toHaveBeenCalledTimes(1);
    expect(env.remove).toHaveBeenCalledWith('items/note-1');
    expect(env.remoteDelete).not.toHaveBeenCalled();
  });
});
