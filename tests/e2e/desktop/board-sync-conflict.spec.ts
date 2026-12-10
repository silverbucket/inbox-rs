/**
 * A board made on a device with an out-of-date copy of the settings
 * survives another device saving those settings first.
 *
 * The board is created while this device is offline, which also switches
 * the collection to its Board view in `config/app`; meanwhile "another
 * device" saves `config/app` straight to the server. On reconnect the
 * server refuses this device's save (412) and remoteStorage hands back the
 * server's copy. Both edits must end up on the server and on screen.
 */

import type { ColumnSet } from '@inbox-rs/rs-module';
import {
  ARMADIETTO_ORIGIN,
  getInboxFolder,
  type RsUser,
} from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

type Config = Record<string, unknown> & {
  collectionViews?: Record<string, string>;
};

function configUrl(user: RsUser) {
  return `${ARMADIETTO_ORIGIN}/storage/${user.username}/inbox/config/app`;
}

async function serverConfig(user: RsUser, token: string): Promise<Config> {
  const r = await fetch(configUrl(user), {
    headers: { Authorization: `Bearer ${token}` },
  });
  return r.ok ? ((await r.json()) as Config) : {};
}

test('a board made offline survives another device saving settings first', async ({
  context,
  freshRsUser: user,
  freshRsToken: token,
  webOrigin,
}) => {
  test.setTimeout(90_000);
  await seedRsSession(context, user, token, { clientOrigin: webOrigin });
  const page = await context.newPage();
  const stamp = Date.now();
  const name = `Films ${stamp}`;
  const setName = `Watch ${stamp}`;

  await page.goto(`${webOrigin}/#/collections`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'New collection' }).first().click();
  await page.getByPlaceholder('e.g. Reading List').fill(name);
  const newGroup = page.getByPlaceholder('e.g. Personal');
  if (await newGroup.isVisible()) await newGroup.fill(`Home ${stamp}`);
  await page.keyboard.press('Enter');
  const focus = page.getByRole('button', { name: `Focus on ${name}` });
  await expect(focus).toBeVisible();
  // This device's copy of the settings is on the server and in sync.
  await expect
    .poll(async () => Object.keys(await serverConfig(user, token)).length, {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');

  // Offline: set up a board. It is saved on this device only.
  await context.setOffline(true);
  await focus.click();
  await page
    .getByRole('group', { name: 'View' })
    .getByRole('button', { name: 'Board', exact: true })
    .click();
  await page.getByRole('button', { name: 'Blank', exact: true }).click();
  await page.locator('#set-name').fill(setName);
  await page
    .getByRole('textbox', { name: 'Column name' })
    .first()
    .fill('Tonight');
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await expect(page.getByText('Tonight', { exact: true })).toBeVisible();

  // Meanwhile another device saves the settings.
  const other = { ...(await serverConfig(user, token)), todosView: 'calendar' };
  const put = await fetch(configUrl(user), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(other),
  });
  expect(put.ok).toBe(true);

  // Back online: this device's save is refused, then merged and saved.
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect
    .poll(
      async () => {
        const c = await serverConfig(user, token);
        const sets = await getInboxFolder<ColumnSet>(user, token, 'boards');
        return {
          todosView: c.todosView,
          views: Object.values(c.collectionViews ?? {}),
          boards: sets.map((s) => s.name),
        };
      },
      { timeout: 45_000 },
    )
    .toEqual({ todosView: 'calendar', views: ['board'], boards: [setName] });
  await expect(page.getByText('Tonight', { exact: true })).toBeVisible();
});
