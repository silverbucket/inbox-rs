/**
 * Filtering a board by tag on a phone.
 *
 * The column strip is the only row of chips a phone board has room for, so
 * tags sit behind one button that opens a sheet. The button and the picked
 * tag beside it must be fully on screen and be what a tap there hits, and
 * the row must not make the page scroll sideways.
 */

import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

async function onScreenAndHit(page: Page, control: Locator, what: string) {
  const width = page.viewportSize()?.width ?? 0;
  const box = await control.boundingBox();
  if (!box) throw new Error(`${what} not laid out`);
  expect(box.x, `${what} clears the left edge`).toBeGreaterThanOrEqual(8);
  expect(
    box.x + box.width,
    `${what} clears the right edge`,
  ).toBeLessThanOrEqual(width - 8);
  expect(box.height, `${what} takes a finger`).toBeGreaterThanOrEqual(36);
  const hit = await control.evaluate(
    (el, [x, y]) => {
      const at = document.elementFromPoint(x, y);
      return !!at && (el === at || el.contains(at));
    },
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(hit, `a tap on ${what} hits it`).toBe(true);
}

test('a phone board filters by tag through one button and a sheet', async ({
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
  await page.goto(`${webOrigin}/#/collections`);
  await page.waitForLoadState('networkidle');

  await page
    .getByRole('button', { name: /New collection/ })
    .first()
    .click();
  await page.getByPlaceholder('e.g. Reading List').fill('House');
  await page.getByPlaceholder('e.g. Personal').fill('Home');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Actions for House' }).click();
  await page.getByRole('button', { name: 'Focus on House' }).click();
  await page
    .getByRole('group', { name: 'View' })
    .getByRole('button', { name: 'Board', exact: true })
    .click();
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click();
  await page.getByRole('button', { name: 'Create board', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New board' })).toHaveCount(0);

  const unsorted = page.locator('section.column').first();
  await unsorted.getByRole('button', { name: 'Add to Unsorted' }).click();
  const input = page.getByLabel('New card in Unsorted');
  const cards = [
    'Back fence ideas #garden',
    'Prune the apple tree #garden #a-rather-long-tag-name',
    'Tile samples #kitchen',
    'Call the electrician',
  ];
  for (const [i, title] of cards.entries()) {
    await input.fill(title);
    await input.press('Enter');
    await expect(unsorted.locator('li.card')).toHaveCount(i + 1);
  }
  await input.press('Escape');

  const filter = page.getByRole('group', { name: 'Filter by tag' });
  const open = filter.getByRole('button', { name: /^Tags/ });
  await onScreenAndHit(page, open, 'the Tags button');
  // The wide-screen chip row is not what a phone shows.
  await expect(filter.getByRole('button', { name: /#kitchen/ })).toHaveCount(0);

  await open.tap();
  const sheet = page.getByRole('dialog', { name: 'Filter by tag' });
  await sheet.getByLabel(/#garden/).check();
  // What picking another tag would leave: one card has both, none has
  // #garden and #kitchen.
  await expect(sheet.getByLabel(/#a-rather-long-tag-name/)).toBeEnabled();
  await expect(sheet.getByLabel(/#kitchen/)).toBeDisabled();
  await sheet.getByLabel(/#a-rather-long-tag-name/).check();
  await sheet.getByRole('button', { name: 'Show 1 card', exact: true }).tap();
  await expect(sheet).toHaveCount(0);

  await expect(unsorted.locator('li.card .title')).toHaveText([
    'Prune the apple tree',
  ]);
  await expect(unsorted.locator('.count')).toHaveText('1 of 4');

  // Both picked tags show beside the button, each with its own ✕, all on
  // screen, and the page still doesn't scroll sideways.
  const long = filter.getByRole('button', {
    name: 'Stop filtering by #a-rather-long-tag-name',
  });
  await onScreenAndHit(page, open, 'the Tags button, filtering');
  await onScreenAndHit(page, long, 'the long picked tag');
  await onScreenAndHit(
    page,
    filter.getByRole('button', { name: 'Stop filtering by #garden' }),
    'the picked #garden tag',
  );
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
    'no sideways page scroll',
  ).toBe(0);

  // The ✕ on a picked tag widens the filter again.
  await long.tap();
  await expect(unsorted.locator('li.card')).toHaveCount(2);
  await filter.getByRole('button', { name: 'Stop filtering by #garden' }).tap();
  await expect(unsorted.locator('li.card')).toHaveCount(4);
});
