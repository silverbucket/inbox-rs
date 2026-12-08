/**
 * Article text for links saved without the browser extension.
 *
 * A link typed into quick capture, shared from a phone or saved by the
 * extension's right-click menu is only an address. The web app asks
 * Sockethub's `article` platform for the page's text and keeps it as a
 * file beside the bookmark:
 *
 * - on its own for a link just captured, and for a recent link that
 *   arrived from another client, when the page is rated as an article;
 * - when asked from the card, whatever text the page has;
 * - for older links, from Settings → Link previews.
 *
 * The card says where a copy came from (an archived snapshot, a paywalled
 * page), offers to fetch it again or remove it, and explains a failure.
 * Search covers the saved text.
 *
 * Sockethub is mocked with `page.route`; service workers are blocked so
 * the routes see every request. Storage is a real Armadietto server.
 */

import type { Page } from '@playwright/test';
import {
  getInboxItems,
  putInboxFile,
  putInboxItem,
  type RsUser,
} from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

const SOCKETHUB_GLOB = 'https://sockethub.silverbucket.net/**';
const DAY = 24 * 60 * 60 * 1000;

test.use({ serviceWorkers: 'block' });

type Article = {
  title?: string;
  content: string;
  wordCount: number;
  confidence?: 'high' | 'low';
  archived?: { url: string; time: string };
  partial?: true;
};
/** What the mocked article platform answers for one page: text or a code. */
type Reply = Article | string;

const FERRY = [
  '# The slow way across',
  '',
  'The ferry leaves at seven — “nobody hurries”, says the skipper. 日本語も。',
  '',
  'Café crème à la terrasse, and [the archive](https://example.com/archive).',
].join('\n');

function ferry(extra: Partial<Article> = {}): Article {
  return {
    title: 'The slow way across',
    content: FERRY,
    wordCount: 1830,
    confidence: 'high',
    ...extra,
  };
}

/**
 * A Sockethub that offers the platforms in `platforms`. Article fetches
 * are answered per page from `replies` (looked up afresh each time, so a
 * test can change an answer), after a short delay as a real fetch takes.
 * Metadata fetches find nothing.
 */
async function routeSockethub(
  page: Page,
  replies: Record<string, Reply>,
  platforms = ['metadata', 'article'],
) {
  const seen = { articles: [] as string[] };
  await page.route(SOCKETHUB_GLOB, async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          name: 'sockethub',
          apiVersion: 5,
          platforms: platforms.map((id) => ({ id, apiVersion: 1 })),
        }),
      });
    }
    const action = request.postDataJSON() as {
      type: string;
      actor: { id: string };
      object?: { type?: string; archive?: boolean };
    };
    const line = (body: Record<string, unknown>) =>
      route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: `${JSON.stringify({ ...action, ...body })}\n`,
      });
    if (action.object?.type !== 'article') {
      return line({ object: { type: 'page', url: action.actor.id } });
    }
    const url = action.actor.id;
    seen.articles.push(url);
    // The app allows an archived copy for every fetch.
    expect(action.object.archive).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const reply = replies[url] ?? 'no-article';
    if (typeof reply === 'string') {
      return line({
        error: `Error: article fetch failed (${reply}) for ${url}: no luck`,
      });
    }
    return line({
      object: {
        type: 'article',
        url,
        title: reply.title ?? 'Untitled',
        mediaType: 'text/markdown',
        content: reply.content,
        wordCount: reply.wordCount,
        confidence: reply.confidence ?? 'high',
        source: reply.archived ? 'archive' : 'live',
        ...(reply.archived ? { archived: reply.archived } : {}),
        ...(reply.partial ? { partial: true } : {}),
      },
    });
  });
  return seen;
}

function serverFile(user: RsUser, token: string, path: string) {
  return fetch(`http://localhost:8000/storage/${user.username}/inbox/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

type Session = {
  context: Parameters<typeof seedRsSession>[0];
  freshRsUser: RsUser;
  freshRsToken: string;
  webOrigin: string;
};

async function openApp({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}: Session) {
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  return context.newPage();
}

/** The stored bookmark with this id, or undefined while it is not there. */
async function storedItem(session: Session, id: string) {
  const items = await getInboxItems(session.freshRsUser, session.freshRsToken);
  return items.find((item) => item.id === id) as
    | Record<string, unknown>
    | undefined;
}

/** A bookmark stored the way a client that fetches nothing stores it. */
async function seedBookmark(
  session: Session,
  id: string,
  extra: Record<string, unknown> = {},
) {
  await putInboxItem(session.freshRsUser, session.freshRsToken, {
    item: {
      id,
      type: 'bookmark',
      title: `Saved link ${id}`,
      url: `https://example.com/${id}`,
      description: 'A saved link.',
      siteName: 'Example',
      createdAt: new Date().toISOString(),
      ...extra,
    },
  });
}

