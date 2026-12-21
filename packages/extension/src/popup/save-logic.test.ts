import { beforeEach, describe, expect, it, vi } from 'vitest';

// --- Mock browser APIs (vi.hoisted ensures these are available when vi.mock factory runs) ---
const { mockSendMessage, mockFetch } = vi.hoisted(() => {
  const mockSendMessage = vi.fn();
  const mockFetch = vi.fn();
  return { mockSendMessage, mockFetch };
});

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { sendMessage: mockSendMessage },
    storage: { local: { get: vi.fn(), set: vi.fn() } },
  },
}));

vi.stubGlobal('fetch', mockFetch);

import { DirectRS } from '../lib/rs';
import {
  isDirectImagePage,
  isImageUrl,
  saveAsBookmark,
  saveAsImage,
  savePageText,
} from './save-logic';

function makeRS() {
  return new DirectRS({
    userAddress: 'test@example.com',
    token: 'test-token',
    href: 'https://storage.example.com',
  });
}

describe('isImageUrl', () => {
  it('detects common image extensions', () => {
    expect(isImageUrl('https://example.com/photo.jpg')).toBe(true);
    expect(isImageUrl('https://example.com/photo.jpeg')).toBe(true);
    expect(isImageUrl('https://example.com/photo.png')).toBe(true);
    expect(isImageUrl('https://example.com/photo.gif')).toBe(true);
    expect(isImageUrl('https://example.com/photo.webp')).toBe(true);
    expect(isImageUrl('https://example.com/photo.avif')).toBe(true);
    expect(isImageUrl('https://example.com/photo.svg')).toBe(true);
    expect(isImageUrl('https://example.com/photo.bmp')).toBe(true);
    expect(isImageUrl('https://example.com/photo.tif')).toBe(true);
    expect(isImageUrl('https://example.com/photo.tiff')).toBe(true);
  });

  it('handles URLs with query strings', () => {
    expect(isImageUrl('https://example.com/photo.jpg?w=800')).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(isImageUrl('https://example.com/photo.JPG')).toBe(true);
    expect(isImageUrl('https://example.com/photo.PNG')).toBe(true);
  });

  it('rejects non-image URLs', () => {
    expect(isImageUrl('https://example.com/page.html')).toBe(false);
    expect(isImageUrl('https://example.com/doc.pdf')).toBe(false);
    expect(isImageUrl('https://example.com/')).toBe(false);
    expect(isImageUrl('https://example.com/article')).toBe(false);
  });

  it('rejects invalid URLs', () => {
    expect(isImageUrl('not a url')).toBe(false);
    expect(isImageUrl('')).toBe(false);
  });
});

describe('isDirectImagePage', () => {
  it('returns true when contentType is an image MIME type', () => {
    expect(isDirectImagePage('image/jpeg', 'https://example.com/page')).toBe(
      true,
    );
    expect(isDirectImagePage('image/png', 'https://example.com/')).toBe(true);
    expect(isDirectImagePage('image/webp', 'https://example.com/')).toBe(true);
  });

  it('returns true when URL has image extension (fallback)', () => {
    expect(isDirectImagePage(undefined, 'https://example.com/photo.jpg')).toBe(
      true,
    );
    expect(
      isDirectImagePage('text/html', 'https://example.com/photo.png'),
    ).toBe(true);
  });

  it('returns false for non-image pages', () => {
    expect(isDirectImagePage('text/html', 'https://example.com/article')).toBe(
      false,
    );
    expect(isDirectImagePage(undefined, 'https://example.com/')).toBe(false);
  });
});

