/**
 * Tags in the phone capture sheet (#421).
 *
 * A note typed in the sheet gets its `#words` as tags, and the sheet says
 * so before Save. The tags must reach the server.
 */

import type { InboxItem } from '@inbox-rs/rs-module';
import { getInboxItems } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

test('the capture sheet tags a typed note with its #words', async ({
  context,
  webOrigin,
  freshRsUser,
  freshRsToken,
}) => {
  test.setTimeout(60_000);
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  await page.waitForLoadState('networkidle');

  await page.getByRole('button', { name: 'Capture', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Capture' });
  const field = sheet.getByPlaceholder('Paste a link, jot a note…');
  await field.pressSequentially('Buy seeds #garden');
  const tagged = sheet.getByRole('status');
  await expect(tagged).toHaveText('Tagged #garden');
  // The line sits above the keyboard-side buttons, fully on screen.
  const box = await tagged.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error('tag line not laid out');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

  // Several lines are writing, not a title: their # is left alone.
  await field.press('Enter');
  await field.pressSequentially('#2 compost');
  await expect(tagged).toHaveCount(0);
  await field.press('Backspace');
  for (let i = 0; i < '#2 compost'.length; i++) await field.press('Backspace');
  await expect(tagged).toHaveText('Tagged #garden');

  await sheet.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  const card = page.locator('article.card', { hasText: 'Buy seeds' });
  await expect(card.locator('.tag')).toHaveText(['#garden']);

  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then((items) =>
          items.map((i: InboxItem) => ({
            title: i.title,
            tags: i.tags ?? null,
          })),
        ),
      { timeout: 30_000 },
    )
    .toEqual([{ title: 'Buy seeds', tags: ['garden'] }]);
});