async function openCard(page: Page, title: string) {
  const open = page.getByRole('button', { name: `Open ${title}` });
  await expect(open).toBeVisible({ timeout: 20_000 });
  // By keyboard: the card's title link sits over the middle of the button.
  await open.press('Enter');
  const dialog = page.getByRole('dialog').first();
  await expect(dialog).toBeVisible();
  return dialog;
}

test('a link typed into quick capture gets its article, which opens in the reading view', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  const page = await openApp(session);
  const url = 'https://example.com/slow-way';
  const seen = await routeSockethub(page, { [url]: ferry() });
  await page.goto(webOrigin);
  await page
    .getByRole('button', { name: 'Inbox', exact: true })
    .first()
    .click();

  const input = page.getByPlaceholder(
    'Paste a link, jot a note, or drop a file…',
  );
  await input.fill(url);
  await input.press('Enter');

  // The bookmark is stored at once; its article follows, as a file of its
  // own that the bookmark points at. The address-only title becomes the
  // article's.
  let stored: Record<string, unknown> | undefined;
  await expect
    .poll(
      async () => {
        const items = await getInboxItems(freshRsUser, freshRsToken);
        stored = items.find((item) => item.url === url);
        return stored?.articlePath;
      },
      { timeout: 30_000 },
    )
    .toMatch(/^files\/[\w-]+\.article\.md$/);
  expect(stored).toMatchObject({
    title: 'The slow way across',
    articlePath: `files/${stored?.id}.article.md`,
    articleWords: 1830,
  });
  expect(stored).not.toHaveProperty('articleChecked');
  expect(seen.articles).toEqual([url]);

  const file = await serverFile(
    freshRsUser,
    freshRsToken,
    stored?.articlePath as string,
  );
  expect(file.status).toBe(200);
  expect(file.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
  expect(new TextDecoder().decode(await file.arrayBuffer())).toBe(FERRY);

  const dialog = await openCard(page, 'The slow way across');
  const saved = dialog.getByRole('group', { name: 'Saved article' });
  await expect(saved).toContainText('Article text saved · 1,830 words');
  await expect(saved).not.toContainText('archived copy');
  await expect(saved).not.toContainText('paywall');
  await saved.getByRole('button', { name: 'Read article' }).click();

  const reader = page.getByRole('dialog', { name: 'Reading view' });
  // The title is shown once: the copy's own `#` title is not repeated.
  await expect(
    reader.getByRole('heading', { name: 'The slow way across' }),
  ).toHaveCount(1);
  await expect(reader).toContainText(
    'The ferry leaves at seven — “nobody hurries”, says the skipper. 日本語も。',
  );
  await expect(
    reader.getByRole('link', { name: 'the archive' }),
  ).toHaveAttribute('href', 'https://example.com/archive');
});

test('a page that does not read as an article is kept only when asked', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  const page = await openApp(session);
  const url = 'https://example.com/front-page';
  const seen = await routeSockethub(page, {
    [url]: {
      title: 'Front page',
      content: '# Front page\n\nTen headlines and a weather box.',
      wordCount: 80,
      confidence: 'low',
    },
  });
  await page.goto(webOrigin);
  await page
    .getByRole('button', { name: 'Inbox', exact: true })
    .first()
    .click();
  const input = page.getByPlaceholder(
    'Paste a link, jot a note, or drop a file…',
  );
  await input.fill(url);
  await input.press('Enter');

  // Looked at, nothing kept: said on the bookmark so no device asks again.
  let id = '';
  await expect
    .poll(
      async () => {
        const items = await getInboxItems(freshRsUser, freshRsToken);
        const stored = items.find((item) => item.url === url);
        id = (stored?.id as string) ?? '';
        return typeof stored?.articleChecked;
      },
      { timeout: 30_000 },
    )
    .toBe('string');
  expect(await storedItem(session, id)).not.toHaveProperty('articlePath');
  expect(
    (await serverFile(freshRsUser, freshRsToken, `files/${id}.article.md`))
      .status,
  ).toBe(404);

  const dialog = await openCard(page, url);
  const status = dialog.getByRole('status', { name: 'Article text' });
  await expect(status).toContainText(
    'No article text saved: this page doesn’t read as an article.',
  );
  await status.getByRole('button', { name: 'Save its text anyway' }).click();

  const saved = dialog.getByRole('group', { name: 'Saved article' });
  await expect(saved).toContainText('Article text saved · 80 words');
  await expect
    .poll(async () => (await storedItem(session, id))?.articleWords, {
      timeout: 20_000,
    })
    .toBe(80);
  expect(await storedItem(session, id)).not.toHaveProperty('articleChecked');
  // The text was already in hand: asking did not fetch the page again.
  expect(seen.articles).toEqual([url]);
});

