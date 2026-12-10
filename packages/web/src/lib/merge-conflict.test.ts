import { describe, expect, it } from 'vitest';
import { mergeConflict } from './merge-conflict';

describe('mergeConflict', () => {
  it('merges a setting both devices changed key by key', () => {
    const base = { collectionViews: { a: 'grid' } };
    const local = { collectionViews: { a: 'board' } };
    const remote = { collectionViews: { a: 'grid', b: 'list' } };
    expect(mergeConflict(local, remote, base)).toEqual({
      collectionViews: { a: 'board', b: 'list' },
    });
  });

  it('keeps a setting this device cleared, and leaves the rest as stored', () => {
    const base = { todosView: 'board', expandedCollections: ['c1'] };
    const local = { expandedCollections: ['c1'] };
    const remote = { todosView: 'board', expandedCollections: ['c2'] };
    expect(mergeConflict(local, remote, base)).toEqual({
      expandedCollections: ['c2'],
    });
  });
});
