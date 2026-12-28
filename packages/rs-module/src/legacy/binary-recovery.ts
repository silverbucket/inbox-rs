/**
 * Recovery shims for files written by the v1.8-and-earlier web store path.
 *
 * That path converted an `ArrayBuffer` to a binary string with
 * `String.fromCharCode(byte)` per byte, then handed the string to
 * `storeFile`. Two on-disk shapes can result:
 *
 *   1. Locally cached files come back as a binary string from
 *      `privateClient.getFile()` — the IndexedDB cache stored exactly what
 *      was passed in. Inverse: read each char's low byte.
 *   2. Server-stored files were UTF-8-encoded by the sync layer's
 *      `fetch(..., { body: string })` (any byte > 0x7F became a 2-byte
 *      0xC2/0xC3 + continuation pair). Inverse: UTF-8-decode back to the
 *      binary string, then read each char's low byte.
 *
 * Binary files pass through when they are already in the correct format.
 * Text files need a stricter check: genuine UTF-8 whose only non-ASCII
 * characters are Latin-1 (`Café`) matches the same structural test as a
 * legacy upload, and rewriting it produces Latin-1 bytes.
 */

/**
 * Convert a binary string (each char's low byte = one file byte) to an
 * `ArrayBuffer`. The inverse of `String.fromCharCode(byte)` per byte.
 *
 * Used when `privateClient.getFile()` returns the locally-cached body of a
 * legacy-written file as a string.
 */
export function legacyBinaryStringToArrayBuffer(str: string): ArrayBuffer {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i);
  }
  return bytes.buffer;
}

function encodeUtf8(str: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(str);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
}

function isValidUtf8(buffer: ArrayBuffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

/** True for types remotestoragejs hands back as decoded text. */
export function isTextMimeType(mimeType?: string): boolean {
  if (!mimeType) return false;
  const type = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type === 'application/xml' ||
    type.endsWith('+json') ||
    type.endsWith('+xml')
  );
}

/**
 * Recover the original bytes of a file whose body was UTF-8-encoded by the
 * legacy sync-layer upload (binary string → `fetch(..., { body: string })`).
 *
 * Detection is structural rather than per-format:
 *
 *   - Real binary files (JPEG/PNG/etc.) almost always contain byte sequences
 *     that aren't valid UTF-8 (e.g. a lone 0xFF, which UTF-8 reserves as a
 *     never-valid lead byte). `TextDecoder({fatal:true})` throws on those,
 *     so we fall through and return the bytes unchanged.
 *   - Bytes that *do* decode as valid UTF-8 *and* whose every code point is
 *     < 256 can only have come from the binary-string-then-UTF-8 path —
 *     normal text with extended characters would produce code points >= 256
 *     for any non-Latin1 char, and arbitrary binary almost never round-trips
 *     through UTF-8 cleanly. So in practice this only fires on the legacy
 *     corruption pattern.
 *
 * Files that are already in the correct format pass through untouched
 * because of the throw on the first invalid byte. Returns the original
 * `ArrayBuffer` reference (not a copy) in that case.
 *
 * When `mimeType` is a textual type, the recovered bytes are kept only if
 * they are themselves valid UTF-8. A genuine `Café` recovers to a lone
 * 0xE9, which is not UTF-8, so the original bytes stay. A legacy upload of
 * the same text recovers to `C3 A9`, which is UTF-8, so the recovery is
 * kept. Without a MIME type the previous binary behaviour is unchanged.
 */
export function recoverLegacyBinaryStringEncoding(
  buffer: ArrayBuffer,
  mimeType?: string,
): ArrayBuffer {
  if (buffer.byteLength === 0) return buffer;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    for (let i = 0; i < decoded.length; i++) {
      // If any code point is >= 256, this isn't a binary-string round-trip
      // (the legacy encoder only ever produced chars 0–255). Bail out.
      if (decoded.charCodeAt(i) >= 256) return buffer;
    }
    const recovered = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) {
      recovered[i] = decoded.charCodeAt(i);
    }
    const recoveredBuffer = recovered.buffer;
    // Genuine UTF-8 text with only Latin-1 accents matches the legacy
    // signature, but the recovered bytes are no longer valid UTF-8.
    if (isTextMimeType(mimeType) && !isValidUtf8(recoveredBuffer)) {
      return buffer;
    }
    return recoveredBuffer;
  } catch {
    // Invalid UTF-8 → already raw binary. Return as-is.
    return buffer;
  }
}

/**
 * Turn a string body from `privateClient.getFile()` into file bytes.
 *
 * remotestoragejs UTF-8-decodes textual responses, so a modern `text/plain`
 * file comes back as the original Unicode string. Legacy local-cache bodies
 * are binary strings whose chars are the original bytes (0–255). Treating
 * either shape as the other corrupts non-ASCII text.
 */
export function textFileStringToArrayBuffer(str: string): ArrayBuffer {
  for (let i = 0; i < str.length; i++) {
    // Legacy binary strings only contain chars 0–255. Anything above that
    // is decoded Unicode (CJK, emoji, …).
    if (str.charCodeAt(i) > 0xff) return encodeUtf8(str);
  }
  const asBinary = legacyBinaryStringToArrayBuffer(str);
  // A decoded Latin-1 character such as é is U+00E9, whose low byte is not
  // valid UTF-8. A legacy binary string of the UTF-8 file is valid UTF-8.
  return isValidUtf8(asBinary) ? asBinary : encodeUtf8(str);
}

/** Bytes of a file body as `getFile` / remote fetch should return them. */
export function fileBodyToArrayBuffer(
  data: ArrayBuffer | string,
  mimeType?: string,
): ArrayBuffer {
  if (typeof data === 'string') {
    return isTextMimeType(mimeType)
      ? textFileStringToArrayBuffer(data)
      : legacyBinaryStringToArrayBuffer(data);
  }
  return recoverLegacyBinaryStringEncoding(data, mimeType);
}
