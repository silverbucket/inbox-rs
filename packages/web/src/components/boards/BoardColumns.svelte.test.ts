// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/board-actions', () => ({
  addToColumn: vi.fn().mockResolvedValue(undefined),
  moveItemToColumn: vi.fn().mockResolvedValue(undefined),
  updateColumns: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../lib/schedule-sync', () => ({
  setItemCompleted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../lib/toast', () => ({ showToast: vi.fn() }));

import type { Collection, ColumnSet, InboxItem } from '@inbox-rs/rs-module';
import {
  addToColumn,
  moveItemToColumn,
  updateColumns,
} from '../../lib/board-actions';
import { BOARD_UNSORTED } from '../../lib/boards';
import { setItemCompleted } from '../../lib/schedule-sync';
import BoardColumns from './BoardColumns.svelte';

const set: ColumnSet = {
  id: 'pipe',
  name: 'Pipeline',
  createdAt: '',
  columns: [
    { id: BOARD_UNSORTED, name: 'Unsorted', color: '#8a8378' },
    { id: 'idea', name: 'Idea', color: '#7c3aed' },
    { id: 'ship', name: 'Shipped', color: '#0f766e', done: true },
  ],
};
const a = { id: 'a', name: 'Alpha', createdAt: '' } as Collection;
const b = { id: 'b', name: 'Beta', createdAt: '' } as Collection;
const item = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    type: 'note',
    title: id,
    body: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    collectionId: 'a',
    ...extra,
  }) as unknown as InboxItem;

