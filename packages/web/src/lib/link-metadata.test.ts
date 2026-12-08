import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canDownloadImages,
  canFetchArticles,
  DEFAULT_SOCKETHUB_ENDPOINT,
  fetchLinkMetadata,
  fetchSockethubInfo,
  normalizeMetadata,
} from './link-metadata';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('normalizeMetadata', () => {
  it('extracts the documented title/description/image fields', () => {
    expect(
      normalizeMetadata({
        type: 'message',
        title: 'Page Title',
        description: 'A description',
        image: 'https://example.com/og.jpg',
        url: 'https://example.com',
      }),
    ).toEqual({
      title: 'Page Title',
      description: 'A description',
      image: 'https://example.com/og.jpg',
      siteName: undefined,
      favicon: undefined,
    });
  });

  it('normalizes a real Sockethub metadata response', () => {
    // Captured verbatim from sockethub.silverbucket.net (2026-07).
    const object = {
      type: 'page',
      language: 'en',
      title:
        'GitHub - sockethub/sockethub: A multi-protocol gateway for the Web using ActivityStream messages.',
      name: 'GitHub',
      description:
        'A multi-protocol gateway for the Web using ActivityStream messages. - sockethub/sockethub',
      image: [
        {
          height: '600',
          url: 'https://opengraph.githubassets.com/1abb/sockethub/sockethub',
          width: '1200',
          alt: 'A multi-protocol gateway…',
        },
      ],
      url: 'https://github.com/sockethub/sockethub',
      favicon: 'https://github.githubassets.com/favicons/favicon.svg',
      charset: 'utf-8',
    };
    expect(
      normalizeMetadata(object, 'https://github.com/sockethub/sockethub'),
    ).toEqual({
      title:
        'GitHub - sockethub/sockethub: A multi-protocol gateway for the Web using ActivityStream messages.',
      description:
        'A multi-protocol gateway for the Web using ActivityStream messages. - sockethub/sockethub',
      image: 'https://opengraph.githubassets.com/1abb/sockethub/sockethub',
      siteName: 'GitHub',
      favicon: 'https://github.githubassets.com/favicons/favicon.svg',
    });
  });

  it('reads image descriptor objects and arrays', () => {
    expect(
      normalizeMetadata({ title: 't', image: { url: 'https://x/i.png' } })
        ?.image,
    ).toBe('https://x/i.png');
    expect(
      normalizeMetadata({ title: 't', image: [{ url: 'https://x/1.png' }] })
        ?.image,
    ).toBe('https://x/1.png');
  });

  it('resolves relative image/favicon URLs against the page URL', () => {
    expect(
      normalizeMetadata(
        { title: 't', image: '/og.png', favicon: 'favicon.ico' },
        'https://example.com/articles/1',
      ),
    ).toMatchObject({
      image: 'https://example.com/og.png',
      favicon: 'https://example.com/articles/favicon.ico',
    });
  });

  it('drops non-http(s) and unresolvable media URLs', () => {
    expect(
      normalizeMetadata(
        {
          title: 't',
          image: 'javascript:alert(1)',
          favicon: 'data:image/png;base64,x',
        },
        'https://example.com',
      ),
    ).toMatchObject({ image: undefined, favicon: undefined });
    // Relative values without a base can't be resolved — dropped.
    expect(normalizeMetadata({ title: 't', image: '/og.png' })).toMatchObject({
      image: undefined,
    });
  });

  it('reads alternate site-name/favicon spellings', () => {
    expect(
      normalizeMetadata(
        { title: 't', site_name: 'Example', icon: '/f.ico' },
        'https://example.com',
      ),
    ).toMatchObject({
      siteName: 'Example',
      favicon: 'https://example.com/f.ico',
    });
  });

  it('trims whitespace and drops empty strings', () => {
    expect(
      normalizeMetadata({ title: '  Padded  ', description: '   ' }),
    ).toEqual({
      title: 'Padded',
      description: undefined,
      image: undefined,
      siteName: undefined,
      favicon: undefined,
    });
  });

  it('keeps favicon-only metadata — pages without OG tags still have icons', () => {
    expect(
      normalizeMetadata({ favicon: '/favicon.ico' }, 'https://example.com'),
    ).toMatchObject({ favicon: 'https://example.com/favicon.ico' });
  });

  it('returns null when nothing usable is present', () => {
    expect(normalizeMetadata(undefined)).toBeNull();
    expect(normalizeMetadata('nope')).toBeNull();
    expect(normalizeMetadata({})).toBeNull();
    expect(normalizeMetadata({ type: 'message', url: 'https://x' })).toBeNull();
    // A relative favicon with no base URL can't be resolved — nothing left.
    expect(normalizeMetadata({ favicon: '/f.ico' })).toBeNull();
  });
});

