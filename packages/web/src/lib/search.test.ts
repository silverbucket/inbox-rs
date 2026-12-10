import type { Collection, InboxItem } from '@inbox-rs/rs-module';
import { describe, expect, it } from 'vitest';
import {
  isTodoLike,
  normalize,
  parseQuery,
  scoreFields,
  searchFields,
  searchItems,
  searchItemsWithTerms,
} from './search';

function note(
  id: string,
  title: string,
  body = '',
  extra: Partial<InboxItem> = {},
): InboxItem {
  return {
    id,
    type: 'note',
    title,
    body,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  } as InboxItem;
}

describe('normalize', () => {
  it('lowercases and strips accents', () => {
    expect(normalize('Café Ünïcode')).toBe('cafe unicode');
  });

  it('collapses whitespace runs including newlines', () => {
    expect(normalize('foo \n  bar\tbaz')).toBe('foo bar baz');
  });
});

describe('parseQuery', () => {
  it('splits on whitespace and normalizes', () => {
    expect(parseQuery('  Foo   BAR ')).toEqual(['foo', 'bar']);
  });

  it('keeps quoted phrases as one term', () => {
    expect(parseQuery('"read later" tonight')).toEqual([
      'read later',
      'tonight',
    ]);
  });

  it('drops an unbalanced quote but keeps its words', () => {
    expect(parseQuery('"abc def')).toEqual(['abc', 'def']);
    expect(parseQuery('abc"')).toEqual(['abc']);
  });

  it('ignores empty quotes and blank input', () => {
    expect(parseQuery('""')).toEqual([]);
    expect(parseQuery('   ')).toEqual([]);
    expect(parseQuery('')).toEqual([]);
  });
});

