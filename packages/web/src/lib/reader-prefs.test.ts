import { describe, expect, it } from 'vitest';
import {
  READER_SCALES,
  readReaderPrefs,
  stepScale,
  writeReaderPrefs,
} from './reader-prefs';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe('reader prefs', () => {
  it('starts at normal size', () => {
    expect(readReaderPrefs(memoryStorage())).toEqual({
      scale: 1,
      hintSeen: false,
    });
  });

  it('remembers what was chosen', () => {
    const storage = memoryStorage();
    writeReaderPrefs({ scale: 1.5, hintSeen: true }, storage);
    expect(readReaderPrefs(storage)).toEqual({
      scale: 1.5,
      hintSeen: true,
    });
  });

  it('writes only what it is given', () => {
    const storage = memoryStorage();
    writeReaderPrefs({ hintSeen: true }, storage);
    writeReaderPrefs({ scale: 2 }, storage);
    expect(readReaderPrefs(storage)).toEqual({ scale: 2, hintSeen: true });
  });

  it('snaps a stored size to one on offer and ignores junk', () => {
    const read = (value: string) =>
      readReaderPrefs(memoryStorage({ 'inbox-rs:reader-text-scale': value }))
        .scale;
    expect(read('1.48')).toBe(1.5);
    expect(read('99')).toBe(2.5);
    expect(read('nonsense')).toBe(1);
    expect(read('-3')).toBe(1);
  });

  it('survives storage that throws', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readReaderPrefs(blocked).scale).toBe(1);
    expect(() => writeReaderPrefs({ scale: 2 }, blocked)).not.toThrow();
  });
});

describe('stepScale', () => {
  it('moves one size at a time', () => {
    expect(stepScale(1, 1)).toBe(1.15);
    expect(stepScale(1, -1)).toBe(0.9);
  });

  it('stops at the ends', () => {
    const smallest = READER_SCALES[0];
    const largest = READER_SCALES[READER_SCALES.length - 1];
    expect(stepScale(smallest, -1)).toBe(smallest);
    expect(stepScale(largest, 1)).toBe(largest);
  });
});
