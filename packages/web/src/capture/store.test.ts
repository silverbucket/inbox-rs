import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { discoverStorageMock } = vi.hoisted(() => ({
  discoverStorageMock: vi.fn(),
}));

// Keep extractTokenFromRedirect/DirectRS real (they only parse URLs); only the
// network-bound discovery step is replaced so we can drive authUrl per test.
vi.mock('@inbox-rs/rs-module/runtime', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@inbox-rs/rs-module/runtime')>();
  return { ...actual, discoverStorage: discoverStorageMock };
});

import {
  captureImage,
  captureNote,
  captureSharedFile,
  captureVoice,
  clearConfig,
  finishConnectFromRedirect,
  flushQueue,
  getHistory,
  loadKnownTags,
  pendingCount,
  removeRecord,
  startConnect,
} from './store';

const PENDING_AUTH_KEY = 'inbox-rs-capture:pending-auth';
const CONFIG_KEY = 'inbox-rs-capture:config';

const SYNCED_CONFIG = JSON.stringify({
  userAddress: 'alex@5apps.com',
  token: 'tok',
  href: 'https://storage.example/u',
});

function createStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  };
}

let storage: ReturnType<typeof createStorage>;
let location: { origin: string; href: string; hash: string; search: string };
let replaceState: ReturnType<typeof vi.fn>;

