// @vitest-environment jsdom
import type { BookmarkItem, ImageItem, InboxItem } from '@inbox-rs/rs-module';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The editor saves through `updateItem`, which hands it the stored card.
// `stored` is that store; `storeItem` records what was written. An id the
// store doesn't hold is a card the editor must write from its own copy.
const { storeItem, updateItem, stored } = vi.hoisted(() => {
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
  return { storeItem, updateItem, stored };
});

vi.mock('../lib/stores', () => ({ updateItem }));

import {
  cardDraftKey,
  createCardDraft,
  writeCardDraft,
} from '../lib/card-draft';
import Harness from './CardInlineEditor.harness.svelte';
import CardInlineEditor from './CardInlineEditor.svelte';

const item: ImageItem = {
  id: 'image-1',
  type: 'image',
  title: 'Original title',
  description: 'Original description',
  filePath: 'files/image-1.jpg',
  mimeType: 'image/jpeg',
  sourceUrl: 'https://example.com/original.jpg',
  createdAt: '2026-08-01T10:00:00.000Z',
  pinned: true,
};

describe('CardInlineEditor autosave', () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    stored.clear();
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
  });

  function render() {
    component = mount(CardInlineEditor, { target: host, props: { item } });
    flushSync();
  }

  it('writes a recovery draft immediately and syncs after the debounce', async () => {
    render();
    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    title.value = 'Autosaved title';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();

    expect(
      JSON.parse(localStorage.getItem(cardDraftKey(item.id)) ?? '{}').title,
    ).toBe('Autosaved title');
    expect(storeItem).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(storeItem).toHaveBeenCalledWith({
      ...item,
      title: 'Autosaved title',
    });
    expect(localStorage.getItem(cardDraftKey(item.id))).toBeNull();
  });

  it('restores a device-local draft before remote sync completes', () => {
    const draft = createCardDraft(item);
    draft.title = 'Recovered after refresh';
    localStorage.setItem(cardDraftKey(item.id), JSON.stringify(draft));

    render();

    expect(
      (host.querySelector('[aria-label="Title"]') as HTMLInputElement).value,
    ).toBe('Recovered after refresh');
  });

  it('does not write a recovered draft over a field changed on another device', async () => {
    const note: InboxItem = {
      id: 'note-recover',
      type: 'note',
      title: 'Original',
      body: 'Old body',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    const baseline = createCardDraft(note);
    writeCardDraft(
      { ...baseline, title: 'Typed before the tab closed' },
      localStorage,
      baseline,
    );
    const elsewhere = { ...note, body: 'Rewritten on another device' };
    stored.set(note.id, elsewhere);
    component = mount(CardInlineEditor, {
      target: host,
      props: { item: elsewhere },
    });
    flushSync();

    await new Promise((resolve) => setTimeout(resolve, 750));

    expect(storeItem).toHaveBeenCalledWith({
      ...elsewhere,
      title: 'Typed before the tab closed',
      description: undefined,
    });
    expect(localStorage.getItem(cardDraftKey(note.id))).toBeNull();
  });

  it('keeps compact bookmark fields from stretching the preview layout', () => {
    const bookmark: BookmarkItem = {
      id: 'bookmark-layout',
      type: 'bookmark',
      title: 'Example',
      url: 'https://example.com',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    component = mount(CardInlineEditor, {
      target: host,
      props: { item: bookmark },
    });
    flushSync();

    expect(host.querySelector('section.editor')?.classList).toContain(
      'compact',
    );
  });

  it('collapses an empty image description behind More details', () => {
    const imageWithoutDescription: ImageItem = {
      ...item,
      description: undefined,
    };
    component = mount(CardInlineEditor, {
      target: host,
      props: { item: imageWithoutDescription },
    });
    flushSync();

    const moreDetails = host.querySelector('details.more-fields');
    expect(moreDetails).toBeInstanceOf(HTMLDetailsElement);
    expect((moreDetails as HTMLDetailsElement).open).toBe(false);
    expect(host.querySelector('.description-primary')).toBeNull();
    expect(host.querySelector('section.editor')?.classList).toContain(
      'compact',
    );
  });

  it('uses the shared URL and open-link widgets for an image source', () => {
    render();

    const urlInput = host.querySelector(
      'input[type="url"]',
    ) as HTMLInputElement;
    expect(urlInput.value).toBe(item.sourceUrl);
    const openLink = host.querySelector('.source-link');
    expect(openLink?.textContent).toContain('Open link');
    expect(openLink?.getAttribute('href')).toBe(item.sourceUrl);
  });

  it('does not render an open link for an active URI scheme', () => {
    component = mount(CardInlineEditor, {
      target: host,
      props: { item: { ...item, sourceUrl: 'javascript:alert(1)' } },
    });
    flushSync();

    expect(host.querySelector('input[type="url"]')).not.toBeNull();
    expect(host.querySelector('.source-link')).toBeNull();
  });

  it('keeps a merged external update pending when an older save is in flight', async () => {
    let releaseSave: (() => void) | undefined;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    storeItem.mockImplementationOnce(() => saveGate);

    const bookmark: BookmarkItem = {
      id: 'bookmark-1',
      type: 'bookmark',
      title: 'https://example.org',
      url: 'https://example.org',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    const harness = mount(Harness, {
      target: host,
      props: { initial: bookmark },
    });
    flushSync();

    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    title.value = 'My custom title';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();

    const flushPromise = harness.flushEdits();
    const enriched: BookmarkItem = {
      ...bookmark,
      title: 'Example Org',
      description: 'Recovered metadata',
    };
    harness.updateItem(enriched);
    flushSync();

    releaseSave?.();
    await flushPromise;
    await new Promise((resolve) => setTimeout(resolve, 750));

    unmount(harness);

    expect(storeItem).toHaveBeenCalledTimes(2);
    expect(storeItem.mock.calls[1]?.[0]).toMatchObject({
      title: 'My custom title',
      description: 'Recovered metadata',
    });
    expect(localStorage.getItem(cardDraftKey(bookmark.id))).toBeNull();
  });

  it('saves a title typed back to what it was while the change was being written', async () => {
    // The first save (the new title) is still being written when the old
    // title is typed again and the editor goes away. The save on teardown
    // has to write the old title back, not conclude nothing was edited.
    let release = () => {};
    storeItem.mockImplementationOnce(
      (next: ImageItem) =>
        new Promise<void>((resolve) => {
          release = () => {
            stored.set(item.id, next);
            resolve();
          };
        }),
    );
    stored.set(item.id, item);
    vi.useFakeTimers();
    try {
      render();
      const title = host.querySelector(
        '[aria-label="Title"]',
      ) as HTMLInputElement;
      title.value = 'Changed title';
      title.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(700);
      expect(storeItem).toHaveBeenCalledTimes(1);

      title.value = item.title;
      title.dispatchEvent(new InputEvent('input', { bubbles: true }));
      flushSync();
      if (component) unmount(component);
      component = undefined;

      release();
      await vi.advanceTimersByTimeAsync(0);

      expect(storeItem).toHaveBeenCalledTimes(2);
      expect(storeItem.mock.calls[1]?.[0]).toMatchObject({
        title: item.title,
      });
      expect(localStorage.getItem(cardDraftKey(item.id))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a title typed back while its change is saved, when the store shows that change', async () => {
    // The save of the new title is in flight, the old title is typed
    // again, and the store publishes the title being written before the
    // save reports back. That echo must not replace what was just typed.
    const bookmark: BookmarkItem = {
      id: 'bookmark-3',
      type: 'bookmark',
      title: 'First title',
      url: 'https://example.org',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    stored.set(bookmark.id, bookmark);
    let release = () => {};
    storeItem.mockImplementationOnce(
      (next: BookmarkItem) =>
        new Promise<void>((resolve) => {
          release = () => {
            stored.set(bookmark.id, next);
            resolve();
          };
        }),
    );
    const harness = mount(Harness, {
      target: host,
      props: { initial: bookmark },
    });
    flushSync();
    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    const type = (text: string) => {
      title.value = text;
      title.dispatchEvent(new InputEvent('input', { bubbles: true }));
      flushSync();
    };

    type('Changed title');
    const saving = harness.flushEdits();
    type('First title');
    harness.updateItem({ ...bookmark, title: 'Changed title' });
    flushSync();
    expect(title.value).toBe('First title');

    release();
    await saving;
    await harness.flushEdits();
    unmount(harness);

    expect(storeItem).toHaveBeenCalledTimes(2);
    expect(storeItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'First title' }),
    );
  });

  it('does not write a title it took from the store back over a newer one', async () => {
    // The link is being edited. A rename arrives from the store and shows
    // in the editor; by the time the link is saved, the card has been
    // renamed again. The title on screen was never the user's edit.
    const bookmark: BookmarkItem = {
      id: 'bookmark-2',
      type: 'bookmark',
      title: 'First title',
      url: 'https://example.org',
      createdAt: '2026-08-01T10:00:00.000Z',
    };
    const harness = mount(Harness, {
      target: host,
      props: { initial: bookmark },
    });
    flushSync();
    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    const url = host.querySelector('input[type="url"]') as HTMLInputElement;

    url.value = 'https://example.org/edited';
    url.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();

    harness.updateItem({ ...bookmark, title: 'Second title' });
    flushSync();
    expect(title.value).toBe('Second title');

    stored.set(bookmark.id, { ...bookmark, title: 'Third title' });
    await harness.flushEdits();
    unmount(harness);

    expect(storeItem).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'Third title',
        url: 'https://example.org/edited',
      }),
    );
  });

  it('keeps a change another write made to the card while the text save waited', async () => {
    // #424: a tag was added and the card unpinned a moment ago. Those
    // writes are in the store but have not reached the copy the editor was
    // handed. The text save must not put the older copy back over them.
    vi.useFakeTimers();
    try {
      render();
      stored.set(item.id, { ...item, pinned: false, tags: ['garden'] });

      const title = host.querySelector(
        '[aria-label="Title"]',
      ) as HTMLInputElement;
      title.value = 'Edited title';
      title.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(700);

      expect(storeItem).toHaveBeenCalledTimes(1);
      expect(storeItem).toHaveBeenCalledWith({
        ...item,
        title: 'Edited title',
        pinned: false,
        tags: ['garden'],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps text another write changed, where the user typed nothing', async () => {
    // A transcription or a link preview wrote the description while the
    // title was being typed: only the title is the user's to overwrite.
    vi.useFakeTimers();
    try {
      render();
      stored.set(item.id, { ...item, description: 'Filled in meanwhile' });

      const title = host.querySelector(
        '[aria-label="Title"]',
      ) as HTMLInputElement;
      title.value = 'Edited title';
      title.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(700);

      expect(storeItem).toHaveBeenCalledWith({
        ...item,
        title: 'Edited title',
        description: 'Filled in meanwhile',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves a pending edit when torn down before the debounce fires', async () => {
    // A route change (mobile back button, nav tap) closes the card modal
    // without the modal's own flush. The edit must still leave the device.
    render();
    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    title.value = 'Typed then navigated away';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();
    expect(storeItem).not.toHaveBeenCalled();

    unmount(component as ReturnType<typeof mount>);
    component = undefined;

    expect(storeItem).toHaveBeenCalledTimes(1);
    expect(storeItem).toHaveBeenCalledWith({
      ...item,
      title: 'Typed then navigated away',
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(localStorage.getItem(cardDraftKey(item.id))).toBeNull();
  });

  it('does not write a discarded edit back on teardown', () => {
    // After the card is deleted, an edit that never flushed must stay dead.
    let discard: () => void = () => {};
    component = mount(CardInlineEditor, {
      target: host,
      props: {
        item,
        get discard() {
          return discard;
        },
        set discard(next: () => void) {
          discard = next;
        },
      },
    });
    flushSync();
    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    title.value = 'Edited then deleted';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();

    discard();
    unmount(component);
    component = undefined;

    expect(storeItem).not.toHaveBeenCalled();
  });

  it('pushes a pending edit as soon as the page is hidden', () => {
    render();
    const title = host.querySelector(
      '[aria-label="Title"]',
    ) as HTMLInputElement;
    title.value = 'Typed then tab hidden';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flushSync();
    expect(storeItem).not.toHaveBeenCalled();

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
    }

    expect(storeItem).toHaveBeenCalledTimes(1);
    expect(storeItem).toHaveBeenCalledWith({
      ...item,
      title: 'Typed then tab hidden',
    });
  });
});

describe('CardInlineEditor on a read-only calendar entry', () => {
  it('locks the title, since the next sync would overwrite a rename', () => {
    const href = 'https://cal.example.org/work/series.ics';
    localStorage.setItem(
      'inbox-rs:task-sync',
      JSON.stringify({
        'https://cal.example.org/work/': {
          entries: {
            [href]: {
              fp: '',
              remote: {
                id: href,
                type: 'event',
                uid: 'series',
                name: 'Standup',
                attendees: [{ email: 'a@example.org' }],
              },
            },
          },
        },
      }),
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const component = mount(CardInlineEditor, {
      target: host,
      props: { item: { ...item, eventUrl: href, calendarSync: true } },
    });
    try {
      flushSync();
      const title = host.querySelector(
        '[aria-label="Title"]',
      ) as HTMLTextAreaElement;
      expect(title.readOnly).toBe(true);
      expect(title.title).toContain('Has attendees');
    } finally {
      unmount(component);
      host.remove();
      localStorage.clear();
    }
  });

  it('leaves the title editable on an ordinary card', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const component = mount(CardInlineEditor, {
      target: host,
      props: { item },
    });
    try {
      flushSync();
      const title = host.querySelector(
        '[aria-label="Title"]',
      ) as HTMLTextAreaElement;
      expect(title.readOnly).toBe(false);
    } finally {
      unmount(component);
      host.remove();
    }
  });
});
