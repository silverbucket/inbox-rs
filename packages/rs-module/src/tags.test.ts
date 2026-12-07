import { describe, expect, it } from 'vitest';
import {
  cleanTags,
  normalizeTag,
  parseTagList,
  splitTitleTags,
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
