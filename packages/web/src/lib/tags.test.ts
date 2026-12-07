import type { InboxItem } from '@inbox-rs/rs-module';
import { describe, expect, it } from 'vitest';
import {
  cleanTags,
  matchesTagFilter,
  NO_TAG_FILTER,
  normalizeTag,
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

describe('normalizeTag', () => {
  it('lowercases, drops the #, and joins words', () => {
    expect(normalizeTag('#Garden')).toBe('garden');
    expect(normalizeTag('  Needs Parts ')).toBe('needs-parts');
    expect(normalizeTag('q3!')).toBe('q3');
    expect(normalizeTag('#')).toBe('');
  });

  it('keeps letters from other scripts', () => {
    expect(normalizeTag('Zahrada')).toBe('zahrada');
    expect(normalizeTag('Čeština')).toBe('čeština');
  });
});

describe('cleanTags', () => {
  it('drops blanks and repeats', () => {
    expect(cleanTags(['Garden', '#garden', '', 'buy'])).toEqual([
      'garden',
      'buy',
    ]);
  });
});

describe('withTags', () => {
  it('removes the field when no tags are left', () => {
    expect(withTags(item('a', ['x']), [])).not.toHaveProperty('tags');
    expect(withTags(item('a'), ['X', 'y']).tags).toEqual(['x', 'y']);
  });
});

describe('splitTitleTags', () => {
  it('moves #words out of the title', () => {
    expect(splitTitleTags('Prune the apple tree #weekend #Garden')).toEqual({
      title: 'Prune the apple tree',
      tags: ['weekend', 'garden'],
    });
    expect(splitTitleTags('#buy Cabinet handles')).toEqual({
      title: 'Cabinet handles',
      tags: ['buy'],
    });
  });

  it('leaves numbers, C#, URL fragments and headings alone', () => {
    for (const text of [
      'Fix issue #123',
      'Learn C# basics',
      'Read https://example.com/page#section',
      '# Heading',
    ]) {
      expect(splitTitleTags(text)).toEqual({ title: text, tags: [] });
    }
  });

  it('reads every name a tag can have, and an accent typed as a mark', () => {
    expect(splitTitleTags('Task #_work #-later').tags).toEqual([
      '_work',
      '-later',
    ]);
    expect(splitTitleTags('Buy #cafe\u0301 beans')).toEqual({
      title: 'Buy beans',
      tags: ['caf\u00e9'],
    });
  });

  it('leaves a title without tags exactly as typed', () => {
    expect(splitTitleTags('  a  b ').title).toBe('a  b');
  });

  it('keeps a title that is nothing but tags', () => {
    expect(splitTitleTags('#garden')).toEqual({ title: '#garden', tags: [] });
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

  it('forgets tags the list no longer has', () => {
    const filter = { tags: ['garden', 'gone'], untagged: false };
    expect(pruneFilter(filter, items)).toEqual({
      tags: ['garden'],
      untagged: false,
    });
    const same = { tags: ['garden'], untagged: false };
    expect(pruneFilter(same, items)).toBe(same);
  });
});
