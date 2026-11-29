// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/stores', async () => {
  const { writable } = await import('svelte/store');
  return { items: writable({}), restoring: writable(false) };
});

import NoteReader from './NoteReader.svelte';

const LYRICS = 'First line\nSecond line\n\nChorus line';

/** A browser wake lock that records what it was asked. */
function installWakeLock({ refuse = false } = {}) {
  const locks: Array<{ released: boolean }> = [];
  const request = vi.fn(async () => {
    if (refuse) throw new DOMException('refused', 'NotAllowedError');
    const lock = {
      released: false,
      async release() {
        lock.released = true;
      },
      addEventListener() {},
    };
    locks.push(lock);
    return lock;
  });
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: { request },
  });
  return { request, locks };
}

describe('NoteReader', () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;
  let onclose: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    onclose = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
    localStorage.clear();
    delete (navigator as unknown as Record<string, unknown>).wakeLock;
  });

  function render(props: { title?: string; body?: string } = {}) {
    component = mount(NoteReader, {
      target: host,
      props: { title: 'My Song', body: LYRICS, onclose, ...props },
    });
    flushSync();
  }

  const q = <T extends HTMLElement>(selector: string) =>
    host.querySelector(selector) as T;
  const press = (key: string) =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  const awakeSwitch = () => q<HTMLButtonElement>('[role="switch"]');

  it('shows the title and the text, line breaks kept', async () => {
    render();
    expect(q('.reader-title').textContent).toBe('My Song');
    await vi.waitFor(() =>
      expect(host.querySelectorAll('.reader-prose p')).toHaveLength(2),
    );
    expect(host.querySelectorAll('.reader-prose br')).toHaveLength(1);
    expect(q('.reader-prose').textContent).toContain('Chorus line');
  });

  it('puts focus on the text so scroll keys work at once', () => {
    render();
    expect(document.activeElement).toBe(q('.reader-scroll'));
  });

  it('closes on Escape and on Back', () => {
    render();
    press('Escape');
    expect(onclose).toHaveBeenCalledOnce();

    // A second signal for the same exit (Esc also ends full screen) is one close.
    q<HTMLButtonElement>('.reader-back').click();
    expect(onclose).toHaveBeenCalledOnce();
  });

  it('changes the text size, remembers it, and stops at the ends', () => {
    render();
    const reader = q('.reader');
    const larger = q<HTMLButtonElement>('[aria-label="Larger text"]');
    const smaller = q<HTMLButtonElement>('[aria-label="Smaller text"]');

    larger.click();
    flushSync();
    expect(reader.style.getPropertyValue('--reader-scale')).toBe('1.15');
    expect(localStorage.getItem('inbox-rs:reader-text-scale')).toBe('1.15');

    smaller.click();
    smaller.click();
    flushSync();
    expect(reader.style.getPropertyValue('--reader-scale')).toBe('0.9');

    for (let i = 0; i < 12; i++) smaller.click();
    flushSync();
    expect(reader.style.getPropertyValue('--reader-scale')).toBe('0.7');
    expect(smaller.disabled).toBe(true);
    expect(larger.disabled).toBe(false);
  });

  it('turns the page from the keyboard, wherever focus is', () => {
    render();
    const scroller = q('.reader-scroll');
    Object.defineProperty(scroller, 'clientHeight', { value: 800 });
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy;
    // A tap on a control leaves focus there; a pedal still has to work.
    q<HTMLButtonElement>('[aria-label="Larger text"]').focus();

    press('PageDown');
    press('ArrowRight');
    expect(scrollBy).toHaveBeenCalledTimes(2);
    expect(scrollBy.mock.calls[0][0].top).toBe(680);

    press('PageUp');
    press('ArrowLeft');
    expect(scrollBy.mock.calls[3][0].top).toBe(-680);
  });

  it('opens at the remembered size', () => {
    localStorage.setItem('inbox-rs:reader-text-scale', '1.5');
    render();
    expect(q('.reader').style.getPropertyValue('--reader-scale')).toBe('1.5');
  });

  it('hides the controls on a tap of the text and brings them back', () => {
    render();
    const reader = q('.reader');
    const bar = q('.reader-bar');
    expect(q('.reader-note').textContent).toContain('hide the controls');

    q('.reader-prose').click();
    flushSync();
    expect(reader.classList.contains('controls-hidden')).toBe(true);
    expect(bar.inert).toBe(true);
    // The hint has done its job, for good.
    expect(host.querySelector('.reader-note')).toBeNull();
    expect(localStorage.getItem('inbox-rs:reader-hint-seen')).toBe('1');

    q('.reader-prose').click();
    flushSync();
    expect(reader.classList.contains('controls-hidden')).toBe(false);
    expect(bar.inert).toBe(false);
    expect(host.querySelector('.reader-note')).toBeNull();
  });

  it('takes the hint away by itself, so it never sits on the text', () => {
    vi.useFakeTimers();
    try {
      render();
      expect(host.querySelector('.reader-note')).not.toBeNull();
      vi.advanceTimersByTime(4000);
      flushSync();
      expect(host.querySelector('.reader-note')).toBeNull();
      // Not yet used, so it is offered again next time.
      expect(localStorage.getItem('inbox-rs:reader-hint-seen')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('brings hidden controls back for a keyboard user', () => {
    render();
    q('.reader-prose').click();
    flushSync();
    press('Tab');
    flushSync();
    expect(q('.reader').classList.contains('controls-hidden')).toBe(false);
  });

  it('keeps Tab inside the view, which covers everything else', () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    render();
    const tab = (shiftKey = false) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const text = q('.reader-scroll');
    const lastControl = q<HTMLButtonElement>('[aria-label="Larger text"]');

    // Past the last control it comes back round to the text…
    lastControl.focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(text);
    // …and backwards from the text to the last control.
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(lastControl);
    // In between, Tab is the browser's to handle.
    q<HTMLButtonElement>('.reader-back').focus();
    expect(tab()).toBe(false);
    // Focus that got out some other way is brought back in.
    outside.focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(text);
    outside.remove();
  });

  it('closes on the browser’s Back, and Back is all it takes', async () => {
    render();
    const entries = window.history.length;
    window.history.back();
    await vi.waitFor(() => expect(onclose).toHaveBeenCalledOnce());
    expect(window.history.length).toBe(entries);
  });

  it('takes its history entry away again when closed by its own button', async () => {
    const before = window.history.state;
    render();
    expect(window.history.state).not.toEqual(before);

    q<HTMLButtonElement>('.reader-back').click();
    if (component) unmount(component);
    component = undefined;
    await vi.waitFor(() => expect(window.history.state).toEqual(before));
  });

  it('leaves the controls alone when a link is followed', async () => {
    render({ body: '[a site](https://example.com)' });
    await vi.waitFor(() => expect(q('.reader-prose a')).not.toBeNull());
    q<HTMLAnchorElement>('.reader-prose a').addEventListener('click', (e) =>
      e.preventDefault(),
    );
    q<HTMLAnchorElement>('.reader-prose a').click();
    flushSync();
    expect(q('.reader').classList.contains('controls-hidden')).toBe(false);
  });

  it('offers no screen switch where the browser can’t keep it on', () => {
    render();
    expect(awakeSwitch()).toBeNull();
  });

  it('leaves the screen alone until asked', async () => {
    const { request } = installWakeLock();
    render();
    await Promise.resolve();
    expect(awakeSwitch().getAttribute('aria-checked')).toBe('false');
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps the screen on once asked, and lets go on the way out', async () => {
    const { request, locks } = installWakeLock();
    render();

    awakeSwitch().click();
    await vi.waitFor(() =>
      expect(awakeSwitch().getAttribute('aria-checked')).toBe('true'),
    );
    expect(request).toHaveBeenCalledWith('screen');

    if (component) unmount(component);
    component = undefined;
    expect(locks[0].released).toBe(true);
  });

  it('turns back off from the switch', async () => {
    const { locks } = installWakeLock();
    render();
    awakeSwitch().click();
    await vi.waitFor(() =>
      expect(awakeSwitch().getAttribute('aria-checked')).toBe('true'),
    );

    awakeSwitch().click();
    await vi.waitFor(() => expect(locks[0].released).toBe(true));
    flushSync();
    expect(awakeSwitch().getAttribute('aria-checked')).toBe('false');
  });

  it('never carries the choice over to the next time a note is opened', async () => {
    const { request } = installWakeLock();
    render();
    awakeSwitch().click();
    await vi.waitFor(() =>
      expect(awakeSwitch().getAttribute('aria-checked')).toBe('true'),
    );
    if (component) unmount(component);
    component = undefined;

    render();
    await Promise.resolve();
    expect(awakeSwitch().getAttribute('aria-checked')).toBe('false');
    expect(request).toHaveBeenCalledTimes(1);
    // Nothing about it is written down anywhere.
    expect(
      Object.keys(localStorage).filter((key) => /awake|screen/i.test(key)),
    ).toEqual([]);
  });

  it('says so when the device refuses to keep the screen on', async () => {
    installWakeLock({ refuse: true });
    render();
    awakeSwitch().click();
    await vi.waitFor(() =>
      expect(q('.reader-note[role="status"]').textContent).toContain(
        'won’t keep the screen on',
      ),
    );
    expect(awakeSwitch().getAttribute('aria-checked')).toBe('false');
  });
});
