// @vitest-environment jsdom
import type { InboxItem } from '@inbox-rs/rs-module';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Card rewrites go through `updateItem`, which hands over the stored card.
// `stored` is that store; `storeItem` records what was written.
const { moveItemToCollection, storeItem, updateItem, stored } = vi.hoisted(
  () => {
    const stored = new Map<string, unknown>();
    const storeItem = vi.fn().mockResolvedValue(undefined);
    const updateItem = vi.fn(
      (id: string, update: (current: unknown) => unknown) => {
        const next = update(stored.get(id));
        return Promise.resolve(next ? storeItem(next) : undefined).then(
          () => next,
        );
      },
    );
    return {
      moveItemToCollection: vi.fn().mockResolvedValue(undefined),
      storeItem,
      updateItem,
      stored,
    };
  },
);

vi.mock('../lib/stores', async () => {
  const { writable } = await import('svelte/store');
  return {
    blobLoadFailures: writable(new Set<string>()),
    blobUrls: writable({ 'files/image-1.jpg': 'blob:image-1' }),
    connected: writable(false),
    collections: writable({}),
    groups: writable({}),
    items: writable({}),
    restoring: writable(false),
    userSettings: writable({}),
    deleteItem: vi.fn().mockResolvedValue(undefined),
    moveItemToCollection,
    loadFileBlobUrl: vi.fn(),
    updateItem,
  };
});

import ViewCardModal from './ViewCardModal.svelte';

const item: InboxItem = {
  id: 'note-1',
  type: 'note',
  title: 'Keyboard-accessible actions',
  body: 'Test body',
  createdAt: '2026-08-08T10:00:00.000Z',
};

