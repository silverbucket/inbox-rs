/**
 * Deleting a card whose file this device never cached (#401).
 *
 * Files under `/inbox/files/` are cached only once this device reads or
 * writes them through the RS client, and cards paint from a direct
 * authenticated fetch, which never does. So a card made on another device has
 * no local file node, and the library's cache delete skips it. The file is
 * staged on the server only, which is exactly what such a device sees.
 */

import type { BrowserContext, Page } from '@playwright/test';
import { putInboxFile, putInboxItem, type RsUser } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function serverStatus(user: RsUser, token: string, path: string) {
  return fetch(`http://localhost:8000/storage/${user.username}/inbox/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => r.status);
}

/** An image card with a thumbnail, stored by "another device". */
async function openServerOnlyImage(
  context: BrowserContext,
  user: RsUser,
  token: string,
  webOrigin: string,
  id: string,
) {
  const filePath = `files/${id}.png`;
  const thumbPath = `files/${id}.thumb.png`;
  await putInboxItem(user, token, {
    item: {
      id,
      type: 'image',
      title: 'Photo from another device',
      filePath,
      mimeType: 'image/png',
      thumbPath,
      thumbMimeType: 'image/png',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  });
  for (const path of [filePath, thumbPath]) {
    await putInboxFile(user, token, {
      path,
      body: PNG_1x1,
      contentType: 'image/png',
    });
  }
  await seedRsSession(context, user, token, { clientOrigin: webOrigin });
  const page = await context.newPage();
  await page.goto(webOrigin);
  const card = page.locator('.image-card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  // Painted, so the bytes came over the direct fetch and nothing is pending.
  await expect
    .poll(() =>
      card
        .locator('img')
        .first()
        .evaluate((el: HTMLImageElement) => el.naturalWidth)
        .catch(() => 0),
    )
    .toBeGreaterThan(0);
  return { page, card, filePath, thumbPath };
}

/** Open the card and stop at the confirmation, one click from deleting. */
async function askToDelete(page: Page) {
  await page
    .getByRole('button', { name: 'Open Photo from another device' })
    .click();
  await page.getByRole('button', { name: 'Card actions', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Delete card', exact: true })
    .click();
  return page.getByRole('button', { name: 'Delete', exact: true });
}

test('deleting a card removes a file and thumbnail this device never cached', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const id = 'e2e-delete-uncached-1';
  const { page, card, filePath, thumbPath } = await openServerOnlyImage(
    context,
    freshRsUser,
    freshRsToken,
    webOrigin,
    id,
  );

  await (await askToDelete(page)).click();
  await expect(card).toHaveCount(0);

  for (const path of [filePath, thumbPath, `items/${id}`]) {
    await expect
      .poll(() => serverStatus(freshRsUser, freshRsToken, path), {
        timeout: 20_000,
        message: `${path} is still on the server`,
      })
      .toBe(404);
  }
});

test('the card still goes when its file cannot be deleted on the server', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  const id = 'e2e-delete-uncached-offline-1';
  const { page, card } = await openServerOnlyImage(
    context,
    freshRsUser,
    freshRsToken,
    webOrigin,
    id,
  );

  const confirm = await askToDelete(page);
  // Account still connected, network gone: the server delete now fails.
  await context.setOffline(true);
  await confirm.click();

  await expect(card).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Card actions' })).toHaveCount(
    0,
  );

  // The card's own removal was queued, and reaches the server once back.
  await context.setOffline(false);
  await expect
    .poll(() => serverStatus(freshRsUser, freshRsToken, `items/${id}`), {
      timeout: 30_000,
    })
    .toBe(404);
});