describe('fetchSockethubInfo', () => {
  it('reads server and platform API versions from the service descriptor', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          name: 'sockethub',
          apiVersion: 5,
          platforms: [
            { id: 'metadata', apiVersion: 5 },
            { id: 'caldav', apiVersion: 5 },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchSockethubInfo('https://relay.example/sockethub-http'),
    ).resolves.toEqual({
      name: 'sockethub',
      apiVersion: 5,
      platforms: [
        { id: 'metadata', apiVersion: 5 },
        { id: 'caldav', apiVersion: 5 },
      ],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://relay.example/sockethub-http',
      expect.objectContaining({ headers: { Accept: 'application/json' } }),
    );
  });

  it('returns null for servers that do not report API information', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    await expect(fetchSockethubInfo()).resolves.toBeNull();
  });

  it('returns null for a malformed service descriptor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            name: 'sockethub',
            apiVersion: '5',
            platforms: [],
          }),
      }),
    );
    await expect(fetchSockethubInfo()).resolves.toBeNull();
  });

  it('drops malformed platform entries', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            name: 'sockethub',
            apiVersion: 5,
            platforms: [
              { id: 'metadata', apiVersion: 5 },
              { id: 'caldav' },
              null,
            ],
          }),
      }),
    );
    await expect(fetchSockethubInfo()).resolves.toEqual({
      name: 'sockethub',
      apiVersion: 5,
      platforms: [{ id: 'metadata', apiVersion: 5 }],
    });
  });

  it('aborts a descriptor request after five seconds', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const rejection = expect(fetchSockethubInfo()).rejects.toMatchObject({
      name: 'AbortError',
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    vi.useRealTimers();
  });
});

function ndjsonResponse(lines: unknown[], status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () =>
      Promise.resolve(`${lines.map((l) => JSON.stringify(l)).join('\n')}\n`),
  };
}

describe('fetchLinkMetadata', () => {
  it('POSTs an ActivityStreams fetch and returns the normalized result', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      ndjsonResponse([
        {
          type: 'fetch',
          actor: { id: 'https://example.com' },
          object: {
            type: 'message',
            title: 'Example',
            image: 'https://x/i.png',
          },
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const meta = await fetchLinkMetadata('https://example.com');
    expect(meta).toMatchObject({ title: 'Example', image: 'https://x/i.png' });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe(DEFAULT_SOCKETHUB_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers['X-Request-Id']).toBeTruthy();
    const body = JSON.parse(init.body);
    expect(body.type).toBe('fetch');
    // Schema validation on the server requires a typed actor.
    expect(body.actor).toEqual({ id: 'https://example.com', type: 'website' });
    expect(body['@context']).toContain(
      'https://sockethub.org/ns/context/platform/metadata/v1.jsonld',
    );
  });

  it('POSTs to a caller-supplied endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ndjsonResponse([]));
    vi.stubGlobal('fetch', fetchMock);
    await fetchLinkMetadata('https://x', 'https://my.server/sockethub-http');
    expect(fetchMock.mock.calls[0][0]).toBe('https://my.server/sockethub-http');
  });

  it('resolves null when the page has no usable metadata', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        ndjsonResponse([
          {
            type: 'fetch',
            actor: { id: 'https://x' },
            object: { type: 'message' },
          },
        ]),
      ),
    );
    await expect(fetchLinkMetadata('https://x')).resolves.toBeNull();
  });

  it('rejects when the result line carries a platform error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          ndjsonResponse([{ type: 'error', error: 'could not fetch page' }]),
        ),
    );
    await expect(fetchLinkMetadata('https://x')).rejects.toThrow(
      'could not fetch page',
    );
  });

  it('rejects on a non-2xx response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ndjsonResponse([], 404)));
    await expect(fetchLinkMetadata('https://x')).rejects.toThrow('404');
  });

  it('resolves null on an empty response body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ndjsonResponse([])));
    await expect(fetchLinkMetadata('https://x')).resolves.toBeNull();
  });
});

describe('canDownloadImages', () => {
  const info = (ids: string[]) => ({
    ok: true,
    json: () =>
      Promise.resolve({
        name: 'sockethub',
        apiVersion: 5,
        platforms: ids.map((id) => ({ id, apiVersion: 1 })),
      }),
  });

  it('asks a server once and remembers what it reports', async () => {
    const fetchMock = vi.fn().mockResolvedValue(info(['metadata', 'media']));
    vi.stubGlobal('fetch', fetchMock);
    const endpoint = 'https://with-media.example/sockethub-http';
    await expect(canDownloadImages(endpoint)).resolves.toBe(true);
    await expect(canDownloadImages(endpoint)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('remembers a server that reports no media platform', async () => {
    const fetchMock = vi.fn().mockResolvedValue(info(['metadata']));
    vi.stubGlobal('fetch', fetchMock);
    const endpoint = 'https://no-media.example/sockethub-http';
    await expect(canDownloadImages(endpoint)).resolves.toBe(false);
    await expect(canDownloadImages(endpoint)).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks again after an error status or a network failure', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(info(['media']));
    vi.stubGlobal('fetch', fetchMock);
    const endpoint = 'https://recovering.example/sockethub-http';
    await expect(canDownloadImages(endpoint)).resolves.toBe(false);
    await expect(canDownloadImages(endpoint)).resolves.toBe(false);
    await expect(canDownloadImages(endpoint)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('answers for the article platform from the same reply', async () => {
    const fetchMock = vi.fn().mockResolvedValue(info(['metadata', 'article']));
    vi.stubGlobal('fetch', fetchMock);
    const endpoint = 'https://with-article.example/sockethub-http';
    await expect(canFetchArticles(endpoint)).resolves.toBe(true);
    await expect(canDownloadImages(endpoint)).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks again after an hour, as a server gains platforms when upgraded', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(info(['metadata']))
        .mockResolvedValue(info(['metadata', 'article']));
      vi.stubGlobal('fetch', fetchMock);
      const endpoint = 'https://upgraded.example/sockethub-http';
      await expect(canFetchArticles(endpoint)).resolves.toBe(false);
      vi.advanceTimersByTime(59 * 60 * 1000);
      await expect(canFetchArticles(endpoint)).resolves.toBe(false);
      vi.advanceTimersByTime(2 * 60 * 1000);
      await expect(canFetchArticles(endpoint)).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
