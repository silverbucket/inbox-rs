/**
 * Keep the screen on while a hands-free view is up (the reading view: lyrics
 * on a music stand, a recipe on the counter).
 *
 * Wraps the Screen Wake Lock API, which has two habits a caller shouldn't
 * have to know about: the browser drops the lock whenever the page is hidden
 * (so it must be asked for again on return), and it may refuse or revoke one
 * at any time — battery saver is the usual reason.
 */

interface WakeLockEnv {
  navigator: Pick<Navigator, 'wakeLock'> | undefined;
  document: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  >;
}

export function wakeLockSupported(
  nav: object | undefined = globalThis.navigator,
): boolean {
  return !!nav && 'wakeLock' in nav;
}

export interface ScreenWakeLock {
  /**
   * Turn the lock on or off. Resolves to whether the screen is now being
   * kept on — false when turned off, unsupported, or refused.
   */
  set(on: boolean): Promise<boolean>;
  /** Release the lock and stop listening. */
  destroy(): void;
}

/**
 * @param onlost Called when a lock that was wanted is gone for good while the
 *   page is still on screen: the system revoked it, or it couldn't be taken
 *   back after the page returned from the background.
 */
export function createScreenWakeLock(
  onlost: () => void = () => {},
  env: WakeLockEnv = {
    navigator: globalThis.navigator,
    document: globalThis.document,
  },
): ScreenWakeLock {
  let wanted = false;
  let sentinel: WakeLockSentinel | null = null;
  let pending: Promise<boolean> | null = null;

  const visible = () => env.document.visibilityState === 'visible';

  async function request(): Promise<boolean> {
    const wakeLock = env.navigator?.wakeLock;
    if (!wakeLock) return false;
    try {
      const lock = await wakeLock.request('screen');
      if (!wanted) {
        // Turned off while the request was in flight.
        await lock.release().catch(() => {});
        return false;
      }
      sentinel = lock;
      lock.addEventListener('release', () => {
        if (sentinel !== lock) return;
        sentinel = null;
        // Hiding the page releases the lock too; that one comes back by
        // itself (see `handleVisibility`) and isn't worth reporting.
        if (wanted && visible()) {
          wanted = false;
          onlost();
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  function acquire(): Promise<boolean> {
    if (sentinel && !sentinel.released) return Promise.resolve(true);
    pending ??= request().finally(() => {
      pending = null;
    });
    return pending;
  }

  function handleVisibility() {
    if (!wanted || !visible()) return;
    void acquire().then((held) => {
      if (held || !wanted) return;
      // Hidden again before the lock came through: that isn't a refusal,
      // and the next return to the page tries again.
      if (!visible()) return;
      wanted = false;
      onlost();
    });
  }

  env.document.addEventListener('visibilitychange', handleVisibility);

  async function release() {
    const lock = sentinel;
    sentinel = null;
    if (lock && !lock.released) await lock.release().catch(() => {});
  }

  return {
    async set(on) {
      wanted = on;
      if (!on) {
        await release();
        return false;
      }
      const held = await acquire();
      if (!held) wanted = false;
      return held && wanted;
    },
    destroy() {
      wanted = false;
      env.document.removeEventListener('visibilitychange', handleVisibility);
      void release();
    },
  };
}