test('a link that arrived from another client gets its article while the app is open; older ones wait to be asked for', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  // Shared from a phone a moment ago, and one saved long before.
  await seedBookmark(session, 'shared-today');
  await seedBookmark(session, 'saved-last-year', {
    createdAt: new Date(Date.now() - 400 * DAY).toISOString(),
  });
  // One that was looked at before and has no article: left alone.
  await seedBookmark(session, 'no-article-here', {
    articleChecked: new Date(Date.now() - DAY).toISOString(),
  });
  const page = await openApp(session);
  const seen = await routeSockethub(page, {
    'https://example.com/shared-today': ferry(),
    'https://example.com/saved-last-year': ferry({ wordCount: 900 }),
    'https://example.com/no-article-here': ferry(),
  });
  await page.goto(webOrigin);

  await expect
    .poll(
      async () => (await storedItem(session, 'shared-today'))?.articlePath,
      {
        timeout: 40_000,
      },
    )
    .toBe('files/shared-today.article.md');
  // The title the link came with was a real one: it stays.
  expect((await storedItem(session, 'shared-today'))?.title).toBe(
    'Saved link shared-today',
  );
  expect(seen.articles).toEqual(['https://example.com/shared-today']);

  // The older link is offered in Settings, with the count of links nobody
  // has looked at.
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: /^Link previews/ }).click();
  await expect(settings).toContainText(
    '1 saved link has not been checked for an article.',
  );
  await settings.getByRole('button', { name: 'Check 1 link' }).click();
  await expect(page.getByText('Saved the text of 1 of 1 link')).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(
      async () => (await storedItem(session, 'saved-last-year'))?.articleWords,
      { timeout: 20_000 },
    )
    .toBe(900);
  // Nothing left to check: the row goes away.
  await expect(
    settings.getByText('Save article text for older links'),
  ).toBeHidden();
  expect(seen.articles).toEqual([
    'https://example.com/shared-today',
    'https://example.com/saved-last-year',
  ]);
  expect(await storedItem(session, 'no-article-here')).not.toHaveProperty(
    'articlePath',
  );
});

test('the card says when the text is an archived copy of a paywalled page, and why a fetch failed', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  // Old enough that nothing is fetched until the card asks.
  const old = { createdAt: new Date(Date.now() - 90 * DAY).toISOString() };
  await seedBookmark(session, 'gone-page', old);
  const url = 'https://example.com/gone-page';
  const page = await openApp(session);
  const replies: Record<string, Reply> = { [url]: 'origin-refused' };
  const seen = await routeSockethub(page, replies);
  await page.goto(webOrigin);

  const dialog = await openCard(page, 'Saved link gone-page');
  const status = dialog.getByRole('status', { name: 'Article text' });
  await expect(status).toContainText('No article text saved');
  await status.getByRole('button', { name: 'Save article text' }).click();
  await expect(status).toContainText('Fetching the article…');
  await expect(status).toContainText(
    'No article text saved. The site refused the request.',
  );
  // Asked for and failed: nothing is written about the page.
  expect(await storedItem(session, 'gone-page')).not.toHaveProperty(
    'articleChecked',
  );

  replies[url] = ferry({
    archived: {
      url: 'https://web.archive.org/web/20240301090000/https://example.com/gone-page',
      time: '2024-03-01T09:00:00Z',
    },
    partial: true,
  });
  await status.getByRole('button', { name: 'Try again' }).click();

  const saved = dialog.getByRole('group', { name: 'Saved article' });
  await expect(saved).toContainText('Article text saved · 1,830 words');
  await expect(saved).toContainText(
    // The date is written the way this browser's language writes it.
    /From an archived copy of the page, captured [^.]*2024\./,
  );
  await expect(
    saved.getByRole('link', { name: 'archived copy' }),
  ).toHaveAttribute(
    'href',
    'https://web.archive.org/web/20240301090000/https://example.com/gone-page',
  );
  await expect(saved).toContainText(
    'The page says it is behind a paywall, so this may be only a preview.',
  );
  await expect
    .poll(async () => await storedItem(session, 'gone-page'), {
      timeout: 20_000,
    })
    .toMatchObject({
      articlePath: 'files/gone-page.article.md',
      articleArchivedAt: '2024-03-01T09:00:00Z',
      articlePartial: true,
    });
  expect(seen.articles).toEqual([url, url]);
});

