/**
 * A bookmark's saved article copy.
 *
 * The browser extension stores the article as a markdown file of its own,
 * with a direct PUT, and points the bookmark at it. The web app has then
 * never held the file: everything here is staged on the server the same
 * way, which is what any device other than the saving browser sees.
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

const TITLE = 'The slow way across';
// Text the binary-file read path would corrupt: characters above U+00FF,
// and (second paragraph) accented text with none above it.
const ARTICLE = [
  'The ferry leaves at seven — “nobody hurries”, says the skipper. 日本語も。',
  '',
  'Café crème à la terrasse.',
  '',
  'See [the archive](https://example.com/archive) for older crossings.',
  '',
  '| Day | Sailings |',
  '| --- | --- |',
  '| Monday | 4 |',
].join('\n');

function serverFile(user: RsUser, token: string, path: string) {
  return fetch(`http://localhost:8000/storage/${user.username}/inbox/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** A bookmark with an article copy, stored the way the extension stores it. */
async function seedArticleBookmark(user: RsUser, token: string, id: string) {
  const articlePath = `files/${id}.article.md`;
  await putInboxFile(user, token, {
    path: articlePath,
    body: new TextEncoder().encode(ARTICLE),
    contentType: 'text/markdown; charset=utf-8',
  });
  await putInboxItem(user, token, {
    item: {
      id,
      type: 'bookmark',
      title: TITLE,
      url: 'https://example.com/slow-way',
      body: 'My own note about this link.',
      articlePath,
      articleWords: 1830,
      articleSavedAt: '2026-12-01T10:00:00.000Z',
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  });
  return articlePath;
}

async function openCard(page: Page) {
  const open = page.getByRole('button', { name: `Open ${TITLE}` });
  await expect(open).toBeVisible({ timeout: 20_000 });
  // By keyboard: the card's title link sits over the middle of the button.
  await open.press('Enter');
  const dialog = page.getByRole('dialog').first();
  await expect(dialog).toBeVisible();
  return dialog;
}

test('a saved article opens in the reading view, exactly as it was stored', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  await seedArticleBookmark(freshRsUser, freshRsToken, 'e2e-article-read-1');
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  const dialog = await openCard(page);

  const saved = dialog.getByRole('group', { name: 'Saved article' });
  await expect(saved).toContainText('Article text saved');
  await expect(saved).toContainText('1,830 words');
  // The person's own note is still the card's text, not the article.
  await expect(dialog).toContainText('My own note about this link.');
  await expect(dialog).not.toContainText('The ferry leaves at seven');

  const read = saved.getByRole('button', { name: 'Read article' });
  await read.click();

  const reader = page.getByRole('dialog', { name: 'Reading view' });
  await expect(reader.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(reader).toContainText(
    'The ferry leaves at seven — “nobody hurries”, says the skipper. 日本語も。',
  );
  await expect(reader).toContainText('Café crème à la terrasse.');
  await expect(reader).not.toContainText('My own note');
  await expect(
    reader.getByRole('link', { name: 'the archive' }),
  ).toHaveAttribute('href', 'https://example.com/archive');
  await expect(reader.getByRole('cell', { name: 'Monday' })).toBeVisible();

  // Escape closes the reading view only: the card is still open, and focus
  // is back on the button that opened the article.
  await page.keyboard.press('Escape');
  await expect(reader).toBeHidden();
  await expect(saved).toBeVisible();
  await expect(read).toBeFocused();
});

test('editing the card keeps its article, and deleting the card deletes it', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const id = 'e2e-article-edit-delete-1';
  const articlePath = await seedArticleBookmark(freshRsUser, freshRsToken, id);
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  const dialog = await openCard(page);

  // An edit to the card's own fields reaches the server with the pointer.
  const title = dialog.getByRole('textbox', { name: 'Title' });
  await title.fill(`${TITLE}, revisited`);
  await expect
    .poll(
      async () =>
        (await getInboxItems(freshRsUser, freshRsToken)).find(
          (item) => item.id === id,
        ),
      { timeout: 20_000 },
    )
    .toMatchObject({
      title: `${TITLE}, revisited`,
      articlePath,
      articleWords: 1830,
    });
  await expect(
    dialog.getByRole('button', { name: 'Read article' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Card actions', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Delete card', exact: true })
    .click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();

  for (const path of [articlePath, `items/${id}`]) {
    await expect
      .poll(
        async () => (await serverFile(freshRsUser, freshRsToken, path)).status,
        { timeout: 20_000, message: `${path} is still on the server` },
      )
      .toBe(404);
  }
});

test('the setting that tells the extension to keep article text is on, and can be turned off', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  await expect(page.getByRole('button', { name: 'Inbox' }).first()).toBeVisible(
    { timeout: 20_000 },
  );

  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: /^Link previews/ }).click();
  const toggle = settings.getByRole('button', {
    name: 'Keep the text of saved articles',
  });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  // A failed read must not pass for "the key is gone".
  const storedSetting = async () => {
    const response = await serverFile(freshRsUser, freshRsToken, 'config/user');
    if (!response.ok) return `unreadable (HTTP ${response.status})`;
    return (await response.json()).saveArticleText;
  };

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(storedSetting, { timeout: 20_000 }).toBe(false);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(storedSetting, { timeout: 20_000 }).toBeUndefined();
});
