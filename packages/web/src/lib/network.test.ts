// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  adaptiveTimeoutMs,
  fetchWithTimeout,
  getEffectiveConnectionType,
  getNetworkQuality,
  isSaveDataEnabled,
  readArrayBufferWithProgress,
} from './network';

function setConnection(
  value: { saveData?: boolean; effectiveType?: string } | undefined,
) {
  Object.defineProperty(navigator, 'connection', {
    value,
    configurable: true,
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setConnection(undefined);
});

describe('getNetworkQuality / isSaveDataEnabled', () => {
  it('classifies offline, slow (saveData / 2g-3g), and fast connections', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    setConnection(undefined);
    expect(getNetworkQuality()).toBe('fast');
    expect(isSaveDataEnabled()).toBe(false);
    expect(getEffectiveConnectionType()).toBeUndefined();

    setConnection({ saveData: true, effectiveType: '4g' });
    expect(getNetworkQuality()).toBe('slow');
    expect(isSaveDataEnabled()).toBe(true);

    setConnection({ saveData: false, effectiveType: '3g' });
    expect(getNetworkQuality()).toBe('slow');
    expect(getEffectiveConnectionType()).toBe('3g');

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(getNetworkQuality()).toBe('offline');
  });
});

describe('adaptiveTimeoutMs', () => {
  it('picks fastMs on fast connections and slowMs otherwise', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    setConnection({ effectiveType: '4g' });
    expect(adaptiveTimeoutMs(15_000, 8_000)).toBe(15_000);

    setConnection({ effectiveType: '3g' });
    expect(adaptiveTimeoutMs(15_000, 8_000)).toBe(8_000);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(adaptiveTimeoutMs(15_000, 8_000)).toBe(8_000);
  });
});

describe('fetchWithTimeout', () => {
  it('aborts when response headers stall past timeoutMs', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          capturedSignal?.addEventListener('abort', () => {
            reject(capturedSignal?.reason);
          });
        });
      }),
    );

    const promise = fetchWithTimeout(
      'https://example.com/slow',
      undefined,
      2_000,
    );
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'TimeoutError',
    });

    await vi.advanceTimersByTimeAsync(2_000);
    await assertion;
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('keeps the deadline active while consuming the response body', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return Promise.resolve({
          ok: true,
          arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
        } as unknown as Response);
      }),
    );

    const promise = fetchWithTimeout(
      'https://example.com/stalled-body',
      undefined,
      2_000,
      (resp) => resp.arrayBuffer(),
    );
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'TimeoutError',
    });

    await vi.advanceTimersByTimeAsync(2_000);
    await assertion;
    expect(capturedSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('extends the inactivity deadline as stream chunks arrive', async () => {
    vi.useFakeTimers();
    let emitChunk: ((chunk: Uint8Array | null) => void) | undefined;
    const body = {
      getReader: () => ({
        read: () =>
          new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => {
            emitChunk = (chunk) =>
              resolve(chunk ? { done: false, value: chunk } : { done: true });
          }),
        releaseLock: () => {},
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, body } as unknown as Response),
    );

    const promise = fetchWithTimeout(
      'https://example.com/large-stream',
      undefined,
      2_000,
      (resp, touch) => readArrayBufferWithProgress(resp, touch),
    );

    // Three chunks spaced 1.5s apart exceed 2s total time, but each resets
    // the 2s inactivity timer so the progressing download completes cleanly.
    await vi.advanceTimersByTimeAsync(1_500);
    emitChunk?.(new Uint8Array([1, 2]));
    await vi.advanceTimersByTimeAsync(1_500);
    emitChunk?.(new Uint8Array([3, 4]));
    await vi.advanceTimersByTimeAsync(1_500);
    emitChunk?.(null);

    const buf = await promise;
    expect(Array.from(new Uint8Array(buf))).toEqual([1, 2, 3, 4]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears timers and forwards external AbortSignal', async () => {
    vi.useFakeTimers();
    const external = new AbortController();
    const removeSpy = vi.spyOn(external.signal, 'removeEventListener');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));

    const text = await fetchWithTimeout(
      'https://example.com/fast',
      { signal: external.signal },
      5_000,
      (resp) => resp.text(),
    );

    expect(text).toBe('ok');
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});
