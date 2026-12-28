import { describe, expect, it, vi } from 'vitest';
import InboxModule from './index.js';

const TEXT = '# Café — “quoted”\n\nNaïve text, 日本語.';

function inboxReturning(data: unknown) {
  const client = {
    declareType: () => undefined,
    getFile: vi.fn(async () => ({ data })),
    storeFile: vi.fn(async () => undefined),
  };
  const inbox = InboxModule.builder(
    client as unknown as Parameters<typeof InboxModule.builder>[0],
  ).exports;
  return { inbox, client };
}

describe('inbox text files', () => {
  it('returns text remotestoragejs already decoded, unchanged', async () => {
    const { inbox } = inboxReturning(TEXT);
    expect(await inbox.getTextFile('files/a.article.md')).toBe(TEXT);
  });

  it('decodes bytes this device stored itself', async () => {
    const bytes = new TextEncoder().encode(TEXT).buffer;
    const { inbox } = inboxReturning(bytes);
    expect(await inbox.getTextFile('files/a.article.md')).toBe(TEXT);
  });

  it('keeps Latin-1 text when getFile reads a textual type', async () => {
    // Valid UTF-8 whose every character is below U+0100 looks like a
    // legacy binary string. Text types must keep the original bytes.
    const latin = 'Café crème';
    const bytes = new TextEncoder().encode(latin).buffer;
    const client = {
      declareType: () => undefined,
      getFile: vi.fn(async () => ({ data: bytes, contentType: 'text/plain' })),
      storeFile: vi.fn(async () => undefined),
    };
    const inbox = InboxModule.builder(
      client as unknown as Parameters<typeof InboxModule.builder>[0],
    ).exports;
    expect(await inbox.getTextFile('files/a.article.md')).toBe(latin);
    const viaGetFile = await inbox.getFile('files/a.txt');
    expect(new TextDecoder().decode(viaGetFile?.data)).toBe(latin);
  });

  it('keeps decoded Unicode text that remotestoragejs returns as a string', async () => {
    const client = {
      declareType: () => undefined,
      getFile: vi.fn(async () => ({
        data: '日本語メモ',
        contentType: 'text/plain; charset=utf-8',
      })),
    };
    const inbox = InboxModule.builder(
      client as unknown as Parameters<typeof InboxModule.builder>[0],
    ).exports;
    const file = await inbox.getFile('files/notes.txt');
    expect(new TextDecoder().decode(file?.data)).toBe('日本語メモ');
  });

  it('reports a missing file as undefined', async () => {
    const { inbox } = inboxReturning(undefined);
    expect(await inbox.getTextFile('files/missing.md')).toBeUndefined();
  });

  it("falls back to this device's copy when the freshness check fails", async () => {
    const getFile = vi.fn(async (_path: string, maxAge?: false | number) => {
      if (maxAge !== false) throw new Error('request failed');
      return { data: TEXT };
    });
    const inbox = InboxModule.builder({
      declareType: () => undefined,
      getFile,
    } as unknown as Parameters<typeof InboxModule.builder>[0]).exports;
    expect(await inbox.getTextFile('files/a.article.md')).toBe(TEXT);
    expect(getFile).toHaveBeenLastCalledWith('files/a.article.md', false);
  });

  it("reads only this device's copy when asked to", async () => {
    const { inbox, client } = inboxReturning(TEXT);
    expect(await inbox.getTextFile('files/a.article.md', true)).toBe(TEXT);
    expect(client.getFile).toHaveBeenCalledTimes(1);
    expect(client.getFile).toHaveBeenCalledWith('files/a.article.md', false);
  });

  it('stores a file under the path and type given', async () => {
    const { inbox, client } = inboxReturning(undefined);
    const bytes = new TextEncoder().encode(TEXT).buffer as ArrayBuffer;
    await inbox.storeFile('files/a.article.md', 'text/markdown', bytes);
    expect(client.storeFile).toHaveBeenCalledWith(
      'text/markdown',
      'files/a.article.md',
      bytes,
    );
  });
});
