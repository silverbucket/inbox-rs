/**
 * Filtering the Todos page by tag on a phone (#422).
 *
 * As on a board, the tags sit behind one button that opens a sheet. The
 * button and the picked tag beside it must be fully on screen, be what a
 * tap there hits, and not make the page scroll sideways. A todo added with
 * the + button while filtering takes the active tag, so it stays in view.
 */

import type { InboxItem } from '@inbox-rs/rs-module';
import type { Locator, Page } from '@playwright/test';
import { getInboxItems, putInboxItem } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

async function onScreenAndHit(page: Page, control: Locator, what: string) {
  const viewport = page.viewportSize();
  const box = await control.boundingBox();
  if (!box || !viewport) throw new Error(`${what} not laid out`);
  expect(box.x, `${what} clears the left edge`).toBeGreaterThanOrEqual(8);
  expect(
    box.x + box.width,
    `${what} clears the right edge`,
  ).toBeLessThanOrEqual(viewport.width - 8);
  expect(box.y, `${what} is below the top`).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, `${what} is above the bottom`).toBeLessThanOrEqual(
    viewport.height,
  );
  expect(box.height, `${what} takes a finger`).toBeGreaterThanOrEqual(36);
  const hit = await control.evaluate(
    (el, { x, y }) => {
      const at = document.elementFromPoint(x, y);
      return !!at && (el === at || el.contains(at));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  expect(hit, `a tap on ${what} hits it`).toBe(true);
}

const noSidewaysScroll = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test('the phone Todos page filters by tag through one button and a sheet', async ({
  context,
  webOrigin,
  freshRsUser,
  freshRsToken,
}) => {
  test.setTimeout(60_000);
  const todo = (id: string, title: string, tags?: string[]): InboxItem => ({
    id,
    type: 'todo',
    title,
    body: '',
    completed: false,
    createdAt: '2026-12-01T09:00:00.000Z',
    ...(tags ? { tags } : {}),
  });
  for (const item of [
    todo('t1', 'Fix the gate', ['garden']),
    todo('t2', 'Prune the apple tree', ['garden', 'a-rather-long-tag-name']),
    todo('t3', 'Regrout the tiles', ['kitchen']),
    todo('t4', 'Ring the bank'),
  ]) {
    await putInboxItem(freshRsUser, freshRsToken, { item });
  }
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(`${webOrigin}/#/todos`);
  await page.waitForLoadState('networkidle');
  // On a phone, Today and Plan are tabs in the bottom bar.
  const tabs = page.getByRole('navigation', { name: 'Primary (mobile)' });
  await tabs.getByRole('button', { name: /^Plan/ }).tap();

  const rows = page.locator('.todo-row .title');
  await expect(rows).toHaveCount(4, { timeout: 20_000 });

  const filter = page.getByRole('group', { name: 'Filter by tag' });
  const open = filter.getByRole('button', { name: /^Tags/ });
  await onScreenAndHit(page, open, 'the Tags button');
  // The wide-screen chip row is not what a phone shows.
  await expect(filter.getByRole('button', { name: /#kitchen/ })).toHaveCount(0);

  await open.tap();
  const sheet = page.getByRole('dialog', { name: 'Filter by tag' });
  await sheet.getByLabel(/#garden/).check();
  await expect(sheet.getByLabel(/#kitchen/)).toBeDisabled();
  await sheet.getByLabel(/#a-rather-long-tag-name/).check();
  await sheet.getByRole('button', { name: 'Show 1 todo', exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  await expect(rows).toHaveText(['Prune the apple tree']);

  // Both picked tags show beside the button, each with its own ✕, all on
  // screen, and the page doesn't scroll sideways.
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
  expect(await noSidewaysScroll(page), 'no sideways page scroll').toBe(0);

  await long.tap();
  await expect(rows).toHaveCount(2);

  // The + button adds a todo that takes the active tag: it stays in view.
  await tabs.getByRole('button', { name: 'New todo' }).tap();
  const editor = page.getByRole('dialog', { name: 'Add Todo' });
  await expect(
    editor.getByRole('button', { name: 'Remove tag garden' }),
  ).toBeVisible();
  await editor
    .getByPlaceholder('What needs to be done?')
    .fill('Water the beds');
  await editor.getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(editor).toHaveCount(0);
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Water the beds' })).toBeVisible();

  // The Today view follows the same filter.
  await tabs.getByRole('button', { name: 'Today', exact: true }).tap();
  await expect(filter.getByRole('status')).toContainText('3 of 5 todos');
  await onScreenAndHit(page, open, 'the Tags button, on Today');
  expect(await noSidewaysScroll(page), 'no sideways page scroll').toBe(0);

  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then(
          (items) =>
            items.find((i: InboxItem) => i.title === 'Water the beds')?.tags ??
            null,
        ),
      { timeout: 30_000 },
    )
    .toEqual(['garden']);
});
