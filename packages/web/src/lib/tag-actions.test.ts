import type { InboxItem } from '@inbox-rs/rs-module';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./stores', async () => {
  const { writable, get } = await import('svelte/store');
  const items = writable<Record<string, InboxItem>>({});
  // Like the real one: each update runs later, in turn, and reads the item
  // as it is then. A caller that read the tags before queueing would fail.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    items,
    updateItem: vi.fn(
      (
        id: string,
        update: (current: InboxItem | undefined) => InboxItem | null,
      ) => {
        const run = queue.then(() => {
          const next = update(get(items)[id]);
          if (next) items.set({ ...get(items), [id]: next });
          return next;
        });
        queue = run;
        return run;
      },
    ),
  };
});

import * as stores from './stores';
import { allTags, changeItemTags, deleteTag, renameTag } from './tag-actions';

const note = (id: string, tags?: string[]) =>
  ({
    id,
    type: 'note',
    title: id,
    body: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...(tags ? { tags } : {}),
  }) as InboxItem;
const tagsOf = (id: string) => get(stores.items)[id].tags;

beforeEach(() => {
  vi.clearAllMocks();
  stores.items.set({
    a: note('a', ['garden', 'buy']),
    b: note('b', ['kitchen', 'garden']),
    c: note('c', ['kitchen']),
    d: note('d'),
  });
});

describe('changeItemTags', () => {
  it('stores clean tags and skips a write that changes nothing', async () => {
    await changeItemTags('d', () => ['Garden', '#garden', 'buy']);
    expect(tagsOf('d')).toEqual(['garden', 'buy']);
    expect(await changeItemTags('d', (tags) => tags)).toBeNull();
  });

  it('drops the field when the last tag goes', async () => {
    await changeItemTags('c', () => []);
    expect(get(stores.items).c).not.toHaveProperty('tags');
  });

  it('builds each edit on the stored tags, so quick edits all land', async () => {
    // Both start before either has written, as two fast keystrokes do.
    await Promise.all([
      changeItemTags('d', (tags) => [...tags, 'urgent']),
      changeItemTags('d', (tags) => [...tags, 'kitchen']),
    ]);
    expect(tagsOf('d')).toEqual(['urgent', 'kitchen']);
  });
});

describe('renameTag', () => {
  it('rewrites every card that carries the tag, in place', async () => {
    expect(await renameTag('garden', 'Yard')).toBe(2);
    expect(tagsOf('a')).toEqual(['yard', 'buy']);
    expect(tagsOf('b')).toEqual(['kitchen', 'yard']);
    expect(tagsOf('c')).toEqual(['kitchen']);
  });

  it('merges into a tag that already exists', async () => {
    expect(await renameTag('garden', 'kitchen')).toBe(2);
    expect(tagsOf('a')).toEqual(['kitchen', 'buy']);
    expect(tagsOf('b')).toEqual(['kitchen']);
    expect(get(allTags)).toEqual([
      { tag: 'kitchen', count: 3 },
      { tag: 'buy', count: 1 },
    ]);
  });

  it('does nothing for a blank or unchanged name', async () => {
    expect(await renameTag('garden', '  ')).toBe(0);
    expect(await renameTag('garden', '#Garden')).toBe(0);
    expect(stores.updateItem).not.toHaveBeenCalled();
  });
});

describe('deleteTag', () => {
  it('takes the tag off its cards and leaves the cards', async () => {
    expect(await deleteTag('kitchen')).toBe(2);
    expect(tagsOf('b')).toEqual(['garden']);
    expect(get(stores.items).c).not.toHaveProperty('tags');
    expect(Object.keys(get(stores.items))).toHaveLength(4);
  });
});