describe('searchFields', () => {
  it('folds in the optional per-type fields that exist', () => {
    const bookmark: InboxItem = {
      id: 'b',
      type: 'bookmark',
      title: 'A Post',
      description: 'Desc',
      url: 'https://Example.com/Post',
      siteName: 'Example',
      body: 'excerpt',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const fields = searchFields(bookmark);
    expect(fields.title).toBe('a post');
    expect(fields.text).toEqual(['desc', 'excerpt', 'example']);
    expect(fields.url).toEqual(['https://example.com/post']);
  });

  it('includes the collection name and email sender', () => {
    const email: InboxItem = {
      id: 'e',
      type: 'email',
      title: 'Re: invoice',
      body: 'see attached',
      from: 'Ann <ann@example.org>',
      notes: 'pay by friday',
      collectionId: 'c1',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const collection: Collection = {
      id: 'c1',
      name: 'Finance',
      itemIds: ['e'],
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    expect(searchFields(email, collection).text).toEqual([
      'see attached',
      'pay by friday',
      'ann <ann@example.org>',
      'finance',
    ]);
  });

  it('tolerates a missing title', () => {
    const item = {
      ...note('x', 'y'),
      title: undefined,
    } as unknown as InboxItem;
    expect(searchFields(item).title).toBe('');
  });
});

describe('scoreFields', () => {
  it('requires every term to match', () => {
    const fields = searchFields(note('a', 'Groceries', 'milk and eggs'));
    expect(scoreFields(fields, ['milk'])).toBeGreaterThan(0);
    expect(scoreFields(fields, ['milk', 'bread'])).toBe(0);
  });

  it('ranks title over body over url', () => {
    const terms = ['rust'];
    const inTitle = searchFields(note('a', 'Learning rust'));
    const inBody = searchFields(note('b', 'Languages', 'rust and go'));
    const inUrl = searchFields({
      id: 'c',
      type: 'bookmark',
      title: 'Homepage',
      url: 'https://rust-lang.org',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const t = scoreFields(inTitle, terms);
    const b = scoreFields(inBody, terms);
    const u = scoreFields(inUrl, terms);
    expect(t).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(u);
    expect(u).toBeGreaterThan(0);
  });

  it('prefers a title match at a word start', () => {
    const terms = ['art'];
    const wordStart = scoreFields(searchFields(note('a', 'Modern art')), terms);
    const midWord = scoreFields(searchFields(note('b', 'Startup')), terms);
    expect(wordStart).toBeGreaterThan(midWord);
    expect(midWord).toBeGreaterThan(0);
  });
});

describe('searchItems', () => {
  const items: InboxItem[] = [
    note('old', 'Rust book notes', 'ownership', {
      createdAt: '2025-06-01T00:00:00.000Z',
    }),
    note('new', 'Rust talk', 'borrow checker', {
      createdAt: '2026-03-01T00:00:00.000Z',
    }),
    note('body', 'Conference', 'a talk about rust'),
    note('miss', 'Gardening', 'tomatoes'),
    {
      id: 'todo',
      type: 'todo',
      title: 'Finish rust chapter',
      completed: true,
      createdAt: '2026-02-01T00:00:00.000Z',
    },
  ];

  it('finds a card by its tag, with or without the #', () => {
    const tagged = [
      note('t', 'Prune the apple tree', '', { tags: ['garden'] }),
      note('n', 'Garden centre opening hours'),
    ];
    const ids = (q: string) => searchItems(tagged, q).map((r) => r.item.id);
    expect(ids('#garden')).toEqual(['t']);
    expect(ids('garden').sort()).toEqual(['n', 't']);
    expect(ids('#garden prune')).toEqual(['t']);
  });

  it('returns nothing for an empty query', () => {
    expect(searchItems(items, '')).toEqual([]);
    expect(searchItems(items, '  ')).toEqual([]);
    expect(searchItemsWithTerms(items, [])).toEqual([]);
  });

  it('gives the same results for pre-parsed terms', () => {
    expect(searchItemsWithTerms(items, parseQuery('rust talk'))).toEqual(
      searchItems(items, 'rust talk'),
    );
  });

  it('matches across title and body, excluding non-matches', () => {
    const ids = searchItems(items, 'rust').map((r) => r.item.id);
    expect(ids).toContain('old');
    expect(ids).toContain('new');
    expect(ids).toContain('body');
    expect(ids).toContain('todo');
    expect(ids).not.toContain('miss');
  });

  it('sorts by score then newest first', () => {
    const ids = searchItems(items, 'rust').map((r) => r.item.id);
    // Three title matches share a score; newest of those first. The
    // body-only match trails.
    expect(ids).toEqual(['new', 'todo', 'old', 'body']);
  });

  it('is accent- and case-insensitive both ways', () => {
    const accented = [note('a', 'Café list'), note('b', 'cafe list')];
    expect(searchItems(accented, 'CAFÉ').map((r) => r.item.id)).toEqual([
      'a',
      'b',
    ]);
    expect(searchItems(accented, 'cafe')).toHaveLength(2);
  });

  it('matches quoted phrases verbatim and across line breaks', () => {
    const phrased = [
      note('hit', 'x', 'read\nlater tonight'),
      note('scattered', 'later', 'read something'),
    ];
    expect(searchItems(phrased, '"read later"').map((r) => r.item.id)).toEqual([
      'hit',
    ]);
    expect(searchItems(phrased, 'read later')).toHaveLength(2);
  });

  it('finds items by the name of their collection', () => {
    const filed = [note('f', 'Untitled', '', { collectionId: 'c1' })];
    const collections: Record<string, Collection> = {
      c1: {
        id: 'c1',
        name: 'Reading list',
        itemIds: ['f'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    expect(searchItems(filed, 'reading', collections)).toHaveLength(1);
    expect(searchItems(filed, 'reading')).toHaveLength(0);
  });
});

describe('saved article text', () => {
  const bookmark = (id: string, title: string): InboxItem => ({
    id,
    type: 'bookmark',
    title,
    // Nothing in the address a query below could match.
    url: `https://example.com/p/${id.length}`,
    createdAt: '2026-03-01T00:00:00.000Z',
  });
  const items = [
    bookmark('ferry', 'The slow way across'),
    bookmark('skipper', 'Interview with a skipper'),
    bookmark('other', 'Gardening'),
  ];
  // As article-copy.ts holds it: normalized, by item id.
  const articles = {
    ferry: 'the ferry leaves at seven, says the skipper',
    other: 'tomatoes',
  };

  it('finds a card by a word that only its saved article has, and says so', () => {
    const results = searchItemsWithTerms(items, ['ferry'], {}, articles);
    expect(results).toEqual([{ item: items[0], score: 1, inArticle: true }]);
  });

  it('ranks a card that is about the term above one whose article mentions it', () => {
    const results = searchItemsWithTerms(items, ['skipper'], {}, articles);
    expect(results.map((r) => r.item.id)).toEqual(['skipper', 'ferry']);
    expect(results[0].inArticle).toBeUndefined();
    expect(results[1].inArticle).toBe(true);
  });

  it('does not credit the article when the card matches on its own', () => {
    const [result] = searchItemsWithTerms(items, ['slow'], {}, articles);
    expect(result.item.id).toBe('ferry');
    expect(result.inArticle).toBeUndefined();
  });

  it('lets one term match the card and another the article', () => {
    const results = searchItemsWithTerms(
      items,
      ['slow', 'seven'],
      {},
      articles,
    );
    expect(results.map((r) => r.item.id)).toEqual(['ferry']);
    expect(results[0].inArticle).toBe(true);
  });

  it('searches without article text exactly as before', () => {
    expect(searchItemsWithTerms(items, ['ferry'])).toEqual([]);
  });

  it('produces identical scores and inArticle flags across card+article combinations', () => {
    const cases: Array<readonly string[]> = [
      ['slow'],
      ['ferry'],
      ['skipper'],
      ['slow', 'seven'],
      ['slow', 'across'],
      ['slow', 'skipper'],
      ['ferry', 'skipper', 'missing'],
    ];
    for (const terms of cases) {
      const results = searchItemsWithTerms(items, terms, {}, articles);
      for (const result of results) {
        const fields = searchFields(
          result.item,
          undefined,
          articles[result.item.id],
        );
        const expectedScore = scoreFields(fields, terms);
        const expectedInArticle =
          !!fields.article &&
          scoreFields({ ...fields, article: undefined }, terms) === 0;
        expect(result.score).toBe(expectedScore);
        expect(!!result.inArticle).toBe(expectedInArticle);
      }
    }
  });

  it('refreshes cached card fields when a collection is renamed', () => {
    const filed = [note('f', 'Untitled', '', { collectionId: 'c1' })];
    const colA: Record<string, Collection> = {
      c1: {
        id: 'c1',
        name: 'Alpha',
        itemIds: ['f'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const colB: Record<string, Collection> = {
      c1: {
        id: 'c1',
        name: 'Beta',
        itemIds: ['f'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    expect(searchItems(filed, 'alpha', colA)).toHaveLength(1);
    expect(searchItems(filed, 'alpha', colB)).toHaveLength(0);
    expect(searchItems(filed, 'beta', colB)).toHaveLength(1);
  });
});

describe('isTodoLike', () => {
  it('covers both todo types and flagged references', () => {
    expect(isTodoLike(note('a', 'x'))).toBe(false);
    expect(isTodoLike(note('b', 'x', '', { isTodo: true }))).toBe(true);
    expect(
      isTodoLike({
        id: 't',
        type: 'todo',
        title: 'x',
        completed: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toBe(true);
  });
});