test('a saved copy is replaced only when asked, and can be removed', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  const id = 'kept-article';
  const url = `https://example.com/${id}`;
  const path = `files/${id}.article.md`;
  await putInboxFile(freshRsUser, freshRsToken, {
    path,
    body: new TextEncoder().encode(FERRY),
    contentType: 'text/markdown; charset=utf-8',
  });
  await seedBookmark(session, id, {
    articlePath: path,
    articleWords: 1830,
    articleSavedAt: '2026-12-01T10:00:00.000Z',
  });
  const page = await openApp(session);
  const replies: Record<string, Reply> = { [url]: ferry() };
  const seen = await routeSockethub(page, replies);
  await page.goto(webOrigin);

  const dialog = await openCard(page, `Saved link ${id}`);
  const saved = dialog.getByRole('group', { name: 'Saved article' });
  await expect(saved).toContainText('Article text saved · 1,830 words');

  // The page still says the same: nothing to choose.
  await saved.getByRole('button', { name: 'Fetch again' }).click();
  await expect(saved).toContainText('The page’s text has not changed.');

  // The page has been cut down to a stub since. The saved text stays
  // unless the person replaces it.
  const STUB = '# The slow way across\n\nThis story has been withdrawn.';
  replies[url] = ferry({ content: STUB, wordCount: 9 });
  await saved.getByRole('button', { name: 'Fetch again' }).click();
  await expect(saved).toContainText(
    'The page now has 9 words. Your saved text stays unless you replace it.',
  );
  const fileText = async () =>
    new TextDecoder().decode(
      await (await serverFile(freshRsUser, freshRsToken, path)).arrayBuffer(),
    );
  expect(await fileText()).toBe(FERRY);
  await saved.getByRole('button', { name: 'Keep saved text' }).click();
  await expect(saved).not.toContainText('The page now has');
  expect((await storedItem(session, id))?.articleWords).toBe(1830);

  await saved.getByRole('button', { name: 'Fetch again' }).click();
  await saved.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(saved).toContainText('Article text saved · 9 words');
  await expect.poll(fileText, { timeout: 20_000 }).toBe(STUB);
  await expect
    .poll(async () => (await storedItem(session, id))?.articleWords, {
      timeout: 20_000,
    })
    .toBe(9);

  // Removing asks first, then deletes the file and the pointer. The link
  // stays, and its text is not fetched again behind the person's back.
  await saved.getByRole('button', { name: 'Remove saved text' }).click();
  await expect(saved).toContainText(
    'Remove the saved text? The link itself stays.',
  );
  await saved.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(saved).toBeHidden();
  await expect(
    dialog.getByRole('status', { name: 'Article text' }),
  ).toContainText('No article text saved');
  await expect
    .poll(
      async () => (await serverFile(freshRsUser, freshRsToken, path)).status,
      { timeout: 20_000 },
    )
    .toBe(404);
  const after = await storedItem(session, id);
  expect(after).toMatchObject({ id, url });
  expect(after).not.toHaveProperty('articlePath');
  expect(after).not.toHaveProperty('articleWords');
  expect(typeof after?.articleChecked).toBe('string');
  const fetches = seen.articles.length;
  await page.waitForTimeout(5000);
  expect(seen.articles.length).toBe(fetches);
});

