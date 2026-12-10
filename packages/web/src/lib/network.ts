/**
 * Network quality detection and bounded-timeout fetch helpers.
 *
 * Mobile browsers (especially on flaky cellular / "lie-fi" connections) often
 * report `navigator.onLine === true` while TCP handshakes or response bodies
 * hang indefinitely, and expose user bandwidth preferences via the Network
 * Information API (`navigator.connection.saveData` / `effectiveType`).
 */

export type NetworkQuality = 'offline' | 'slow' | 'fast';

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

function getConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  return nav.connection ?? nav.mozConnection ?? nav.webkitConnection;
}

/** Return the browser's reported effective connection type, when available. */
export function getEffectiveConnectionType(): string | undefined {
  return getConnection()?.effectiveType;
}

/** True when the user has enabled Data Saver / Save-Data in the browser or OS. */
export function isSaveDataEnabled(): boolean {
  return getConnection()?.saveData === true;
}

/**
 * Classify the current network into `'offline'`, `'slow'`, or `'fast'`.
 *
 * - `'offline'` when `navigator.onLine === false`
 * - `'slow'` when Save-Data is enabled or `effectiveType` is `'slow-2g'`, `'2g'`, or `'3g'`
 * - `'fast'` otherwise (including environments without the Network Information API)
 */
export function getNetworkQuality(): NetworkQuality {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'offline';
  }
  const conn = getConnection();
  if (
    conn?.saveData === true ||
    conn?.effectiveType === 'slow-2g' ||
    conn?.effectiveType === '2g' ||
    conn?.effectiveType === '3g'
  ) {
    return 'slow';
  }
  return 'fast';
}

/**
 * Pick a request timeout adapted to the current connection quality.
 * Uses a shorter timeout on slow/offline connections so stalled lie-fi
 * requests fail over to local cache promptly rather than hanging the UI.
 */
export function adaptiveTimeoutMs(fastMs: number, slowMs: number): number {
  return getNetworkQuality() === 'fast' ? fastMs : slowMs;
}

/**
 * `fetch` wrapper that keeps an `AbortController` deadline active across both
 * the response headers and an optional `consume` body reader, combining any
 * caller-supplied `init?.signal` cleanly and clearing its timer in `finally`.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response>;
export async function fetchWithTimeout<T>(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
  consume: (response: Response) => Promise<T>,
): Promise<T>;
export async function fetchWithTimeout<T = Response>(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
  consume?: (response: Response) => Promise<T>,
): Promise<T | Response> {
  const controller = new AbortController();
  const externalSignal = init?.signal ?? undefined;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectTimeout: ((err: DOMException) => void) | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  // Suppress unhandled rejection if the request settles before timeout.
  timeoutPromise.catch(() => {});

  const triggerTimeout = () => {
    const err = new DOMException(
      `Request timed out after ${timeoutMs}ms`,
      'TimeoutError',
    );
    controller.abort(err);
    rejectTimeout?.(err);
  };

  if (Number.isFinite(timeoutMs)) {
    if (timeoutMs <= 0) {
      triggerTimeout();
    } else {
      timer = setTimeout(triggerTimeout, timeoutMs);
    }
  }

  try {
    const work = (async () => {
      const resp = await fetch(input, { ...init, signal: controller.signal });
      return consume ? await consume(resp) : resp;
    })();
    work.catch(() => {});
    return await Promise.race([work, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
