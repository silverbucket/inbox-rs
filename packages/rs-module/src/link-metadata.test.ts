import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ArticleFetchError,
  downloadLinkImage,
  fetchArticle,
  ImageDownloadError,
  imageExtension,
  isPlaceholderImage,
  normalizeMetadata,
  supportsArticleFetch,
  supportsImageDownload,
} from './link-metadata';

describe('normalizeMetadata event', () => {
  it('keeps a well-formed page event', () => {
    expect(
      normalizeMetadata({
        type: 'page',
        event: {
          name: ' Tech Talks ',
          startDate: '2026-11-09T18:00:00-06:00',
          endDate: '2026-11-09T20:00:00-06:00',
          location: 'Austin, TX',
          status: 'scheduled',
        },
      }),
    ).toEqual({
      title: undefined,
      description: undefined,
      image: undefined,
      siteName: undefined,
      favicon: undefined,
      event: {
        name: 'Tech Talks',
        startDate: '2026-11-09T18:00:00-06:00',
        endDate: '2026-11-09T20:00:00-06:00',
        location: 'Austin, TX',
      },
    });
  });

  it('drops an event without a parseable start', () => {
    expect(
      normalizeMetadata({ event: { name: 'X', startDate: 'soon' } }),
    ).toBeNull();
    // Date.parse would roll this over to March 2.
    expect(
      normalizeMetadata({ event: { name: 'X', startDate: '2026-02-30' } }),
    ).toBeNull();
    expect(
      normalizeMetadata({
        event: { name: 'X', startDate: '2026-02-30T10:00:00-06:00' },
      }),
    ).toBeNull();
    expect(
      normalizeMetadata({ title: 'T', event: { name: 'X' } })?.event,
    ).toBeUndefined();
  });

  it('drops an unparseable end date but keeps the event', () => {
    expect(
      normalizeMetadata({
        event: { name: 'X', startDate: '2026-11-09', endDate: 'later' },
      })?.event,
    ).toEqual({
      name: 'X',
      startDate: '2026-11-09',
      endDate: undefined,
      location: undefined,
    });
  });
});

describe('isPlaceholderImage', () => {
  it('flags generic share cards and fallbacks', () => {
    expect(
      isPlaceholderImage('https://share.redd.it/preview/post/1xlli1q'),
    ).toBe(true);
    expect(
      isPlaceholderImage(
        'https://m.media-amazon.com/images/G/01/share-icons/previewdoh/amazon.png',
      ),
    ).toBe(true);
    expect(isPlaceholderImage('https://x.com/default/og.png')).toBe(true);
    expect(isPlaceholderImage('https://x.com/placeholder.png')).toBe(true);
  });

  it('keeps real images', () => {
    expect(isPlaceholderImage('https://i.redd.it/g6oz7p3e14zh1.jpeg')).toBe(
      false,
    );
    expect(
      isPlaceholderImage('https://m.media-amazon.com/images/I/81abc.jpg'),
    ).toBe(false);
    expect(isPlaceholderImage(undefined)).toBe(false);
    expect(isPlaceholderImage('not a url')).toBe(false);
  });
});