describe('saveAsImage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('downloads image and creates ImageItem', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/jpeg' });
    mockFetch.mockResolvedValue({ ok: true }); // rs.store -> storeObject

    const rs = makeRS();
    const result = await saveAsImage({
      rs,
      id: 'img-123',
      pageUrl: 'https://cdn.example.com/photo.jpg',
      pageTitle: '',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result).not.toBeNull();
    expect(result?.type).toBe('image');
    expect(result?.filePath).toBe('files/img-123.jpg');
    expect(result?.mimeType).toBe('image/jpeg');
    expect(result?.sourceUrl).toBe('https://cdn.example.com/photo.jpg');

    expect(mockSendMessage).toHaveBeenCalledWith({
      type: 'download-and-store-image',
      url: 'https://cdn.example.com/photo.jpg',
      filePath: 'files/img-123.jpg',
    });
  });

  it('uses filename from URL as title when pageTitle is empty', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/png' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsImage({
      rs,
      id: 'img-456',
      pageUrl: 'https://cdn.example.com/uploads/sunset.png',
      pageTitle: '',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result?.title).toBe('sunset.png');
  });

  it('includes note as description', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/png' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsImage({
      rs,
      id: 'img-789',
      pageUrl: 'https://cdn.example.com/photo.png',
      pageTitle: 'Photo',
      pageNote: 'Nice sunset shot',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result?.description).toBe('Nice sunset shot');
  });

  it('returns null when download fails', async () => {
    mockSendMessage.mockResolvedValue({ ok: false });

    const rs = makeRS();
    const result = await saveAsImage({
      rs,
      id: 'img-fail',
      pageUrl: 'https://cdn.example.com/broken.jpg',
      pageTitle: '',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result).toBeNull();
  });

  it('guesses extension from URL', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/webp' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsImage({
      rs,
      id: 'img-ext',
      pageUrl: 'https://cdn.example.com/photo.webp',
      pageTitle: 'Photo',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result?.filePath).toBe('files/img-ext.webp');
  });

  it('defaults to jpg when URL has no image extension', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/jpeg' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsImage({
      rs,
      id: 'img-noext',
      pageUrl: 'https://cdn.example.com/image/12345',
      pageTitle: 'Photo',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result?.filePath).toBe('files/img-noext.jpg');
  });

  it('uses correct MIME type fallback when service worker omits mimeType', async () => {
    mockSendMessage.mockResolvedValue({ ok: true }); // no mimeType
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();

    const svgResult = await saveAsImage({
      rs,
      id: 'img-svg',
      pageUrl: 'https://cdn.example.com/logo.svg',
      pageTitle: '',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(svgResult?.mimeType).toBe('image/svg+xml');

    const icoResult = await saveAsImage({
      rs,
      id: 'img-ico',
      pageUrl: 'https://cdn.example.com/favicon.ico',
      pageTitle: '',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(icoResult?.mimeType).toBe('image/x-icon');

    const jpgResult = await saveAsImage({
      rs,
      id: 'img-jpg',
      pageUrl: 'https://cdn.example.com/photo.jpg',
      pageTitle: '',
      pageNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(jpgResult?.mimeType).toBe('image/jpeg');
  });
});

describe('saveAsBookmark', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseParams = {
    id: 'bm-123',
    pageUrl: 'https://example.com/article',
    pageTitle: 'Great Article',
    pageNote: '',
    pageDescription: 'An interesting read',
    embeddedContent: '',
    tweetImages: [] as string[],
    ogImage: '',
    favicon: 'https://example.com/favicon.ico',
    siteName: 'Example',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  it('creates a BookmarkItem with metadata', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({ rs, ...baseParams });

    expect(result.type).toBe('bookmark');
    expect(result.url).toBe('https://example.com/article');
    expect(result.title).toBe('Great Article');
    expect(result.description).toBe('An interesting read');
    expect(result.favicon).toBe('https://example.com/favicon.ico');
    expect(result.siteName).toBe('Example');
  });

  it('downloads og:image for non-tweet pages', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/jpg' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      ogImage: 'https://example.com/og-image.jpg',
    });

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'download-and-store-image',
        url: 'https://example.com/og-image.jpg',
      }),
    );
    expect(result.filePath).toBeDefined();
    expect(result.ogImage).toBe('https://example.com/og-image.jpg');
  });

  it('downloads tweet image instead of og:image for tweet pages', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/jpg' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    await saveAsBookmark({
      rs,
      ...baseParams,
      pageUrl: 'https://x.com/example/status/123',
      tweetImages: ['https://pbs.twimg.com/media/abc.jpg'],
      ogImage: 'https://pbs.twimg.com/generic-card.jpg',
      embeddedContent: 'Tweet text here',
    });

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://pbs.twimg.com/media/abc.jpg',
      }),
    );
  });

  it('links the image without storing a copy when copies are turned off', async () => {
    const rs = makeRS();
    vi.spyOn(rs, 'getUserSettings').mockResolvedValue({
      keepLinkImages: false,
    });
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      ogImage: 'https://example.com/og-image.jpg',
    });

    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(result.filePath).toBeUndefined();
    expect(result.ogImage).toBe('https://example.com/og-image.jpg');
  });

  it('links a tweet photo, not the generic card, when copies are turned off', async () => {
    const rs = makeRS();
    vi.spyOn(rs, 'getUserSettings').mockResolvedValue({
      keepLinkImages: false,
    });
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      pageUrl: 'https://x.com/example/status/123',
      tweetImages: ['https://pbs.twimg.com/media/abc.jpg'],
      ogImage: 'https://pbs.twimg.com/generic-card.jpg',
    });

    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(result.ogImage).toBe('https://pbs.twimg.com/media/abc.jpg');
  });

  it('downloads og:image for Reddit posts that also have embedded text', async () => {
    mockSendMessage.mockResolvedValue({ ok: true, mimeType: 'image/png' });
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      pageUrl: 'https://www.reddit.com/r/test/comments/abc/post/',
      embeddedContent: 'The Reddit post body',
      ogImage: 'https://i.redd.it/example.png',
    });

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://i.redd.it/example.png',
      }),
    );
    expect(result.filePath).toBeDefined();
    expect(result.body).toBe('The Reddit post body');
  });

  it('filters out placeholder og:images', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      ogImage: 'https://example.com/default/og-fallback.png',
    });

    expect(result.ogImage).toBeUndefined();
  });

  it('neither links nor downloads a Reddit share card', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      pageUrl: 'https://www.reddit.com/r/test/comments/abc/post/',
      ogImage: 'https://share.redd.it/preview/post/abc',
    });

    expect(result.ogImage).toBeUndefined();
    expect(result.filePath).toBeUndefined();
    expect(mockSendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'download-and-store-image' }),
    );
  });

  it('keeps the note in body, separate from the page description', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      pageNote: 'My note',
      pageDescription: 'OG description',
    });

    expect(result.description).toBe('OG description');
    expect(result.body).toBe('My note');
  });

  it('puts the note first and quotes embedded content after it', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      pageNote: 'My note',
      embeddedContent: 'Tweet line one\n\nline two',
    });

    expect(result.body).toBe('My note\n\n> Tweet line one\n>\n> line two');
  });

  it('falls back to host + path instead of the raw URL for a blank title', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      pageTitle: '  ',
    });

    expect(result.title).toBe('example.com/article');
  });

  it('includes embedded content as body', async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      embeddedContent: 'Tweet text content',
    });

    expect(result.body).toBe('Tweet text content');
  });
});

