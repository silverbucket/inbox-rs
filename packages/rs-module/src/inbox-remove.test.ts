import { beforeEach, describe, expect, it, vi } from 'vitest';
import InboxModule from './index.js';
import type { ImageItem, NoteItem } from './types.js';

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
    env.remoteDelete.mockResolvedValueOnce({ statusCode: 404 });

    await expect(env.inbox.remove(image.id, image)).resolves.toBeUndefined();
  });

  it('reports a failed server delete and still removes the card first', async () => {
    env.remoteDelete.mockResolvedValueOnce({ statusCode: 500 });

    await expect(env.inbox.remove(image.id, image)).rejects.toThrow(
      'Deleting files/img-1.jpg failed: HTTP 500',
    );
    expect(env.remove).toHaveBeenCalledWith('items/img-1');
    // The thumbnail is not attempted once the original's delete has failed.
    expect(env.remoteDelete).toHaveBeenCalledTimes(1);
  });

  it('falls back to the cache when offline, where a direct delete is impossible', async () => {
    env = fakeClient(false);

    await env.inbox.remove(image.id, image);

    expect(env.remoteDelete).not.toHaveBeenCalled();
    expect(env.remove.mock.calls.map((c) => c[0])).toEqual([
      'items/img-1',
      'files/img-1.jpg',
      'files/img-1.thumb.jpg',
    ]);
  });

  it('deletes a lone uncached file the same way', async () => {
    await env.inbox.removeFile('files/orphan.png');

    expect(env.remoteDelete).toHaveBeenCalledWith('/inbox/files/orphan.png');
    expect(env.remove).not.toHaveBeenCalled();
  });

  it('does not look for a file on a card that has none', async () => {
    await env.inbox.remove(note.id, note);

    expect(env.remove).toHaveBeenCalledTimes(1);
    expect(env.remove).toHaveBeenCalledWith('items/note-1');
    expect(env.remoteDelete).not.toHaveBeenCalled();
  });
});