test('search finds a link by words that only its saved article has', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  const id = 'searchable';
  const path = `files/${id}.article.md`;
  await putInboxFile(freshRsUser, freshRsToken, {
    path,
    body: new TextEncoder().encode(FERRY),
    contentType: 'text/markdown; charset=utf-8',
  });
  await seedBookmark(session, id, {
    articlePath: path,
    articleWords: 1830,
    articleSavedAt: '2026-12-01T10:00:00.000Z',
  });
  await seedBookmark(session, 'unrelated', {
    articleChecked: new Date().toISOString(),
  });
  const page = await openApp(session);
  await routeSockethub(page, {});
  await page.goto(
    `${webOrigin}/#/search?q=${encodeURIComponent('skipper crème')}`,
  );

  const cards = page.getByRole('region', { name: 'Matching cards' });
  await expect(
    cards.getByRole('button', { name: `Open Saved link ${id}` }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(cards).toContainText('In the saved article');
  await expect(
    cards.getByRole('button', { name: 'Open Saved link unrelated' }),
  ).toBeHidden();
});

test('nothing is fetched or offered when the service has no article platform, or copies are off', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  await seedBookmark(session, 'recent-link');
  const page = await openApp(session);
  const url = 'https://example.com/recent-link';
  // First a service that only does previews.
  const platforms = ['metadata'];
  const seen = await routeSockethub(page, { [url]: ferry() }, platforms);
  await page.goto(webOrigin);
  const dialog = await openCard(page, 'Saved link recent-link');
  await page.waitForTimeout(5000);
  await expect(
    dialog.getByRole('status', { name: 'Article text' }),
  ).toBeHidden();
  expect(seen.articles).toEqual([]);

  // Settings says why only the extension keeps copies here.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: /^Link previews/ }).click();
  await expect(settings).toContainText(
    "your link preview service can't fetch articles",
  );
  await expect(
    settings.getByText('Save article text for older links'),
  ).toBeHidden();

  // Then a service that can, with copies turned off by the person.
  await settings
    .getByRole('button', { name: 'Keep the text of saved articles' })
    .click();
  await expect
    .poll(
      async () => {
        const response = await serverFile(
          freshRsUser,
          freshRsToken,
          'config/user',
        );
        return response.ok ? (await response.json()).saveArticleText : null;
      },
      { timeout: 20_000 },
    )
    .toBe(false);
  // The same route starts offering articles: swapping routes would let a
  // background request out to the real server in between.
  platforms.push('article');
  await page.reload();
  const again = await openCard(page, 'Saved link recent-link');
  await page.waitForTimeout(5000);
  await expect(
    again.getByRole('status', { name: 'Article text' }),
  ).toBeHidden();
  expect(seen.articles).toEqual([]);
  expect(await storedItem(session, 'recent-link')).not.toHaveProperty(
    'articlePath',
  );
});

test('an app with no link waiting for its article contacts no link preview service', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  // Nothing here is waiting: a link older than the app catches up on, one
  // already looked at, and one that has its copy.
  await seedBookmark(session, 'long-ago', {
    createdAt: new Date(Date.now() - 400 * DAY).toISOString(),
  });
  await seedBookmark(session, 'looked-at', {
    articleChecked: new Date().toISOString(),
  });
  await seedBookmark(session, 'has-copy', {
    articlePath: 'files/has-copy.article.md',
    articleWords: 10,
  });
  const page = await openApp(session);
  // No route: a request would go out to the real service. Seen here first.
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('https://sockethub.silverbucket.net/')) {
      calls.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.goto(webOrigin);
  await expect(
    page.getByRole('button', { name: 'Open Saved link long-ago' }),
  ).toBeVisible({ timeout: 20_000 });
  // Longer than the catch-up waits after the items settle.
  await page.waitForTimeout(7000);
  expect(calls).toEqual([]);
});

test('a copy whose stored file cannot be read is not replaced, and the card says so', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const session = { context, freshRsUser, freshRsToken, webOrigin };
  const id = 'lost-file';
  const url = `https://example.com/${id}`;
  // The bookmark describes a copy, but storage has no such file. Writing
  // the new text over it unread is the write the sync layer would drop.
  await seedBookmark(session, id, {
    articlePath: `files/${id}.article.md`,
    articleWords: 1830,
    articleSavedAt: '2026-12-01T10:00:00.000Z',
  });
  const page = await openApp(session);
  await routeSockethub(page, { [url]: ferry({ wordCount: 900 }) });
  await page.goto(webOrigin);

  const dialog = await openCard(page, `Saved link ${id}`);
  const saved = dialog.getByRole('group', { name: 'Saved article' });
  await saved.getByRole('button', { name: 'Fetch again' }).click();
  await expect(saved).toContainText('The page now has 900 words.');
  await saved.getByRole('button', { name: 'Replace', exact: true }).click();

  // The reason is shown, not the offer again, and what the bookmark says
  // about its copy is unchanged.
  await expect(saved).toContainText(
    'The text couldn’t be saved to your storage.',
  );
  await expect(saved).not.toContainText('The page now has');
  await expect(saved).toContainText('Article text saved · 1,830 words');
  await expect(
    saved.getByRole('button', { name: 'Fetch again' }),
  ).toBeVisible();
  expect(await storedItem(session, id)).toMatchObject({
    articleWords: 1830,
    articleSavedAt: '2026-12-01T10:00:00.000Z',
  });
  expect(
    (await serverFile(freshRsUser, freshRsToken, `files/${id}.article.md`))
      .status,
  ).toBe(404);
});