describe('saveAsBookmark article copy', () => {
  const baseParams = {
    id: 'test-uuid',
    pageUrl: 'https://example.com/article',
    pageTitle: 'Great Article',
    pageNote: '',
    pageDescription: '',
    embeddedContent: '',
    tweetImages: [] as string[],
    ogImage: '',
    favicon: '',
    siteName: '',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const article = {
    title: 'Great Article',
    markdown: 'First paragraph — “quoted”.\n\nSecond paragraph.',
    words: 420,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
  });

  /** The PUT made to `path`, if any. */
  const putTo = (path: string) =>
    mockFetch.mock.calls.find(
      ([url, init]) => String(url).endsWith(path) && init?.method === 'PUT',
    );

  it('stores the article as its own file and points the bookmark at it', async () => {
    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      readArticle: async () => article,
    });

    expect(result.articlePath).toBe('files/test-uuid.article.md');
    expect(result.articleWords).toBe(420);
    expect(result.articleSavedAt).toBe(baseParams.createdAt);

    const filePut = putTo('/inbox/files/test-uuid.article.md');
    expect(filePut?.[1].headers['Content-Type']).toBe(
      'text/markdown; charset=utf-8',
    );
    expect(new TextDecoder().decode(filePut?.[1].body)).toBe(article.markdown);

    // The file goes up before the bookmark that points at it.
    const order = mockFetch.mock.calls
      .filter(([, init]) => init?.method === 'PUT')
      .map(([url]) => String(url).replace(/^.*\/inbox\//, ''));
    expect(order).toEqual(['files/test-uuid.article.md', 'items/test-uuid']);

    // The article is not the person's note.
    expect(result.body).toBeUndefined();
  });

  it('keeps no copy when the setting is off, and never reads the page', async () => {
    const rs = makeRS();
    vi.spyOn(rs, 'getUserSettings').mockResolvedValue({
      saveArticleText: false,
    });
    const readArticle = vi.fn(async () => article);
    const result = await saveAsBookmark({ rs, ...baseParams, readArticle });

    expect(readArticle).not.toHaveBeenCalled();
    expect(result.articlePath).toBeUndefined();
    expect(putTo('.article.md')).toBeUndefined();
  });

  it('keeps no copy when the settings cannot be read, in case it was turned off', async () => {
    const rs = makeRS();
    vi.spyOn(rs, 'getUserSettings').mockRejectedValue(
      new Error('Get failed: 503'),
    );
    const readArticle = vi.fn(async () => article);
    const result = await saveAsBookmark({ rs, ...baseParams, readArticle });

    expect(readArticle).not.toHaveBeenCalled();
    expect(result.articlePath).toBeUndefined();
    expect(putTo('.article.md')).toBeUndefined();
    expect(putTo('/inbox/items/test-uuid')).toBeDefined();
  });

  it('saves a plain bookmark when the page has no article', async () => {
    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      readArticle: async () => null,
    });

    expect(result.articlePath).toBeUndefined();
    expect(result.articleWords).toBeUndefined();
    expect(putTo('.article.md')).toBeUndefined();
    // The page was read and turned down: said on the bookmark, so the web
    // app does not fetch the page to ask again.
    const stored = JSON.parse(putTo('/inbox/items/test-uuid')?.[1].body);
    expect(stored.articleChecked).toBe(baseParams.createdAt);
  });

  it('says nothing about the page when it was never read', async () => {
    const rs = makeRS();
    // No reader (the address was edited), the setting off, or a failed read.
    await saveAsBookmark({ rs, ...baseParams });
    expect(
      JSON.parse(putTo('/inbox/items/test-uuid')?.[1].body),
    ).not.toHaveProperty('articleChecked');

    mockFetch.mockClear();
    vi.spyOn(rs, 'getUserSettings').mockResolvedValue({
      saveArticleText: false,
    });
    await saveAsBookmark({ rs, ...baseParams, readArticle: async () => null });
    expect(
      JSON.parse(putTo('/inbox/items/test-uuid')?.[1].body),
    ).not.toHaveProperty('articleChecked');
  });

  it('still saves the bookmark when reading the page fails', async () => {
    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      readArticle: async () => {
        throw new Error('Receiving end does not exist');
      },
    });

    expect(result.articlePath).toBeUndefined();
    expect(result.articleChecked).toBeUndefined();
    expect(putTo('/inbox/items/test-uuid')).toBeDefined();
  });

  it('still saves the bookmark, without a pointer, when the upload fails', async () => {
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) =>
      String(url).endsWith('.article.md') && init?.method === 'PUT'
        ? { ok: false, status: 507 }
        : { ok: true, status: 200, json: async () => ({}) },
    );
    const rs = makeRS();
    const result = await saveAsBookmark({
      rs,
      ...baseParams,
      readArticle: async () => article,
    });

    expect(result.articlePath).toBeUndefined();
    const stored = JSON.parse(putTo('/inbox/items/test-uuid')?.[1].body);
    expect(stored.articlePath).toBeUndefined();
  });
});

