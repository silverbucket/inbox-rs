/**
 * What the reading view remembers on this device: how big the text is.
 * Device-local on purpose — the right text size for a phone on a music stand
 * is wrong for a desktop monitor.
 *
 * Keeping the screen on is deliberately not here. It holds off the lock
 * screen, so it is asked for afresh each time a note is opened and never
 * carried over.
 */

/** Text sizes on offer, as multiples of the app's base size. */
export const READER_SCALES = [0.7, 0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2, 2.5];

const SCALE_KEY = 'inbox-rs:reader-text-scale';
const HINT_KEY = 'inbox-rs:reader-hint-seen';

export interface ReaderPrefs {
  scale: number;
  /** The "tap to hide the controls" hint has done its job. */
  hintSeen: boolean;
}

type ReadStore = Pick<Storage, 'getItem'>;
type WriteStore = Pick<Storage, 'setItem'>;

function nearestIndex(scale: number): number {
  let best = 0;
  for (let i = 1; i < READER_SCALES.length; i++) {
    if (
      Math.abs(READER_SCALES[i] - scale) < Math.abs(READER_SCALES[best] - scale)
    ) {
      best = i;
    }
  }
  return best;
}

/** The next size up (`1`) or down (`-1`), stopping at either end. */
export function stepScale(scale: number, direction: 1 | -1): number {
  const next = nearestIndex(scale) + direction;
  return READER_SCALES[Math.min(READER_SCALES.length - 1, Math.max(0, next))];
}

export function readReaderPrefs(storage: ReadStore): ReaderPrefs {
  const read = (key: string) => {
    try {
      return storage.getItem(key);
    } catch {
      // Storage can be blocked (private mode); defaults still work.
      return null;
    }
  };
  const stored = Number(read(SCALE_KEY));
  return {
    scale:
      Number.isFinite(stored) && stored > 0
        ? READER_SCALES[nearestIndex(stored)]
        : 1,
    hintSeen: read(HINT_KEY) === '1',
  };
}

export function writeReaderPrefs(
  prefs: Partial<ReaderPrefs>,
  storage: WriteStore,
): void {
  try {
    if (prefs.scale !== undefined)
      storage.setItem(SCALE_KEY, String(prefs.scale));
    if (prefs.hintSeen !== undefined)
      storage.setItem(HINT_KEY, prefs.hintSeen ? '1' : '0');
  } catch {
    // Not remembered this time; the view itself is unaffected.
  }
}
