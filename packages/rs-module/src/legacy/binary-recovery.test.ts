import { describe, expect, it } from 'vitest';
import {
  fileBodyToArrayBuffer,
  isTextMimeType,
  legacyBinaryStringToArrayBuffer,
  recoverLegacyBinaryStringEncoding,
  textFileStringToArrayBuffer,
} from './binary-recovery.js';

function legacyEncodeBytes(bytes: Uint8Array): Uint8Array {
  let binaryString = '';
  for (let i = 0; i < bytes.length; i++) {
    binaryString += String.fromCharCode(bytes[i] ?? 0);
  }
  return new TextEncoder().encode(binaryString);
}

function bytesOf(buffer: ArrayBuffer): Uint8Array {
  return new Uint8Array(buffer);
}

describe('legacyBinaryStringToArrayBuffer', () => {
  it('maps each char to its low byte', () => {
    const recovered = bytesOf(legacyBinaryStringToArrayBuffer('Caf\u00e9'));
    expect([...recovered]).toEqual([0x43, 0x61, 0x66, 0xe9]);
  });

  it('round-trips a 0–255 sweep', () => {
    let binary = '';
    for (let i = 0; i < 256; i++) binary += String.fromCharCode(i);
    const recovered = bytesOf(legacyBinaryStringToArrayBuffer(binary));
    expect(recovered).toHaveLength(256);
    for (let i = 0; i < 256; i++) expect(recovered[i]).toBe(i);
  });
});

describe('isTextMimeType', () => {
  it('recognises textual types and ignores parameters', () => {
    expect(isTextMimeType('text/plain; charset=utf-8')).toBe(true);
    expect(isTextMimeType('application/json')).toBe(true);
    expect(isTextMimeType('image/svg+xml')).toBe(true);
    expect(isTextMimeType('image/jpeg')).toBe(false);
    expect(isTextMimeType('')).toBe(false);
  });
});

describe('recoverLegacyBinaryStringEncoding', () => {
  it('returns raw binary unchanged when the bytes are not valid UTF-8', () => {
    const raw = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
    ]);
    const result = recoverLegacyBinaryStringEncoding(raw.buffer.slice(0));
    expect(bytesOf(result)).toEqual(raw);
  });

  it('recovers the original JPEG bytes from the legacy UTF-8-encoded form', () => {
    const original = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
    ]);
    const corrupted = legacyEncodeBytes(original);
    const result = recoverLegacyBinaryStringEncoding(
      corrupted.buffer.slice(
        corrupted.byteOffset,
        corrupted.byteOffset + corrupted.byteLength,
      ),
      'image/jpeg',
    );
    expect(bytesOf(result)).toEqual(original);
  });

  it('keeps genuine UTF-8 text whose accents are Latin-1', () => {
    const original = new TextEncoder().encode('Café crème');
    const result = recoverLegacyBinaryStringEncoding(
      original.buffer.slice(
        original.byteOffset,
        original.byteOffset + original.byteLength,
      ),
      'text/plain',
    );
    expect(bytesOf(result)).toEqual(original);
  });

  it('still recovers a legacy double-encoded text file', () => {
    const original = new TextEncoder().encode('Café crème');
    const corrupted = legacyEncodeBytes(original);
    const result = recoverLegacyBinaryStringEncoding(
      corrupted.buffer.slice(
        corrupted.byteOffset,
        corrupted.byteOffset + corrupted.byteLength,
      ),
      'text/plain; charset=utf-8',
    );
    expect(bytesOf(result)).toEqual(original);
  });

  it('still recovers a legacy double-encoded JPEG when a type is given', () => {
    const original = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const corrupted = legacyEncodeBytes(original);
    const result = recoverLegacyBinaryStringEncoding(
      corrupted.buffer.slice(
        corrupted.byteOffset,
        corrupted.byteOffset + corrupted.byteLength,
      ),
      'image/jpeg',
    );
    expect(bytesOf(result)).toEqual(original);
  });
});

describe('textFileStringToArrayBuffer', () => {
  it('UTF-8 encodes decoded Latin-1 text', () => {
    const text = 'Café crème';
    expect(bytesOf(textFileStringToArrayBuffer(text))).toEqual(
      new TextEncoder().encode(text),
    );
  });

  it('UTF-8 encodes decoded text with characters above U+00FF', () => {
    const text = '日本語メモ';
    expect(bytesOf(textFileStringToArrayBuffer(text))).toEqual(
      new TextEncoder().encode(text),
    );
  });

  it('reads a legacy binary-string cache body as the original bytes', () => {
    const original = new TextEncoder().encode('Café crème');
    let binary = '';
    for (const byte of original) binary += String.fromCharCode(byte);
    expect(bytesOf(textFileStringToArrayBuffer(binary))).toEqual(original);
  });
});

describe('fileBodyToArrayBuffer', () => {
  it('does not rewrite a text ArrayBuffer that getFile used to corrupt', () => {
    const original = new TextEncoder().encode('Café crème');
    const result = fileBodyToArrayBuffer(
      original.buffer.slice(
        original.byteOffset,
        original.byteOffset + original.byteLength,
      ),
      'text/markdown',
    );
    expect(new TextDecoder().decode(result)).toBe('Café crème');
  });
});