describe('ViewCardModal actions menu', () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;
  let onclose: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    stored.clear();
    onclose = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
    localStorage.clear();
  });

  function render(renderedItem: InboxItem = item) {
    component = mount(ViewCardModal, {
      target: host,
      props: { item: renderedItem, onclose },
    });
    flushSync();
    return component;
  }

  it('does not close again if navigation removes the card during its Back action', async () => {
    const card = render();
    const back = host.querySelector(
      '[title="Back (Esc)"]',
    ) as HTMLButtonElement;
    back.click();
    await unmount(card);
    component = undefined;

    expect(onclose).not.toHaveBeenCalled();
  });

  it('disables opening the reader while Back is saving', async () => {
    render();
    const back = host.querySelector(
      '[title="Back (Esc)"]',
    ) as HTMLButtonElement;
    const read = host.querySelector(
      '[aria-label="Read full screen"]',
    ) as HTMLButtonElement;
    flushSync(() => back.click());

    expect(read.disabled).toBe(true);
    await vi.waitFor(() => expect(onclose).toHaveBeenCalledOnce());
  });

  it.each([
    true,
    false,
  ])('offers preview reporting only for incomplete metadata: %s', (incomplete) => {
    render({
      id: 'bookmark-report',
      type: 'bookmark',
      url: 'https://example.com/article',
      title: incomplete ? 'https://example.com/article' : 'A useful article',
      description: 'An informative description.',
      createdAt: item.createdAt,
    });
    expect(host.querySelector('.report-preview') !== null).toBe(incomplete);
  });

  it('supports keyboard opening, navigation, and focus restoration', async () => {
    render();
    const trigger = host.querySelector(
      '[aria-label="Card actions"]',
    ) as HTMLButtonElement;
    trigger.focus();

    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    await tick();

    const items = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    const first = items[0];
    const last = items[items.length - 1];
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(first.textContent).toContain('Archive card');
    expect(last.textContent).toContain('Delete card');
    expect(document.activeElement).toBe(first);
    first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
    );
    expect(document.activeElement).toBe(last);
    last.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    expect(document.activeElement).toBe(first);
    first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
    );
    expect(document.activeElement).toBe(last);
    last.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
    );
    expect(document.activeElement).toBe(first);
    first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    flushSync();

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onclose).not.toHaveBeenCalled();
  });

  it('opens the reading view over the card and Escape closes only it', async () => {
    render();
    const trigger = host.querySelector(
      '[aria-label="Read full screen"]',
    ) as HTMLButtonElement;
    trigger.click();
    flushSync();

    const reader = host.querySelector('.reader') as HTMLElement;
    expect(reader.querySelector('.reader-title')?.textContent).toBe(
      'Keyboard-accessible actions',
    );
    expect(reader.textContent).toContain('Test body');
    // The card behind it is out of reach while reading.
    expect((host.querySelector('.overlay') as HTMLElement).inert).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    flushSync();

    expect(host.querySelector('.reader')).toBeNull();
    expect(onclose).not.toHaveBeenCalled();
    expect((host.querySelector('.overlay') as HTMLElement).inert).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('reads the text as typed, before it has been saved', async () => {
    render();
    const title = host.querySelector(
      'textarea[aria-label="Title"]',
    ) as HTMLTextAreaElement;
    title.value = 'Renamed just now';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();

    (
      host.querySelector('[aria-label="Read full screen"]') as HTMLButtonElement
    ).click();
    flushSync();
    expect(host.querySelector('.reader-title')?.textContent).toBe(
      'Renamed just now',
    );
  });

  it('offers no reading view for a card with no text', () => {
    render({ ...item, body: '   ' } as InboxItem);
    expect(host.querySelector('[aria-label="Read full screen"]')).toBeNull();
  });

  it('keeps Shift+Tab on the actions trigger instead of traversing twice', async () => {
    render();
    const trigger = host.querySelector(
      '[aria-label="Card actions"]',
    ) as HTMLButtonElement;
    trigger.click();
    await tick();
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    host.querySelector('[role="menuitem"]')?.dispatchEvent(event);
    flushSync();
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('converts and fetches when an existing note contains only a URL', async () => {
    const url =
      'https://x.com/vivistac/status/2086480928591819162?s=46&t=UTd7gPLSy4yZR518MK49Qg';
    render({
      id: 'legacy-url-note',
      type: 'note',
      title: url.slice(0, 50),
      body: `[${url}](${url})`,
      createdAt: '2026-08-10T13:59:00.000Z',
    });

    expect(host.textContent).toContain('This note contains a link.');
    expect(host.textContent).toContain('Fetch link preview');

    const fetchButton = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Fetch link preview'),
    );
    fetchButton?.click();
    await vi.waitFor(() => {
      expect(storeItem).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'legacy-url-note',
          type: 'bookmark',
          url,
          title: url,
        }),
      );
    });
  });

  it('fetches the link the note holds now, not the one it showed when pressed', async () => {
    // The link was just retyped: the editor's save has reached the store
    // but not yet the copy the modal was handed.
    const before = 'https://example.com/old';
    const now = 'https://example.com/new';
    const note: InboxItem = {
      id: 'retyped-link',
      type: 'note',
      title: before,
      body: before,
      createdAt: '2026-08-10T13:59:00.000Z',
    };
    render(note);
    stored.set(note.id, { ...note, title: now, body: now });

    Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Fetch link preview'))
      ?.click();
    await vi.waitFor(() => {
      expect(storeItem).toHaveBeenCalledWith(
        expect.objectContaining({ id: note.id, type: 'bookmark', url: now }),
      );
    });
  });

  it('leaves a note that no longer holds only a link as it is', async () => {
    const url = 'https://example.com/old';
    const note: InboxItem = {
      id: 'no-longer-a-link',
      type: 'note',
      title: url,
      body: url,
      createdAt: '2026-08-10T13:59:00.000Z',
    };
    render(note);
    stored.set(note.id, { ...note, body: `${url} and some thoughts on it` });

    Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Fetch link preview'))
      ?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(storeItem).not.toHaveBeenCalled();
  });

  it('places primary image content before the shared More details widget', () => {
    render({
      id: 'image-1',
      type: 'image',
      title: 'Image',
      description: 'Context about the image',
      filePath: 'files/image-1.jpg',
      mimeType: 'image/jpeg',
      createdAt: '2026-08-10T13:59:00.000Z',
    });

    const image = host.querySelector('.view-image-link');
    const moreDetails = host.querySelector('details.more-fields');
    expect(image).not.toBeNull();
    expect(moreDetails).not.toBeNull();
    expect(image?.compareDocumentPosition(moreDetails as Node) ?? 0).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('makes a card in a collection a todo without asking where to file it', async () => {
    render({ ...item, collectionId: 'collection-1' });

    const makeTodo = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Make a todo'),
    );
    makeTodo?.click();

    await vi.waitFor(() => {
      expect(moveItemToCollection).toHaveBeenCalledWith(
        'note-1',
        'collection-1',
      );
      expect(storeItem).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'note-1',
          isTodo: true,
          completed: false,
          collectionId: 'collection-1',
        }),
      );
    });
    expect(
      host.querySelector('[role="dialog"][aria-label="Choose collection"]'),
    ).toBeNull();
    expect(onclose).toHaveBeenCalledOnce();
  });

  it('converts the stored card, keeping a change that has not reached the modal yet', async () => {
    // #424: the tag was written a moment ago; the modal still holds the
    // copy from before it.
    render({ ...item, collectionId: 'collection-1' });
    stored.set('note-1', {
      ...item,
      collectionId: 'collection-1',
      tags: ['garden'],
      pinned: true,
    });

    const makeTodo = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Make a todo'),
    );
    makeTodo?.click();

    await vi.waitFor(() => {
      expect(storeItem).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'note-1',
          isTodo: true,
          completed: false,
          tags: ['garden'],
          pinned: true,
        }),
      );
    });
  });
});