describe('savePageText', () => {
  const bookmark = {
    id: 'test-uuid',
    type: 'bookmark' as const,
    title: 'A listing',
    url: 'https://example.com/',
    createdAt: '2026-01-01T00:00:00.000Z',
    articleChecked: '2026-01-01T00:00:00.000Z',
  };
  const text = { title: 'A listing', markdown: 'Some text.', words: 80 };
  const savedAt = '2026-01-01T00:00:05.000Z';

  /** Storage that holds `stored` as the bookmark, and accepts every PUT. */
  function storageHolding(stored: unknown) {
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? { ok: true, status: 200 }
        : stored === undefined
          ? { ok: false, status: 404 }
          : { ok: true, status: 200, json: async () => stored },
    );
  }
  const puts = () =>
    mockFetch.mock.calls
      .filter(([, init]) => init?.method === 'PUT')
      .map(([url, init]) => ({
        path: String(url).replace(/^.*\/inbox\//, ''),
        init,
      }));

  beforeEach(() => vi.clearAllMocks());

  it('stores the text, then points the bookmark as it now stands at it', async () => {
    // The web app filed the bookmark since it was saved.
    storageHolding({ ...bookmark, collectionId: 'c1' });
    const words = await savePageText({
      rs: makeRS(),
      bookmark,
      readText: async () => text,
      savedAt,
    });

    expect(words).toBe(80);
    const [file, item] = puts();
    expect(file.path).toBe('files/test-uuid.article.md');
    expect(file.init.headers['Content-Type']).toBe(
      'text/markdown; charset=utf-8',
    );
    expect(new TextDecoder().decode(file.init.body)).toBe('Some text.');
    expect(item.path).toBe('items/test-uuid');
    const stored = JSON.parse(item.init.body);
    expect(stored).toMatchObject({
      collectionId: 'c1',
      articlePath: 'files/test-uuid.article.md',
      articleWords: 80,
      articleSavedAt: savedAt,
    });
    // It has a copy now: "read and turned down" no longer holds.
    expect(stored).not.toHaveProperty('articleChecked');
  });

  it('stores nothing when the page has no text to keep', async () => {
    storageHolding(bookmark);
    await expect(
      savePageText({
        rs: makeRS(),
        bookmark,
        readText: async () => null,
        savedAt,
      }),
    ).resolves.toBe(0);
    expect(puts()).toEqual([]);
  });

  it('does not bring back a bookmark deleted since it was saved', async () => {
    storageHolding(undefined);
    await expect(
      savePageText({
        rs: makeRS(),
        bookmark,
        readText: async () => text,
        savedAt,
      }),
    ).rejects.toThrow('changed');
    expect(puts()).toEqual([]);
  });

  it('does not attach the text to a bookmark whose address was changed', async () => {
    storageHolding({ ...bookmark, url: 'https://example.com/elsewhere' });
    await expect(
      savePageText({
        rs: makeRS(),
        bookmark,
        readText: async () => text,
        savedAt,
      }),
    ).rejects.toThrow('changed');
    expect(puts()).toEqual([]);
  });

  it('leaves a copy another client stored meanwhile alone', async () => {
    storageHolding({
      ...bookmark,
      articlePath: 'files/test-uuid.article.md',
      articleWords: 1200,
    });
    await expect(
      savePageText({
        rs: makeRS(),
        bookmark,
        readText: async () => text,
        savedAt,
      }),
    ).resolves.toBe(1200);
    expect(puts()).toEqual([]);
  });

  it('keeps an edit made while the text was uploading', async () => {
    let reads = 0;
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT' || init?.method === 'DELETE') {
        return { ok: true, status: 200 };
      }
      reads += 1;
      const body =
        reads === 1
          ? bookmark
          : {
              ...bookmark,
              title: 'Renamed while uploading',
              collectionId: 'c1',
              tags: ['later'],
            };
      return { ok: true, status: 200, json: async () => body };
    });

    const words = await savePageText({
      rs: makeRS(),
      bookmark,
      readText: async () => text,
      savedAt,
    });

    expect(words).toBe(80);
    const item = puts().find((put) => put.path === 'items/test-uuid');
    const stored = JSON.parse(item?.init.body);
    expect(stored).toMatchObject({
      title: 'Renamed while uploading',
      collectionId: 'c1',
      tags: ['later'],
      articlePath: 'files/test-uuid.article.md',
      articleWords: 80,
    });
    expect(stored).not.toHaveProperty('articleChecked');
  });

  it('keeps the file referenced by a replacement page saved during upload', async () => {
    const replacement = {
      ...bookmark,
      url: 'https://example.com/new',
      articlePath: 'files/test-uuid.article.md',
    };
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => bookmark })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, json: async () => replacement });

    await expect(
      savePageText({
        rs: makeRS(),
        bookmark,
        readText: async () => text,
        savedAt,
      }),
    ).rejects.toThrow('changed');

    expect(
      mockFetch.mock.calls.map(([, init]) => init?.method ?? 'GET'),
    ).toEqual(['GET', 'PUT', 'GET']);
  });

  it('does not restore a bookmark deleted while the text was uploading', async () => {
    let reads = 0;
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT' || init?.method === 'DELETE') {
        return { ok: true, status: 200 };
      }
      reads += 1;
      return reads === 1
        ? { ok: true, status: 200, json: async () => bookmark }
        : { ok: false, status: 404 };
    });

    await expect(
      savePageText({
        rs: makeRS(),
        bookmark,
        readText: async () => text,
        savedAt,
      }),
    ).rejects.toThrow('changed');

    const written = puts();
    expect(written.map((put) => put.path)).toEqual([
      'files/test-uuid.article.md',
    ]);
    const deleted = mockFetch.mock.calls.filter(
      ([, init]) => init?.method === 'DELETE',
    );
    expect(String(deleted[0]?.[0])).toContain('files/test-uuid.article.md');
  });
});
