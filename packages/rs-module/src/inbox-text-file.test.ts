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

  it('keeps Latin-1 text the binary recovery in getFile would corrupt', async () => {
    // Valid UTF-8 whose every character is below U+0100 looks, to
    // `getFile`, like a legacy binary string and is rewritten.
    const latin = 'Café crème';
    const bytes = new TextEncoder().encode(latin).buffer;
    const { inbox } = inboxReturning(bytes);
    expect(await inbox.getTextFile('files/a.article.md')).toBe(latin);
    const viaGetFile = await inbox.getFile('files/a.article.md');
    expect(new TextDecoder().decode(viaGetFile?.data)).not.toBe(latin);
  });

  it('reports a missing file as undefined', async () => {
    const { inbox } = inboxReturning(undefined);
    expect(await inbox.getTextFile('files/missing.md')).toBeUndefined();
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
