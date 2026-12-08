/**
 * Tags where a phone captures (#421).
 *
 * A note typed in the capture sheet gets its `#words` as tags, and the
 * sheet says so before Save. While a `#word` is typed, the tags already in
 * use are offered in a row right under the text (a list hung under a field
 * that fills the screen would be behind the keyboard), in the sheet and in
 * the quick capture app, which reads them from storage itself.
 *
 * The tags must reach the server.
 */

import type { InboxItem } from '@inbox-rs/rs-module';
import type { Locator, Page } from '@playwright/test';
import {
  ARMADIETTO_ORIGIN,
  getInboxItems,
  putInboxItem,
} from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

/** A card already in storage, carrying the tag the tests expect offered. */
const tagged: InboxItem = {
  id: 'tagged-earlier',
  type: 'note',
  title: 'Seed catalogue',
  body: 'Seed catalogue',
  tags: ['garden'],
  createdAt: '2026-11-01T10:00:00.000Z',
};

/** The control is whole on screen, big enough for a finger, and what a tap
    at its middle lands on. */
async function onScreenAndHit(page: Page, control: Locator, what: string) {
  const viewport = page.viewportSize();
  const box = await control.boundingBox();
  if (!box || !viewport) throw new Error(`${what} not laid out`);
  expect(box.x, `${what} clears the left edge`).toBeGreaterThanOrEqual(0);
  expect(
    box.x + box.width,
    `${what} clears the right edge`,
  ).toBeLessThanOrEqual(viewport.width);
  expect(
    box.y + box.height,
    `${what} clears the bottom edge`,
  ).toBeLessThanOrEqual(viewport.height);
  expect(box.height, `${what} takes a finger`).toBeGreaterThanOrEqual(40);
  const hit = await control.evaluate(
    (el, { x, y }) => {
      const at = document.elementFromPoint(x, y);
      return !!at && (el === at || el.contains(at));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  expect(hit, `a tap on ${what} hits it`).toBe(true);
}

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

test('the capture sheet offers the tags in use, and a tap takes one', async ({
  context,
  webOrigin,
  freshRsUser,
  freshRsToken,
}) => {
  test.setTimeout(60_000);
  await putInboxItem(freshRsUser, freshRsToken, { item: tagged });
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  await page.waitForLoadState('networkidle');
  await expect(
    page.locator('article.card', { hasText: 'Seed catalogue' }),
  ).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: 'Capture', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Capture' });
  const field = sheet.getByPlaceholder('Paste a link, jot a note…');
  const offers = sheet.getByRole('listbox', { name: 'Tags' });

  await field.pressSequentially('Order compost');
  await expect(offers).toHaveCount(0);
  await field.pressSequentially(' #ga');
  const offer = offers.getByRole('option', { name: /#garden/ });
  await expect(offer).toBeVisible();
  await onScreenAndHit(page, offer, 'the offered tag');
  // In the flow of the sheet, between the text and the buttons: not laid
  // over either, and not making the sheet scroll sideways.
  const [fieldBox, offerBox, saveRow] = await Promise.all([
    field.boundingBox(),
    offers.boundingBox(),
    sheet.getByRole('button', { name: 'Attach file' }).boundingBox(),
  ]);
  if (!fieldBox || !offerBox || !saveRow) throw new Error('not laid out');
  expect(offerBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height - 1);
  expect(offerBox.y + offerBox.height).toBeLessThanOrEqual(saveRow.y + 1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await offer.tap();
  await expect(field).toHaveValue('Order compost #garden ');
  // The caret is back in the text, so typing goes on where it left off.
  await expect(field).toBeFocused();
  await expect(offers).toHaveCount(0);
  await expect(sheet.getByRole('status')).toHaveText('Tagged #garden');

  // Several lines are not read for tags, so none are offered either.
  await field.press('Enter');
  await field.pressSequentially('#ga');
  await expect(offers).toHaveCount(0);
  for (let i = 0; i < '#ga'.length + 1; i++) await field.press('Backspace');

  await sheet.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then((items) =>
          items
            .map((i: InboxItem) => ({ title: i.title, tags: i.tags ?? null }))
            .sort((a, b) => String(a.title).localeCompare(String(b.title))),
        ),
      { timeout: 30_000 },
    )
    .toEqual([
      { title: 'Order compost', tags: ['garden'] },
      { title: 'Seed catalogue', tags: ['garden'] },
    ]);
});

test('the quick capture app offers the tags in use, read from storage', async ({
  context,
  webOrigin,
  freshRsUser,
  freshRsToken,
}) => {
  test.setTimeout(60_000);
  await putInboxItem(freshRsUser, freshRsToken, { item: tagged });
  // The capture app keeps its own connection, apart from the main app's.
  await context.addInitScript(
    (config) => {
      localStorage.setItem('inbox-rs-capture:config', JSON.stringify(config));
    },
    {
      userAddress: freshRsUser.address,
      token: freshRsToken,
      href: `${ARMADIETTO_ORIGIN}/storage/${freshRsUser.username}`,
    },
  );
  const page = await context.newPage();
  await page.goto(`${webOrigin}/capture/`);

  const field = page.getByLabel('Capture text');
  const offers = page.getByRole('listbox', { name: 'Tags' });
  // The tags are read in the background after the app opens: the offer
  // appears once they are in, without anything being retyped.
  await field.pressSequentially('Order compost #ga');
  const offer = offers.getByRole('option', { name: /#garden/ });
  await expect(offer).toBeVisible({ timeout: 30_000 });
  await onScreenAndHit(page, offer, 'the offered tag');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await offer.tap();
  await expect(field).toHaveValue('Order compost #garden ');
  await expect(field).toBeFocused();
  await page.getByRole('button', { name: 'Send to inbox' }).tap();

  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then((items) =>
          items
            .map((i: InboxItem) => ({ title: i.title, tags: i.tags ?? null }))
            .sort((a, b) => String(a.title).localeCompare(String(b.title))),
        ),
      { timeout: 30_000 },
    )
    .toEqual([
      { title: 'Order compost', tags: ['garden'] },
      { title: 'Seed catalogue', tags: ['garden'] },
    ]);

  // What was read is kept, so the next visit offers the tag at once, and
  // forgotten with the connection.
  const remembered = () =>
    page.evaluate(() => localStorage.getItem('inbox-rs-capture:tag-names'));
  expect(await remembered()).toContain('garden');
});