describe('downloadLinkImage', () => {
  afterEach(() => vi.unstubAllGlobals());

  function reply(line: unknown, status = 200) {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(`${JSON.stringify(line)}\n`, { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('asks the media platform for the image and decodes its bytes', async () => {
    const fetchMock = reply({
      type: 'download',
      object: {
        type: 'image',
        url: 'https://cdn.example.com/final.jpg',
        mediaType: 'image/jpeg',
        size: 3,
        data: btoa('\u0001\u0002\u00ff'),
      },
    });

    const image = await downloadLinkImage(
      'https://example.com/article',
      '/hero.jpg',
      'https://hub.example/sockethub-http',
    );

    expect(image.url).toBe('https://cdn.example.com/final.jpg');
    expect(image.mimeType).toBe('image/jpeg');
    expect(new Uint8Array(image.data)).toEqual(new Uint8Array([1, 2, 255]));
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe('https://hub.example/sockethub-http');
    expect(JSON.parse(init.body)).toMatchObject({
      type: 'download',
      actor: { id: 'https://example.com/article', type: 'website' },
      object: { type: 'image', url: '/hero.jpg' },
    });
  });

  it('sends a fresh request id each time', async () => {
    const fetchMock = reply({ error: 'x' });
    await downloadLinkImage('https://a', 'https://a/i').catch(() => {});
    await downloadLinkImage('https://a', 'https://a/i').catch(() => {});
    const ids = fetchMock.mock.calls.map(
      ([, init]) => init.headers['X-Request-Id'],
    );
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('reports the failure code Sockethub gives', async () => {
    reply({
      error:
        'Error: image download failed (not-found) for https://a/i.png: HTTP 404',
    });
    const error = await downloadLinkImage('https://a', 'https://a/i.png').catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ImageDownloadError);
    expect(error.code).toBe('not-found');
  });

  it('reports an unrecognised failure as unknown', async () => {
    reply({ error: 'Error: platform crashed' });
    await expect(
      downloadLinkImage('https://a', 'https://a/i.png'),
    ).rejects.toMatchObject({ code: 'unknown' });
  });

  it('rejects a reply that carries no image', async () => {
    reply({ object: { type: 'image', mediaType: 'text/html', data: 'aGk=' } });
    await expect(
      downloadLinkImage('https://a', 'https://a/i.png'),
    ).rejects.toMatchObject({ code: 'unknown' });
  });

  it('rejects when the server itself answers with an error status', async () => {
    reply({}, 503);
    await expect(
      downloadLinkImage('https://a', 'https://a/i.png'),
    ).rejects.toThrow('503');
  });
});

describe('image download helpers', () => {
  it('maps the image types Sockethub returns to file extensions', () => {
    expect(imageExtension('image/jpeg')).toBe('jpg');
    expect(imageExtension('image/x-icon')).toBe('ico');
    expect(imageExtension('image/SVG+XML')).toBe('svg');
    expect(imageExtension('image/tiff')).toBeUndefined();
  });

  it('detects the media platform in the server info', () => {
    const info = (ids: string[]) => ({
      name: 'sockethub' as const,
      apiVersion: 5,
      platforms: ids.map((id) => ({ id, apiVersion: 1 })),
    });
    expect(supportsImageDownload(info(['metadata', 'media']))).toBe(true);
    expect(supportsImageDownload(info(['metadata']))).toBe(false);
    expect(supportsImageDownload(null)).toBe(false);
  });
});

describe('fetchArticle', () => {
  afterEach(() => vi.unstubAllGlobals());

  function reply(line: unknown, status = 200) {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(`${JSON.stringify(line)}\n`, { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const article = {
    type: 'article',
    url: 'https://example.com/blog/a-post',
    title: 'A post',
    mediaType: 'text/markdown',
    content: '# A post\n\nFirst paragraph.\n',
    wordCount: 1830,
    confidence: 'high',
    source: 'live',
  };

  it('asks the article platform for the page, allowing an archived copy', async () => {
    const fetchMock = reply({ type: 'fetch', object: article });

    const result = await fetchArticle(
      'https://example.com/a-post',
      'https://hub.example/sockethub-http',
    );

    expect(result).toEqual({
      url: 'https://example.com/blog/a-post',
      title: 'A post',
      markdown: '# A post\n\nFirst paragraph.',
      words: 1830,
      confidence: 'high',
      partial: false,
    });
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe('https://hub.example/sockethub-http');
    expect(JSON.parse(init.body)).toEqual({
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        'https://sockethub.org/ns/context/v1.jsonld',
        'https://sockethub.org/ns/context/platform/article/v1.jsonld',
      ],
      type: 'fetch',
      actor: { id: 'https://example.com/a-post', type: 'website' },
      object: { type: 'article', archive: true },
    });
  });

  it('says when the text is an archived snapshot or a paywall preview', async () => {
    reply({
      object: {
        ...article,
        confidence: 'low',
        source: 'archive',
        archived: {
          url: 'https://web.archive.org/web/20240301090000/https://example.com/a-post',
          time: '2024-03-01T09:00:00Z',
        },
        partial: true,
      },
    });
    const result = await fetchArticle('https://example.com/a-post');
    expect(result.confidence).toBe('low');
    expect(result.partial).toBe(true);
    expect(result.archived).toEqual({
      url: 'https://web.archive.org/web/20240301090000/https://example.com/a-post',
      time: '2024-03-01T09:00:00Z',
    });
  });

  it('does not vouch for a result the server did not rate high', async () => {
    reply({ object: { ...article, confidence: 'certain' } });
    expect((await fetchArticle('https://a')).confidence).toBe('low');
  });

  it('strips control characters, which would make the stored file binary', async () => {
    reply({
      object: { ...article, content: '# A\u0000 post\u0007\n\ttabbed' },
    });
    expect((await fetchArticle('https://a')).markdown).toBe(
      '# A post\n\ttabbed',
    );
  });

  it('can be told not to use an archived copy', async () => {
    const fetchMock = reply({ object: article });
    await fetchArticle('https://a', undefined, undefined, false);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).object).toEqual({
      type: 'article',
      archive: false,
    });
  });

  it('reports the failure code Sockethub gives', async () => {
    reply({
      error:
        'Error: article fetch failed (origin-refused) for https://a/: HTTP 403; no usable archived copy',
    });
    const error = await fetchArticle('https://a/').catch((e) => e);
    expect(error).toBeInstanceOf(ArticleFetchError);
    expect(error.code).toBe('origin-refused');
  });

  it('reports an unrecognised failure as unknown', async () => {
    reply({ error: 'Error: platform crashed' });
    await expect(fetchArticle('https://a/')).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('rejects a reply that carries no article text', async () => {
    reply({ object: { ...article, content: '  ' } });
    await expect(fetchArticle('https://a/')).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('rejects an archived copy that does not say which snapshot it is', async () => {
    reply({ object: { ...article, source: 'archive' } });
    await expect(fetchArticle('https://a/')).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('rejects when the server itself answers with an error status', async () => {
    reply({}, 503);
    await expect(fetchArticle('https://a/')).rejects.toThrow('503');
  });

  it('detects the article platform in the server info', () => {
    const info = (ids: string[]) => ({
      name: 'sockethub' as const,
      apiVersion: 5,
      platforms: ids.map((id) => ({ id, apiVersion: 1 })),
    });
    expect(supportsArticleFetch(info(['metadata', 'article']))).toBe(true);
    expect(supportsArticleFetch(info(['metadata', 'media']))).toBe(false);
    expect(supportsArticleFetch(null)).toBe(false);
  });
});