beforeEach(() => {
  storage = createStorage();
  location = {
    origin: 'https://app.example',
    href: '',
    hash: '',
    search: '',
  };
  replaceState = vi.fn();
  discoverStorageMock.mockReset();
  let uuid = 0;
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { location, history: { replaceState } });
  vi.stubGlobal('crypto', { randomUUID: () => `id-${uuid++}` });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('startConnect', () => {
  it('navigates to a discovered https OAuth endpoint with OAuth params', async () => {
    discoverStorageMock.mockResolvedValue({
      href: 'https://storage.example/u',
      storageApi: 'draft-06',
      authUrl: 'https://storage.example/oauth',
    });

    await startConnect(' user@storage.example ');

    const target = new URL(location.href);
    expect(target.origin + target.pathname).toBe(
      'https://storage.example/oauth',
    );
    expect(target.searchParams.get('redirect_uri')).toBe(
      'https://app.example/capture/',
    );
    expect(target.searchParams.get('response_type')).toBe('token');
    expect(storage.getItem(PENDING_AUTH_KEY)).not.toBeNull();
  });

  it('rejects a javascript: OAuth endpoint without navigating', async () => {
    discoverStorageMock.mockResolvedValue({
      href: 'https://storage.example/u',
      authUrl: "javascript:fetch('https://attacker.example')//",
    });

    await expect(startConnect('user@evil.example')).rejects.toThrow(
      /insecure OAuth endpoint/,
    );
    expect(location.href).toBe('');
    expect(storage.getItem(PENDING_AUTH_KEY)).toBeNull();
  });

  it('allows http only for localhost dev', async () => {
    discoverStorageMock.mockResolvedValue({
      href: 'http://localhost:8000/u',
      authUrl: 'http://localhost:8000/oauth',
    });

    await startConnect('user@localhost');

    expect(new URL(location.href).protocol).toBe('http:');
  });

  it('rejects plain http on a non-localhost host', async () => {
    discoverStorageMock.mockResolvedValue({
      href: 'http://storage.example/u',
      authUrl: 'http://storage.example/oauth',
    });

    await expect(startConnect('user@storage.example')).rejects.toThrow(
      /insecure OAuth endpoint/,
    );
    expect(location.href).toBe('');
  });
});

describe('finishConnectFromRedirect', () => {
  function setPending() {
    storage.setItem(
      PENDING_AUTH_KEY,
      JSON.stringify({
        userAddress: 'user@storage.example',
        discovery: { href: 'https://storage.example/u', storageApi: 'draft' },
      }),
    );
  }

  it('extracts a token delivered in the query string', () => {
    setPending();
    location.search = '?access_token=qtok';
    location.href = 'https://app.example/capture/?access_token=qtok';

    const config = finishConnectFromRedirect();

    expect(config?.token).toBe('qtok');
    expect(storage.getItem(PENDING_AUTH_KEY)).toBeNull();
    expect(replaceState).toHaveBeenCalledWith(null, '', '/capture/');
  });

  it('extracts a token delivered in the hash fragment', () => {
    setPending();
    location.hash = '#access_token=htok';
    location.href = 'https://app.example/capture/#access_token=htok';

    expect(finishConnectFromRedirect()?.token).toBe('htok');
    expect(storage.getItem(CONFIG_KEY)).not.toBeNull();
  });

  it('scrubs pending state and URL on an error redirect', () => {
    setPending();
    location.search = '?error=access_denied';
    location.href = 'https://app.example/capture/?error=access_denied';

    const config = finishConnectFromRedirect();

    expect(config).toBeNull();
    expect(storage.getItem(PENDING_AUTH_KEY)).toBeNull();
    expect(replaceState).toHaveBeenCalledWith(null, '', '/capture/');
  });

  it('returns the stored config untouched when there is no callback', () => {
    storage.setItem(
      CONFIG_KEY,
      JSON.stringify({ userAddress: 'user@storage.example', token: 't' }),
    );

    expect(finishConnectFromRedirect()).toEqual({
      userAddress: 'user@storage.example',
      token: 't',
    });
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('capture history + delivery', () => {
  it('reads the #words of a typed one-line note as tags, only when asked', () => {
    const typed = captureNote('buy seeds #garden', undefined, {
      readTags: true,
    });
    expect(typed.item).toMatchObject({
      type: 'note',
      title: 'buy seeds',
      body: 'buy seeds',
      tags: ['garden'],
    });

    // Shared or pasted text keeps its hashtags as content.
    const shared = captureNote('Loving the new #svelte release');
    expect(shared.item).toMatchObject({
      body: 'Loving the new #svelte release',
    });
    expect(shared.item).not.toHaveProperty('tags');
  });

  it('stores a lone URL as a bookmark so the main app treats it as a link', () => {
    const record = captureNote(' https://x.com/jack/status/20 ');
    expect(record.mode).toBe('note');
    expect(record.preview).toBe('https://x.com/jack/status/20');
    expect(record.item).toEqual({
      id: record.id,
      type: 'bookmark',
      title: 'https://x.com/jack/status/20',
      url: 'https://x.com/jack/status/20',
      createdAt: record.item.createdAt,
    });
  });

  it('labels a shared link with the title the share sheet supplied', () => {
    const shared = {
      url: 'https://x.com/jack/status/20',
      title: ' jack on X ',
    };
    const record = captureNote('https://x.com/jack/status/20', shared);
    expect(record.item).toMatchObject({
      type: 'bookmark',
      title: 'jack on X',
      url: 'https://x.com/jack/status/20',
    });
    expect(record.item).not.toHaveProperty('body');

    // The title only applies to the link it came with.
    const other = captureNote('https://example.com', shared);
    expect(other.item).toMatchObject({
      type: 'bookmark',
      title: 'https://example.com',
    });
  });

  it('keeps text that merely contains a URL as a note', () => {
    const record = captureNote('read https://x.com/jack later');
    expect(record.item.type).toBe('note');
  });

  it('queues a note and counts it as pending', () => {
    const record = captureNote('  buy milk  ');
    expect(record.status).toBe('queued');
    expect(record.item).toMatchObject({
      type: 'note',
      title: 'buy milk',
      body: 'buy milk',
    });
    const history = getHistory();
    expect(history).toHaveLength(1);
    expect(pendingCount(history)).toBe(1);
  });

  it('uses only the first line for a generated note title', () => {
    const record = captureNote(
      'a short title\r\nand some more text about stuff',
    );

    expect(record.item.title).toBe('a short title');
    expect((record.item as NoteItem).body).toBe(
      'a short title\r\nand some more text about stuff',
    );
  });

  it('stores optional text with image captures', async () => {
    const record = await captureImage(
      new File(['image'], 'photo.jpg', { type: 'image/jpeg' }),
      '  A useful caption  ',
    );

    expect(record.preview).toBe('A useful caption');
    expect(record.item).toMatchObject({
      type: 'image',
      description: 'A useful caption',
    });
  });

  it('turns a shared .ics into a scheduled note with no blob', async () => {
    const ics =
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Standup\nDTSTART:20261110T090000Z\nDTEND:20261110T093000Z\nEND:VEVENT\nEND:VCALENDAR';
    const record = await captureSharedFile(
      new File([ics], 'invite.ics', { type: 'text/calendar' }),
    );

    expect(record.mode).toBe('file');
    expect(record.hasBlob).toBe(false);
    expect(record.preview).toBe('Standup');
    expect(record.item).toMatchObject({
      type: 'note',
      title: 'Standup',
      startsAt: '2026-11-10T09:00:00.000Z',
    });
    expect(getHistory()).toHaveLength(1);
  });

  it('queues any other shared file as a document with its bytes', async () => {
    const record = await captureSharedFile(
      new File(['%PDF'], 'ticket.pdf', { type: 'application/pdf' }),
    );

    expect(record.hasBlob).toBe(true);
    expect(record.item).toMatchObject({
      type: 'document',
      title: 'ticket.pdf',
      filePath: `files/${record.id}.pdf`,
      mimeType: 'application/pdf',
    });
  });

  it('routes a shared image through the photo capture', async () => {
    const record = await captureSharedFile(
      new File(['image'], 'photo.jpg', { type: 'image/jpeg' }),
    );

    expect(record.mode).toBe('image');
    expect(record.item.type).toBe('image');
  });

  it('stores optional text with voice captures', async () => {
    const record = await captureVoice(
      new Blob(['audio'], { type: 'audio/webm' }),
      12,
      '  Context for this recording  ',
    );

    expect(record.preview).toBe('Context for this recording');
    expect(record.item).toMatchObject({
      type: 'audio',
      description: 'Context for this recording',
    });
  });

  it('delivers queued notes to remoteStorage and marks them synced (FIFO)', async () => {
    storage.setItem(CONFIG_KEY, SYNCED_CONFIG);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    captureNote('first');
    captureNote('second');

    const history = await flushQueue();

    expect(history.every((r) => r.status === 'synced')).toBe(true);
    expect(pendingCount(history)).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // oldest-first: the first PUT carries the earliest note
    const firstBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(firstBody.body).toBe('first');
  });

  it('keeps a capture queued while a flush is awaiting the network', async () => {
    storage.setItem(CONFIG_KEY, SYNCED_CONFIG);
    let resolveFetch!: (value: unknown) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      )
      .mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    captureNote('first');
    const flushing = flushQueue();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    captureNote('second');
    resolveFetch({ ok: true });
    const history = await flushing;

    expect(history.map((r) => r.status)).toEqual(['queued', 'synced']);
  });

  it('marks a capture failed (and keeps it pending) when delivery errors', async () => {
    storage.setItem(CONFIG_KEY, SYNCED_CONFIG);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    );

    captureNote('oops');
    const history = await flushQueue();

    expect(history[0].status).toBe('failed');
    expect(history[0].lastError).toContain('500');
    expect(pendingCount(history)).toBe(1);
  });

  it('does nothing when there is no connection', async () => {
    captureNote('offline note');
    const history = await flushQueue();
    expect(history[0].status).toBe('queued');
    expect(pendingCount(history)).toBe(1);
  });

  it('removes a record from history', async () => {
    const record = captureNote('temporary');
    const history = await removeRecord(record.id);
    expect(history).toHaveLength(0);
  });
});

describe('loadKnownTags', () => {
  const TAG_NAMES_KEY = 'inbox-rs-capture:tag-names';
  const config = {
    userAddress: 'me@example.com',
    token: 'tok',
    href: 'https://storage.example.com/me',
  };

  /** A storage server holding one tagged note. */
  function serve() {
    const fetchMock = vi.fn(async (url: string) => {
      const body = url.endsWith('/inbox/items/')
        ? { items: { n1: { ETag: 'e1' } } }
        : { id: 'n1', tags: ['garden'] };
      return { ok: true, status: 200, json: async () => body };
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('reads the tags in use from storage and remembers them', async () => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    const fetchMock = serve();
    const seen: string[][] = [];
    await loadKnownTags((tags) => seen.push(tags.map((t) => t.tag)), config);
    expect(seen.at(-1)).toEqual(['garden']);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://storage.example.com/me/inbox/items/',
      'https://storage.example.com/me/inbox/items/n1',
    ]);

    // Next time: offered at once, and only the listing is asked for.
    fetchMock.mockClear();
    const again: string[][] = [];
    await loadKnownTags((tags) => again.push(tags.map((t) => t.tag)), config);
    expect(again[0]).toEqual(['garden']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a connection', async () => {
    const fetchMock = serve();
    const onTags = vi.fn();
    await loadKnownTags(onTags, null);
    expect(onTags).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forgets the remembered tags with the connection', async () => {
    serve();
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    await loadKnownTags(() => {}, config);
    expect(localStorage.getItem(TAG_NAMES_KEY)).toContain('garden');
    clearConfig();
    expect(localStorage.getItem(TAG_NAMES_KEY)).toBeNull();
  });

  it('does not put the names back when the read ends after a disconnect', async () => {
    serve();
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    const onTags = vi.fn();
    const reading = loadKnownTags(onTags, config);
    clearConfig();
    await reading;
    expect(localStorage.getItem(TAG_NAMES_KEY)).toBeNull();
    expect(onTags).not.toHaveBeenCalled();
  });
});
