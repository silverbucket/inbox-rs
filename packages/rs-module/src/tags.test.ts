import { describe, expect, it } from 'vitest';
import {
  cleanTags,
  completeTagList,
  normalizeTag,
  parseTagList,
  splitTitleTags,
  suggestForTagList,
} from './tags.js';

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

describe('parseTagList', () => {
  it('reads tags separated by spaces or commas, with or without #', () => {
    expect(parseTagList('garden, #Buy  weekend,')).toEqual([
      'garden',
      'buy',
      'weekend',
    ]);
  });

  it('is empty for a blank field, and drops repeats', () => {
    expect(parseTagList('  ')).toEqual([]);
    expect(parseTagList('#a a A')).toEqual(['a']);
  });
});

describe('names in scripts that write vowels as marks', () => {
  // किताब: the vowel signs are combining marks, not letters.
  const book = '\u0915\u093f\u0924\u093e\u092c';

  it('keeps the marks in a tag name', () => {
    expect(normalizeTag(book)).toBe(book);
    expect(parseTagList(`${book}, garden`)).toEqual([book, 'garden']);
  });

  it('reads the whole word as a title tag', () => {
    expect(splitTitleTags(`Read #${book}`)).toEqual({
      title: 'Read',
      tags: [book],
    });
  });
});

describe('suggestForTagList', () => {
  const known = [
    { tag: 'garden', count: 5 },
    { tag: 'buy', count: 3 },
    { tag: 'games', count: 2 },
    { tag: 'weekend', count: 1 },
  ];
  const names = (text: string, limit?: number) =>
    suggestForTagList(text, known, limit).map((t) => t.tag);

  it('offers the most used tags before anything is typed', () => {
    expect(names('')).toEqual(['garden', 'buy', 'games', 'weekend']);
    expect(names('', 2)).toEqual(['garden', 'buy']);
  });

  it('narrows to the tags that start with the name being typed', () => {
    expect(names('ga')).toEqual(['garden', 'games']);
    expect(names('#GA')).toEqual(['garden', 'games']);
    expect(names('buy, we')).toEqual(['weekend']);
  });

  it('does not offer a tag the field already has', () => {
    expect(names('garden ')).toEqual(['buy', 'games', 'weekend']);
    expect(names('#garden, g')).toEqual(['games']);
  });

  it('offers nothing once the name typed is a tag in full', () => {
    expect(names('buy')).toEqual([]);
  });

  it('offers nothing for a name no tag can have', () => {
    expect(names('!!')).toEqual([]);
    expect(names('zz')).toEqual([]);
  });
});

describe('completeTagList', () => {
  it('replaces the name being typed and leaves room for the next', () => {
    expect(completeTagList('ga', 'garden')).toBe('garden ');
    expect(completeTagList('buy, #ga', 'garden')).toBe('buy, garden ');
    expect(completeTagList('buy ', 'garden')).toBe('buy garden ');
    expect(completeTagList('', 'garden')).toBe('garden ');
  });
});
