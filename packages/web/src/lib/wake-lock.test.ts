import { describe, expect, it, vi } from 'vitest';
import { createScreenWakeLock, wakeLockSupported } from './wake-lock';

/** A stand-in for the browser's wake lock and the page's visibility. */
function fakeEnv({ refuse = false } = {}) {
  const listeners = new Set<() => void>();
  const locks: Array<{
    released: boolean;
    release: () => Promise<void>;
    systemRelease: () => void;
  }> = [];
  const state = { visibility: 'visible' as DocumentVisibilityState, refuse };

  const request = vi.fn(async () => {
    if (state.refuse) throw new DOMException('refused', 'NotAllowedError');
    const onRelease = new Set<() => void>();
    const lock = {
      released: false,
      async release() {
        lock.systemRelease();
      },
      systemRelease() {
        if (lock.released) return;
        lock.released = true;
        for (const fn of onRelease) fn();
      },
      addEventListener: (_: string, fn: () => void) => onRelease.add(fn),
    };
    locks.push(lock);
    return lock as unknown as WakeLockSentinel;
  });

  return {
    state,
    locks,
    request,
    /** Background or foreground the page, as the browser would. */
    setVisibility(next: DocumentVisibilityState) {
      state.visibility = next;
      if (next === 'hidden') for (const lock of locks) lock.systemRelease();
      for (const fn of listeners) fn();
    },
    env: {
      navigator: { wakeLock: { request } } as unknown as Navigator,
      document: {
        get visibilityState() {
          return state.visibility;
        },
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) =>
          listeners.delete(fn),
      } as unknown as Document,
    },
  };
}

describe('wakeLockSupported', () => {
  it('follows the browser', () => {
    expect(wakeLockSupported({ wakeLock: {} })).toBe(true);
    expect(wakeLockSupported({})).toBe(false);
    expect(wakeLockSupported(undefined)).toBe(false);
  });
});

describe('createScreenWakeLock', () => {
  it('holds the screen on, and lets it go when turned off', async () => {
    const fake = fakeEnv();
    const lock = createScreenWakeLock(() => {}, fake.env);

    expect(await lock.set(true)).toBe(true);
    expect(fake.request).toHaveBeenCalledWith('screen');
    expect(fake.locks[0].released).toBe(false);

    expect(await lock.set(false)).toBe(false);
    expect(fake.locks[0].released).toBe(true);
  });

  it('reports a refusal instead of pretending', async () => {
    const fake = fakeEnv({ refuse: true });
    const lock = createScreenWakeLock(() => {}, fake.env);
    expect(await lock.set(true)).toBe(false);
  });

  it('reports false where the browser has no wake lock', async () => {
    const fake = fakeEnv();
    const lock = createScreenWakeLock(() => {}, {
      ...fake.env,
      navigator: {} as Navigator,
    });
    expect(await lock.set(true)).toBe(false);
  });

  it('takes the lock back when the page returns from the background', async () => {
    const fake = fakeEnv();
    const onlost = vi.fn();
    const lock = createScreenWakeLock(onlost, fake.env);
    await lock.set(true);

    fake.setVisibility('hidden');
    expect(fake.locks[0].released).toBe(true);
    fake.setVisibility('visible');
    await vi.waitFor(() => expect(fake.locks).toHaveLength(2));

    expect(fake.locks[1].released).toBe(false);
    // Losing it to the background isn't a loss worth reporting.
    expect(onlost).not.toHaveBeenCalled();
  });

  it('stays off after being turned off in the background', async () => {
    const fake = fakeEnv();
    const lock = createScreenWakeLock(() => {}, fake.env);
    await lock.set(true);
    fake.setVisibility('hidden');
    await lock.set(false);
    fake.setVisibility('visible');
    await Promise.resolve();
    expect(fake.request).toHaveBeenCalledTimes(1);
  });

  it('says so when the system revokes the lock on screen', async () => {
    const fake = fakeEnv();
    const onlost = vi.fn();
    const lock = createScreenWakeLock(onlost, fake.env);
    await lock.set(true);

    fake.locks[0].systemRelease();
    expect(onlost).toHaveBeenCalledOnce();

    // And it doesn't quietly come back on the next visibility change.
    fake.setVisibility('hidden');
    fake.setVisibility('visible');
    await Promise.resolve();
    expect(fake.request).toHaveBeenCalledTimes(1);
    lock.destroy();
  });

  it('says so when the lock can’t be taken back after the background', async () => {
    const fake = fakeEnv();
    const onlost = vi.fn();
    const lock = createScreenWakeLock(onlost, fake.env);
    await lock.set(true);

    fake.setVisibility('hidden');
    fake.state.refuse = true;
    fake.setVisibility('visible');
    await vi.waitFor(() => expect(onlost).toHaveBeenCalledOnce());
    lock.destroy();
  });

  it('keeps trying when the page is hidden again before the lock comes back', async () => {
    const fake = fakeEnv();
    const onlost = vi.fn();
    const lock = createScreenWakeLock(onlost, fake.env);
    await lock.set(true);

    // Back for an instant, then away again: the browser rejects the request.
    fake.setVisibility('hidden');
    fake.state.refuse = true;
    fake.setVisibility('visible');
    fake.setVisibility('hidden');
    expect(fake.request).toHaveBeenCalledTimes(2);
    // Let the rejected request settle completely before judging it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onlost).not.toHaveBeenCalled();

    fake.state.refuse = false;
    fake.setVisibility('visible');
    await vi.waitFor(() => expect(fake.locks).toHaveLength(2));
    expect(fake.locks[1].released).toBe(false);
    lock.destroy();
  });

  it('asks once when turned on twice in a row', async () => {
    const fake = fakeEnv();
    const lock = createScreenWakeLock(() => {}, fake.env);
    const [a, b] = await Promise.all([lock.set(true), lock.set(true)]);
    expect([a, b]).toEqual([true, true]);
    expect(fake.request).toHaveBeenCalledTimes(1);
  });

  it('drops a lock that arrives after it was turned off', async () => {
    const fake = fakeEnv();
    const lock = createScreenWakeLock(() => {}, fake.env);
    const turningOn = lock.set(true);
    await lock.set(false);
    expect(await turningOn).toBe(false);
    expect(fake.locks[0].released).toBe(true);
  });

  it('releases and stops listening when destroyed', async () => {
    const fake = fakeEnv();
    const lock = createScreenWakeLock(() => {}, fake.env);
    await lock.set(true);
    lock.destroy();
    expect(fake.locks[0].released).toBe(true);

    fake.setVisibility('hidden');
    fake.setVisibility('visible');
    await Promise.resolve();
    expect(fake.request).toHaveBeenCalledTimes(1);
  });
});