describe('BoardColumns', () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
  });

  function render(items: InboxItem[], extra: Record<string, unknown> = {}) {
    component = mount(BoardColumns, {
      target: host,
      props: {
        set,
        items,
        lookupCollection: (id: string | undefined) =>
          id === 'a' ? a : id === 'b' ? b : null,
        addTargets: [a],
        onselect: vi.fn(),
        ...extra,
      },
    });
    flushSync();
  }

  const column = (name: string) =>
    [...host.querySelectorAll('section')].find(
      (s) => s.querySelector('h3')?.textContent === name,
    ) as HTMLElement;
  const titles = (name: string) =>
    [...column(name).querySelectorAll('li')].map((li) =>
      li.textContent?.includes('idea-note') ? 'idea-note' : li.textContent,
    );

  it('places cards in their columns, completed todos in done', () => {
    render([
      item('idea-note', { boardColumns: { pipe: 'idea' } }),
      item('loose'),
      item('t', { isTodo: true, completed: true }),
    ]);
    expect(column('Idea').querySelectorAll('li')).toHaveLength(1);
    expect(titles('Idea')).toEqual(['idea-note']);
    expect(column('Unsorted').textContent).toContain('loose');
    expect(column('Shipped').textContent).toContain('t');
  });

  it('moves a card with its Move to menu', () => {
    const card = item('loose');
    render([card]);
    const select = column('Unsorted').querySelector(
      'li select',
    ) as HTMLSelectElement;
    select.value = 'idea';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(moveItemToColumn).toHaveBeenCalledWith(card, set, 'idea');
  });

  it('toggles a todo from its checkbox', () => {
    const t = item('t', { isTodo: true, completed: false });
    render([t]);
    (
      host.querySelector('[aria-label="Complete t"]') as HTMLButtonElement
    ).click();
    expect(setItemCompleted).toHaveBeenCalledWith(t, true);
  });

  it('adds a card to a column, asking which collection when several', async () => {
    render([], { addTargets: [a, b] });
    (
      [...column('Idea').querySelectorAll('button')].find(
        (x) => x.getAttribute('aria-label') === 'Add to Idea',
      ) as HTMLButtonElement
    ).click();
    flushSync();
    const input = host.querySelector(
      '[aria-label="New card in Idea"]',
    ) as HTMLInputElement;
    input.value = 'New thing';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const pick = host.querySelector(
      '[aria-label="Collection for the new card"]',
    ) as HTMLSelectElement;
    pick.value = 'b';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    (host.querySelector('form.add-form') as HTMLFormElement).requestSubmit();
    await Promise.resolve();
    expect(addToColumn).toHaveBeenCalledWith(
      'b',
      set,
      'idea',
      'New thing',
      false,
      [],
    );
  });

  function openAdd(name: string) {
    (
      [...column(name).querySelectorAll('button')].find(
        (x) => x.getAttribute('aria-label') === `Add to ${name}`,
      ) as HTMLButtonElement
    ).click();
    flushSync();
    return host.querySelector(
      `[aria-label="New card in ${name}"]`,
    ) as HTMLInputElement;
  }
  const type = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };
  const submit = () =>
    (host.querySelector('form.add-form') as HTMLFormElement).requestSubmit();

  // #364: the field was cleared only once the write settled, wiping a title
  // typed in the meantime, so its Enter added nothing.
  it('keeps a title typed while the previous add is still saving', async () => {
    let finish!: () => void;
    vi.mocked(addToColumn).mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve({} as InboxItem))),
    );
    render([]);
    const input = openAdd('Idea');
    type(input, 'First');
    submit();
    flushSync();
    expect(input.value).toBe('');
    type(input, 'Second');
    finish();
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
    expect(input.value).toBe('Second');
    submit();
    await Promise.resolve();
    expect(addToColumn).toHaveBeenLastCalledWith(
      'a',
      set,
      'idea',
      'Second',
      false,
      [],
    );
  });

  it('gives the title back when the add fails', async () => {
    vi.mocked(addToColumn).mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render([]);
    const input = openAdd('Idea');
    type(input, 'Lost?');
    submit();
    await vi.waitFor(() => {
      flushSync();
      expect(input.value).toBe('Lost?');
    });
  });

  it("does not restore a failed title into another column's form", async () => {
    let fail!: () => void;
    vi.mocked(addToColumn).mockImplementationOnce(
      () =>
        new Promise((_, reject) => (fail = () => reject(new Error('down')))),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render([]);
    type(openAdd('Idea'), 'For Idea');
    submit();
    const other = openAdd('Shipped');
    fail();
    await new Promise((r) => setTimeout(r));
    flushSync();
    expect(other.value).toBe('');
  });

  it('adds a column when allowed', async () => {
    render([], { canAddColumns: true });
    (
      [...host.querySelectorAll('button')].find((x) =>
        /add column/i.test(x.textContent ?? ''),
      ) as HTMLButtonElement
    ).click();
    flushSync();
    const input = host.querySelector(
      '[aria-label="New column name"]',
    ) as HTMLInputElement;
    input.value = 'Review';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    (host.querySelector('.add-column form') as HTMLFormElement).requestSubmit();
    await Promise.resolve();
    const cols = vi.mocked(updateColumns).mock.calls[0][1];
    expect(cols.map((c) => c.name)).toEqual([
      'Unsorted',
      'Idea',
      'Shipped',
      'Review',
    ]);
  });

  describe('tag filter', () => {
    const tagged = () => [
      item('fence', { tags: ['garden'] }),
      item('tiles', { tags: ['kitchen'] }),
      item('prune', {
        tags: ['garden', 'weekend'],
        boardColumns: { pipe: 'idea' },
      }),
      item('plain', { boardColumns: { pipe: 'idea' } }),
    ];
    const chip = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('.chips button')].find((x) =>
        x.textContent?.trim().startsWith(label),
      ) as HTMLButtonElement;
    const cardTitles = (name: string) =>
      [...column(name).querySelectorAll('li .title')].map((x) => x.textContent);
    const count = (name: string) =>
      column(name).querySelector('.count')?.textContent;

    it('offers nothing to filter by on a board without tags', () => {
      render([item('loose')]);
      expect(host.querySelector('[aria-label="Filter by tag"]')).toBeNull();
    });

    it('hides the cards that do not carry the picked tag', () => {
      render(tagged());
      expect(count('Unsorted')).toBe('2');
      chip('#garden').click();
      flushSync();
      expect(cardTitles('Unsorted')).toEqual(['fence']);
      expect(cardTitles('Idea')).toEqual(['prune']);
      expect(count('Unsorted')).toBe('1 of 2');
      expect(count('Idea')).toBe('1 of 2');
      expect(host.querySelector('.status')?.textContent).toContain(
        '2 of 4 cards',
      );
    });

    it('narrows with a second tag and says what each would leave', () => {
      render(tagged());
      chip('#garden').click();
      flushSync();
      expect(chip('#weekend').textContent).toContain('1');
      expect(chip('#kitchen').disabled).toBe(true);
      chip('#weekend').click();
      flushSync();
      expect(cardTitles('Unsorted')).toEqual([]);
      expect(column('Unsorted').textContent).toContain('No cards here match.');
      expect(cardTitles('Idea')).toEqual(['prune']);
    });

    it('filters from a tag on a card, and clears', () => {
      render(tagged());
      (
        [...column('Unsorted').querySelectorAll('button.tag')].find(
          (x) => x.textContent === '#kitchen',
        ) as HTMLButtonElement
      ).click();
      flushSync();
      expect(cardTitles('Unsorted')).toEqual(['tiles']);
      expect(chip('#kitchen').getAttribute('aria-pressed')).toBe('true');
      (
        [...host.querySelectorAll('button')].find(
          (x) => x.textContent === 'Clear filter',
        ) as HTMLButtonElement
      ).click();
      flushSync();
      expect(cardTitles('Unsorted')).toEqual(['fence', 'tiles']);
    });

    it('shows only untagged cards for "No tag"', () => {
      render(tagged());
      chip('No tag').click();
      flushSync();
      expect(cardTitles('Unsorted')).toEqual([]);
      expect(cardTitles('Idea')).toEqual(['plain']);
    });

    it('stops filtering by a tag that has left the board', () => {
      const props = $state({ items: tagged() });
      component = mount(BoardColumns, {
        target: host,
        props: {
          set,
          get items() {
            return props.items;
          },
          lookupCollection: () => a,
          addTargets: [a],
          onselect: vi.fn(),
        },
      });
      flushSync();
      chip('#kitchen').click();
      flushSync();
      expect(cardTitles('Unsorted')).toEqual(['tiles']);
      props.items = props.items.map((i) =>
        i.id === 'tiles' ? item('tiles') : i,
      );
      flushSync();
      expect(cardTitles('Unsorted')).toEqual(['fence', 'tiles']);
      // …and it stays forgotten: the tag coming back must not hide cards
      // again without anyone picking it.
      props.items = props.items.map((i) =>
        i.id === 'tiles' ? item('tiles', { tags: ['kitchen'] }) : i,
      );
      flushSync();
      expect(cardTitles('Unsorted')).toEqual(['fence', 'tiles']);
      expect(chip('#kitchen').getAttribute('aria-pressed')).toBe('false');
    });

    it('gives a card added while filtering the tags it is filtered by', async () => {
      render(tagged());
      chip('#garden').click();
      flushSync();
      type(openAdd('Idea'), 'Compost bin #buy');
      submit();
      await Promise.resolve();
      expect(addToColumn).toHaveBeenLastCalledWith(
        'a',
        set,
        'idea',
        'Compost bin',
        false,
        ['garden', 'buy'],
      );
    });
  });
});
