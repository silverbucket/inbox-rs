import type { InboxItem } from '@inbox-rs/rs-module';
import { describe, expect, it } from 'vitest';
import {
  matchesTagFilter,
  NO_TAG_FILTER,
  pruneFilter,
  splitTitleTags,
  suggestTags,
  tagAtCaret,
  tagChoices,
  tagCounts,
  toggleTag,
  toggleUntagged,
  withTags,
} from './tags';

function item(id: string, tags?: string[]): InboxItem {
  return {
    id,
    type: 'note',
    title: id,
    body: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...(tags ? { tags } : {}),
  };
}

describe('withTags', () => {
  it('removes the field when no tags are left', () => {
    expect(withTags(item('a', ['x']), [])).not.toHaveProperty('tags');
    expect(withTags(item('a'), ['X', 'y']).tags).toEqual(['x', 'y']);
  });
});

describe('tagAtCaret', () => {
  it('finds the tag being typed', () => {
    const text = 'Prune #gar';
    expect(tagAtCaret(text, text.length)).toEqual({
      start: 6,
      end: 10,
      fragment: 'gar',
    });
    expect(tagAtCaret('#', 1)).toEqual({ start: 0, end: 1, fragment: '' });
  });

  it('covers the whole word when the caret is inside it', () => {
    expect(tagAtCaret('a #garden b', 5)).toEqual({
      start: 2,
      end: 9,
      fragment: 'ga',
    });
  });

  it('is null away from a tag', () => {
    expect(tagAtCaret('Prune the tree', 5)).toBeNull();
    expect(tagAtCaret('C#', 2)).toBeNull();
    expect(tagAtCaret('#garden ', 8)).toBeNull();
  });
});

describe('tagCounts and suggestTags', () => {
  const items = [
    item('a', ['garden', 'buy']),
    item('b', ['garden']),
    item('c', ['kitchen']),
    item('d'),
  ];

  it('counts each tag, most used first', () => {
    expect(tagCounts(items)).toEqual([
      { tag: 'garden', count: 2 },
      { tag: 'buy', count: 1 },
      { tag: 'kitchen', count: 1 },
    ]);
  });

  it('does not offer a tag a title would not read back', () => {
    const known = [
      { tag: '2026', count: 3 },
      { tag: '_work', count: 1 },
    ];
    expect(suggestTags(known, '').map((s) => s.tag)).toEqual(['_work']);
    expect(splitTitleTags('Plan #_work').tags).toEqual(['_work']);
  });

  it('suggests by prefix and skips tags already there', () => {
    const known = tagCounts(items);
    expect(suggestTags(known, 'G').map((s) => s.tag)).toEqual(['garden']);
    expect(suggestTags(known, '', ['garden']).map((s) => s.tag)).toEqual([
      'buy',
      'kitchen',
    ]);
  });
});

describe('tag filter', () => {
  const items = [
    item('a', ['garden', 'weekend']),
    item('b', ['garden']),
    item('c', ['kitchen', 'weekend']),
    item('d'),
  ];
  const ids = (filter: Parameters<typeof matchesTagFilter>[1]) =>
    items.filter((i) => matchesTagFilter(i, filter)).map((i) => i.id);

  it('shows everything until something is picked', () => {
    expect(ids(NO_TAG_FILTER)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('narrows with each tag added', () => {
    const garden = toggleTag(NO_TAG_FILTER, 'garden');
    expect(ids(garden)).toEqual(['a', 'b']);
    expect(ids(toggleTag(garden, 'weekend'))).toEqual(['a']);
    expect(ids(toggleTag(garden, 'garden'))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('"No tag" stands alone', () => {
    const none = toggleUntagged(toggleTag(NO_TAG_FILTER, 'garden'));
    expect(none).toEqual({ tags: [], untagged: true });
    expect(ids(none)).toEqual(['d']);
    expect(toggleTag(none, 'kitchen')).toEqual({
      tags: ['kitchen'],
      untagged: false,
    });
  });

  it('counts what each further tag would leave', () => {
    const choices = tagChoices(items, toggleTag(NO_TAG_FILTER, 'garden'));
    expect(choices).toEqual([
      { tag: 'garden', on: true, count: 2 },
      { tag: 'weekend', on: false, count: 1 },
      { tag: 'kitchen', on: false, count: 0 },
    ]);
  });

  it('handles multiple active tags, untagged filters, and duplicate item tags', () => {
    const multi = { tags: ['garden', 'weekend'], untagged: false };
    expect(tagChoices(items, multi)).toEqual([
      { tag: 'garden', on: true, count: 1 },
      { tag: 'weekend', on: true, count: 1 },
      { tag: 'kitchen', on: false, count: 0 },
    ]);

    const untagged = { tags: [], untagged: true };
    expect(tagChoices(items, untagged)).toEqual([
      { tag: 'garden', on: false, count: 2 },
      { tag: 'weekend', on: false, count: 2 },
      { tag: 'kitchen', on: false, count: 1 },
    ]);

    const withDupes = [
      item('x', ['garden', 'garden', 'weekend']),
      item('y', ['garden']),
    ];
    expect(
      tagChoices(withDupes, { tags: ['garden'], untagged: false }),
    ).toEqual([
      { tag: 'garden', on: true, count: 2 },
      { tag: 'weekend', on: false, count: 1 },
    ]);
  });

  it('forgets tags the list no longer has', () => {
    const filter = { tags: ['garden', 'gone'], untagged: false };
    expect(pruneFilter(filter, items)).toEqual({
      tags: ['garden'],
      untagged: false,
    });
    const same = { tags: ['garden'], untagged: false };
    expect(pruneFilter(same, items)).toBe(same);
  });

  it('forgets "No tag" once every item has a tag', () => {
    const untagged = { tags: [], untagged: true };
    expect(pruneFilter(untagged, items)).toBe(untagged);
    expect(
      pruneFilter(
        untagged,
        items.filter((i) => i.tags?.length),
      ),
    ).toBe(NO_TAG_FILTER);
  });
});
