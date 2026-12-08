/**
 * Filtering by tag outside a board (#422): the Todos page in every view, a
 * collection's grid and list views, and the Inbox.
 *
 * Each list gets the same filter a board has. Picking a tag hides the rows
 * that don't carry it and the counts follow; a tag on a row is a button
 * that does the same; something added while filtering takes the active
 * tags so it stays in view. The filter is this device's view only: nothing
 * about it reaches the server.
 */

import type { InboxItem } from '@inbox-rs/rs-module';
import type { Locator, Page } from '@playwright/test';
import { getInboxFolder, getInboxItems } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

const filterBar = (page: Page) =>
  page.getByRole('group', { name: 'Filter by tag' });

async function addTodos(page: Page, titles: string[]) {
  for (const title of titles) {
    const quick = page.getByLabel('Todo title').first();
    await quick.fill(title);
    await quick.press('Enter');
    await expect(quick).toHaveValue('');
  }
}

/** The todo rows in `scope`, top to bottom. Retries: rows fade in and out. */
const expectTodos = (scope: Locator, titles: string[]) =>
  expect(scope.locator('.todo-row .title')).toHaveText(titles);

test('the Todos page filters by tag in every view, and new todos take the tag', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  test.setTimeout(120_000);
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(`${webOrigin}/#/todos`);
  await page.waitForLoadState('networkidle');

  // No tags yet: nothing to filter by.
  await addTodos(page, ['Call the plumber']);
  await expect(page.getByText('Call the plumber')).toBeVisible();
  await expect(filterBar(page)).toHaveCount(0);

  await addTodos(page, [
    'Prune the apple tree #garden #weekend',
    'Order compost #garden',
    'Tile samples #kitchen',
  ]);
  const filter = filterBar(page);
  await expect(filter).toBeVisible();

  // Plan view: everything sits in "Not planned" until a tag is picked.
  await page.getByRole('button', { name: 'Plan view' }).click();
  const unplanned = page.locator('section.horizon.unplanned');
  await expect(unplanned.locator('.horizon-count')).toHaveText('4');

  await filter.getByRole('button', { name: /#garden/ }).click();
  await expect(unplanned.locator('.horizon-count')).toHaveText('2');
  // Newest first, as the page lists them.
  await expectTodos(unplanned, ['Order compost', 'Prune the apple tree']);
  await expect(page.getByText('Call the plumber')).toHaveCount(0);
  await expect(filter.getByRole('status')).toContainText('2 of 4 todos');
  // A tag no remaining todo also carries can't be added.
  await expect(filter.getByRole('button', { name: /#kitchen/ })).toBeDisabled();

  // A tag on a row narrows further, like its chip.
  await unplanned
    .locator('.todo-row', { hasText: 'Prune the apple tree' })
    .getByRole('button', { name: '#weekend' })
    .click();
  await expectTodos(unplanned, ['Prune the apple tree']);
  await expect(filter.getByRole('status')).toContainText('1 of 4 todos');
  await filter.getByRole('button', { name: /#weekend/ }).click();
  await expectTodos(unplanned, ['Order compost', 'Prune the apple tree']);

  // The other views follow the same filter.
  await page.getByRole('button', { name: 'Board view' }).click();
  await expect(page.locator('.board')).toBeVisible();
  await expect(page.getByText('Tile samples')).toHaveCount(0);
  const tray = page.locator('.tray-group', { hasText: 'Not planned' });
  await expect(tray.locator('.col-count')).toHaveText('2');
  await page.getByRole('button', { name: 'Today view' }).click();
  await expect(filter.getByRole('status')).toContainText('2 of 4 todos');
  await expect(page.getByText('Call the plumber')).toHaveCount(0);
  await page.getByRole('button', { name: 'Calendar view' }).click();
  await expect(filter.getByRole('status')).toContainText('2 of 4 todos');
  await page.getByRole('button', { name: 'Plan view' }).click();

  // A todo added while filtering takes the tag, so it stays in view. The
  // composer says so before anything is typed.
  await expect(page.locator('.quick-hint')).toContainText('Tagged #garden');
  await addTodos(page, ['Mow the lawn']);
  await expect(
    unplanned.locator('.todo-row .title', { hasText: 'Mow the lawn' }),
  ).toBeVisible();
  await expect(filter.getByRole('status')).toContainText('3 of 5 todos');

  // So does one made in the full editor, opened from here.
  const quick = page.getByLabel('Todo title').first();
  await quick.fill('Stake the tomatoes');
  await quick.press('ControlOrMeta+Shift+Enter');
  const editor = page.getByRole('dialog', { name: 'Add Todo' });
  await expect(
    editor.getByRole('button', { name: 'Remove tag garden' }),
  ).toBeVisible();
  await editor.getByPlaceholder('What needs to be done?').press('Enter');
  await expect(editor).toHaveCount(0);
  await expect(filter.getByRole('status')).toContainText('4 of 6 todos');

  // Completing a filtered todo keeps the filter; its completed row follows.
  await unplanned
    .locator('.todo-row', { hasText: 'Order compost' })
    .getByRole('checkbox')
    .check();
  await expect(page.getByRole('button', { name: '1 completed' })).toBeVisible();

  // "No tag" shows what is left to sort; Clear brings everything back.
  await filter.getByRole('button', { name: /No tag/ }).click();
  await expectTodos(unplanned, ['Call the plumber']);
  await filter.getByRole('button', { name: 'Clear filter' }).click();
  await expect(unplanned.locator('.horizon-count')).toHaveText('5');

  // The filter survives a visit to another page (it is held for the
  // session), and is gone after a reload: it is never stored.
  await filter.getByRole('button', { name: /#kitchen/ }).click();
  await expectTodos(unplanned, ['Tile samples']);
  await page.goto(`${webOrigin}/#/inbox`);
  await page.goto(`${webOrigin}/#/todos`);
  await expect(filter.getByRole('status')).toContainText('1 of 6 todos');

  const stored = () =>
    getInboxItems(freshRsUser, freshRsToken).then((items) =>
      Object.fromEntries(
        items.map((i: InboxItem) => [String(i.title), i.tags ?? null]),
      ),
    );
  await expect.poll(stored, { timeout: 30_000 }).toEqual({
    'Call the plumber': null,
    'Prune the apple tree': ['garden', 'weekend'],
    'Order compost': ['garden'],
    'Tile samples': ['kitchen'],
    'Mow the lawn': ['garden'],
    'Stake the tomatoes': ['garden'],
  });
  // Nothing about the filter is in the synced config.
  const config = await getInboxFolder<Record<string, unknown>>(
    freshRsUser,
    freshRsToken,
    'config',
  );
  expect(JSON.stringify(config)).not.toMatch(/tagFilter|"kitchen"/);

  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(filterBar(page)).toBeVisible();
  await expect(filterBar(page).getByRole('status')).toHaveCount(0);
});

test('a collection filters by tag in its grid and list views, sharing one filter in focus mode', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  test.setTimeout(120_000);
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
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page
    .getByRole('button', { name: 'Focus on House' })
    .first()
    .click({ force: true });

  const panel = page.getByRole('dialog', { name: 'House' });
  const filter = panel.getByRole('group', { name: 'Filter by tag' });
  const todos = panel.getByRole('region', { name: 'Todos in House' });
  const refs = panel.getByRole('region', { name: 'References in House' });

  const quick = todos.getByLabel('Todo title');
  for (const title of [
    'Fix the gate #garden',
    'Regrout the tiles #kitchen',
    'Sweep the porch',
  ]) {
    await quick.fill(title);
    await quick.press('Enter');
    await expect(quick).toHaveValue('');
  }
  const capture = refs.getByPlaceholder(
    'Paste a link, jot a note, or drop a file…',
  );
  for (const note of ['Seed catalogue #garden', 'Paint colours']) {
    await capture.click();
    await capture.pressSequentially(note);
    await capture.press('Enter');
    await expect(capture).toHaveValue('');
  }
  await expect(refs.locator('article.card')).toHaveCount(2);

  // Grid: one filter narrows the todos and the references together.
  await filter.getByRole('button', { name: /#garden/ }).click();
  await expectTodos(todos, ['Fix the gate']);
  await expect(refs.locator('article.card')).toHaveCount(1);
  await expect(refs.locator('article.card')).toContainText('Seed catalogue');
  await expect(filter.getByRole('status')).toContainText('2 of 5 items');
  // The header still counts the whole collection.
  await expect(panel.locator('.header-badges')).toContainText('3 todos');
  await expect(panel.locator('.header-badges')).toContainText('2 references');

  // Added while filtering: a todo and a note both take the tag.
  await expect(todos.locator('.quick-hint')).toContainText('Tagged #garden');
  await quick.fill('Water the beds');
  await quick.press('Enter');
  await expect(quick).toHaveValue('');
  await expect(refs.locator('.capture .hint')).toContainText('Tagged #garden');
  await capture.click();
  await capture.pressSequentially('Bulb order');
  await capture.press('Enter');
  await expect(refs.locator('article.card')).toHaveCount(2);
  await expectTodos(todos, ['Fix the gate', 'Water the beds']);
  await expect(filter.getByRole('status')).toContainText('4 of 7 items');

  // A tag on a card is a button: clicking the active one clears it.
  await refs
    .locator('article.card', { hasText: 'Seed catalogue' })
    .getByRole('button', { name: '#garden' })
    .click();
  await expect(refs.locator('article.card')).toHaveCount(3);
  await expect(filter.getByRole('status')).toHaveCount(0);
  await refs
    .locator('article.card', { hasText: 'Seed catalogue' })
    .getByRole('button', { name: '#garden' })
    .click();
  await expect(refs.locator('article.card')).toHaveCount(2);

  // List view: the same filter is still on, and the rows follow it.
  await panel
    .getByRole('group', { name: 'View' })
    .getByRole('button', { name: 'List', exact: true })
    .click();
  const rows = panel.locator('ul.list li.row');
  await expect(rows).toHaveCount(4);
  await expect(
    panel.getByRole('group', { name: 'Filter by tag' }).getByRole('status'),
  ).toContainText('4 of 7 items');
  for (const hidden of [
    'Regrout the tiles',
    'Sweep the porch',
    'Paint colours',
  ]) {
    await expect(panel.getByText(hidden)).toHaveCount(0);
  }
  // A tag on a row toggles the filter here too.
  await rows.first().getByRole('button', { name: '#garden' }).click();
  await expect(rows).toHaveCount(7);
  await rows
    .filter({ hasText: 'Regrout the tiles' })
    .getByRole('button', { name: '#kitchen' })
    .click();
  await expect(rows).toHaveCount(1);

  // Back in the grid, the #kitchen filter picked in the list is what shows.
  await panel
    .getByRole('group', { name: 'View' })
    .getByRole('button', { name: 'Grid', exact: true })
    .click();
  await expectTodos(todos, ['Regrout the tiles']);
  await expect(refs).toContainText('No references match.');

  // On the Collections page each collection keeps its own filter, and a
  // fresh visit starts unfiltered.
  await panel.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(panel).toHaveCount(0);

  const stored = () =>
    getInboxItems(freshRsUser, freshRsToken).then((items) =>
      Object.fromEntries(
        items.map((i: InboxItem) => [String(i.title), i.tags ?? null]),
      ),
    );
  await expect.poll(stored, { timeout: 30_000 }).toEqual({
    'Fix the gate': ['garden'],
    'Regrout the tiles': ['kitchen'],
    'Sweep the porch': null,
    'Seed catalogue': ['garden'],
    'Paint colours': null,
    'Water the beds': ['garden'],
    'Bulb order': ['garden'],
  });
});

test('the Inbox filters by tag, and a capture made while filtering takes it', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  test.setTimeout(90_000);
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  await page.waitForLoadState('networkidle');

  const capture = page.getByPlaceholder(
    'Paste a link, jot a note, or drop a file…',
  );
  const cards = page.locator('.groups article.card');
  for (const [i, note] of [
    'Seed catalogue #garden',
    'Paint colours #kitchen',
    'Ring the bank',
  ].entries()) {
    await capture.click();
    await capture.pressSequentially(note);
    await capture.press('Enter');
    await expect(cards).toHaveCount(i + 1);
  }
  const filter = filterBar(page);
  const count = page.locator('.status-bar .status-count');
  await expect(count).toHaveText('3');

  await filter.getByRole('button', { name: /#garden/ }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Seed catalogue');
  await expect(count).toHaveText('1');
  await expect(filter.getByRole('status')).toContainText('1 of 3 items');

  // Captured while filtering: tagged, so it shows up where you are looking.
  // The bar says so before anything is typed.
  await expect(page.locator('.capture .hint')).toContainText('Tagged #garden');
  await capture.click();
  await capture.pressSequentially('Bulb order');
  await capture.press('Enter');
  await expect(cards).toHaveCount(2);
  await expect(count).toHaveText('2');

  // A tag on a card switches the filter off again.
  await cards.first().getByRole('button', { name: '#garden' }).click();
  await expect(cards).toHaveCount(4);
  await expect(count).toHaveText('4');

  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then((items) =>
          Object.fromEntries(
            items.map((i: InboxItem) => [String(i.title), i.tags ?? null]),
          ),
        ),
      { timeout: 30_000 },
    )
    .toEqual({
      'Seed catalogue': ['garden'],
      'Paint colours': ['kitchen'],
      'Ring the bank': null,
      'Bulb order': ['garden'],
    });
});
