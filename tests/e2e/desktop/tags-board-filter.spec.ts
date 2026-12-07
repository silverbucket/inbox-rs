/**
 * Tags, from typing one to filtering a board by it.
 *
 * `#words` in a card's title become its tags, a tag already in use is
 * offered as it is typed, a board narrows to the cards carrying the picked
 * tags, a card added while filtering takes those tags, and the Tags row on
 * an open card edits them. Every step is checked on the server too: tags
 * are stored on the item, as names.
 */

import type { Page } from '@playwright/test';
import { getInboxItems } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

const column = (page: Page, name: string) =>
  page.locator('section.column', {
    has: page.getByRole('heading', { name, exact: true }),
  });

async function addCards(page: Page, name: string, titles: string[]) {
  const col = column(page, name);
  await col.getByRole('button', { name: `Add to ${name}` }).click();
  const input = page.getByLabel(`New card in ${name}`);
  const before = await col.locator('li.card').count();
  for (const [i, title] of titles.entries()) {
    await input.fill(title);
    await input.press('Enter');
    await expect(col.locator('li.card')).toHaveCount(before + i + 1);
  }
  await input.press('Escape');
}

const titles = (page: Page, name: string) =>
  column(page, name).locator('li.card .title').allTextContents();

test('tags typed in titles filter a board, and stick to new cards', async ({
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
  await page.goto(`${webOrigin}/#/collections`);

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
  await page
    .getByRole('group', { name: 'View' })
    .getByRole('button', { name: 'Board', exact: true })
    .click();
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click();
  await page.getByRole('button', { name: 'Create board', exact: true }).click();

  // A board with no tags offers nothing to filter by.
  const filter = page.getByRole('group', { name: 'Filter by tag' });
  await expect(column(page, 'Unsorted')).toBeVisible();
  await expect(filter).toHaveCount(0);

  await addCards(page, 'Unsorted', [
    'Back fence ideas #garden',
    'Tile samples #kitchen',
    'Call the electrician',
  ]);
  await addCards(page, 'Idea', ['Prune the apple tree #garden #weekend']);

  // The #words left the titles and show as tags on the cards.
  expect(await titles(page, 'Unsorted')).toEqual([
    'Back fence ideas',
    'Tile samples',
    'Call the electrician',
  ]);
  await expect(column(page, 'Idea').locator('li.card button.tag')).toHaveText([
    '#garden',
    '#weekend',
  ]);

  // A tag already in use is offered while it is typed. Tab completes it;
  // Enter alone still just adds the card, with the tag as typed.
  const idea = column(page, 'Idea');
  await idea.getByRole('button', { name: 'Add to Idea' }).click();
  const input = page.getByLabel('New card in Idea');
  await input.pressSequentially('Compost bin #ga');
  const options = page.getByRole('listbox', { name: 'Tags' });
  await expect(options.getByRole('option')).toHaveText([/#garden/]);
  await input.press('Tab');
  await expect(input).toHaveValue('Compost bin #garden ');
  // The arrow keys choose among several, and Enter takes the chosen one.
  // Here: the second of the tags not already in the title.
  await input.pressSequentially('#');
  await expect(options.getByRole('option')).toHaveText([
    /#kitchen/,
    /#weekend/,
  ]);
  await input.press('ArrowDown');
  await input.press('ArrowDown');
  await expect(options.getByRole('option').nth(1)).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await input.press('Enter');
  await expect(input).toHaveValue('Compost bin #garden #weekend ');
  await expect(idea.locator('li.card')).toHaveCount(1);
  await input.press('Enter');
  await expect(idea.locator('li.card')).toHaveCount(2);

  // Until a suggestion is chosen, Enter adds the card with the tag as
  // typed: a new tag that starts like an existing one is not replaced.
  await input.pressSequentially('Seedlings #gard');
  await expect(options.getByRole('option')).toHaveText([/#garden/]);
  await input.press('Enter');
  await expect(idea.locator('li.card')).toHaveCount(3);
  await expect(
    idea.locator('li.card', { hasText: 'Seedlings' }).locator('button.tag'),
  ).toHaveText(['#gard']);
  await input.press('Escape');

  // Pick #garden: other cards leave, and each column says how many it hides.
  await filter.getByRole('button', { name: /#garden/ }).click();
  expect(await titles(page, 'Unsorted')).toEqual(['Back fence ideas']);
  expect(await titles(page, 'Idea')).toEqual([
    'Prune the apple tree',
    'Compost bin',
  ]);
  await expect(column(page, 'Unsorted').locator('.count')).toHaveText('1 of 3');
  await expect(filter.getByRole('status')).toContainText('3 of 6 cards');
  // A tag no remaining card also has can't be added to the filter.
  await expect(filter.getByRole('button', { name: /#kitchen/ })).toBeDisabled();

  // A second tag narrows further; clicking it on a card works like its chip.
  await column(page, 'Idea')
    .locator('li.card button.tag', { hasText: '#weekend' })
    .first()
    .click();
  expect(await titles(page, 'Idea')).toEqual([
    'Prune the apple tree',
    'Compost bin',
  ]);
  await expect(column(page, 'Unsorted')).toContainText('No cards here match.');
  await filter.getByRole('button', { name: /#weekend/ }).click();

  // A card added while filtering by #garden gets #garden, so it stays.
  await addCards(page, 'Unsorted', ['Mow the lawn']);
  expect(await titles(page, 'Unsorted')).toEqual([
    'Back fence ideas',
    'Mow the lawn',
  ]);

  // "No tag" shows what is left to sort out.
  await filter.getByRole('button', { name: /No tag/ }).click();
  expect(await titles(page, 'Unsorted')).toEqual(['Call the electrician']);
  expect(await titles(page, 'Idea')).toEqual([]);
  await filter.getByRole('button', { name: 'Clear filter' }).click();
  await expect(column(page, 'Unsorted').locator('li.card')).toHaveCount(4);

  // The Tags row on an open card adds and removes tags.
  await column(page, 'Unsorted')
    .locator('li.card', { hasText: 'Call the electrician' })
    .locator('button.open')
    .click();
  const card = page.locator('.modal');
  await card.getByLabel('Add a tag').fill('Urgent');
  await card.getByLabel('Add a tag').press('Enter');
  await card.getByLabel('Add a tag').fill('kitchen');
  await card.getByLabel('Add a tag').press('Enter');
  await card.getByRole('button', { name: 'Remove tag urgent' }).click();
  await expect(card.getByRole('button', { name: /^Remove tag/ })).toHaveCount(
    1,
  );
  await card.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(
    column(page, 'Unsorted')
      .locator('li.card', { hasText: 'Call the electrician' })
      .locator('button.tag'),
  ).toHaveText(['#kitchen']);

  // The server holds the tags on each item, as plain names.
  const stored = () =>
    getInboxItems(freshRsUser, freshRsToken).then((items) =>
      Object.fromEntries(
        items.map((i) => [
          String(i.title),
          (i as { tags?: string[] }).tags ?? null,
        ]),
      ),
    );
  await expect.poll(stored, { timeout: 30_000 }).toEqual({
    'Back fence ideas': ['garden'],
    'Tile samples': ['kitchen'],
    'Call the electrician': ['kitchen'],
    'Prune the apple tree': ['garden', 'weekend'],
    'Compost bin': ['garden', 'weekend'],
    Seedlings: ['gard'],
    'Mow the lawn': ['garden'],
  });

  // After a reload the tags are still there, and the filter (this device's
  // view, never stored) is not.
  await page.reload();
  await expect(column(page, 'Unsorted').locator('li.card')).toHaveCount(4);
  await expect(
    page
      .getByRole('group', { name: 'Filter by tag' })
      .getByRole('button', { name: /#garden/ }),
  ).toHaveAttribute('aria-pressed', 'false');

  // Search finds a card by its tag.
  await page.goto(`${webOrigin}/#/search`);
  await page.getByRole('searchbox').fill('#weekend');
  await expect(
    page.getByRole('heading', { name: 'Prune the apple tree' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tile samples' })).toHaveCount(
    0,
  );
});

test('Settings renames a tag on every card, merging into one that exists', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(`${webOrigin}/#/todos`);

  const quick = page.getByLabel('Todo title').first();
  for (const title of [
    'Order handles #buy #kitchen',
    'Seed potatoes #buy',
    'Regrout #kitchen',
  ]) {
    await quick.fill(title);
    await quick.press('Enter');
    await expect(quick).toHaveValue('');
  }
  await expect(page.locator('.todo-row .tag')).toHaveCount(4);

  await page.getByRole('button', { name: /^User menu/ }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: /^Tags/ }).click();
  await settings.getByRole('button', { name: 'Rename #buy' }).click();
  await settings.getByLabel('New name for #buy').fill('Kitchen');
  await expect(settings).toContainText('#kitchen already exists on 2 cards');
  await settings.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(
    settings.getByRole('button', { name: 'Rename #buy' }),
  ).toHaveCount(0);
  await expect(settings).toContainText('3 cards');

  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then((items) =>
          Object.fromEntries(
            items.map((i) => [
              String(i.title),
              (i as { tags?: string[] }).tags,
            ]),
          ),
        ),
      { timeout: 30_000 },
    )
    .toEqual({
      'Order handles': ['kitchen'],
      'Seed potatoes': ['kitchen'],
      Regrout: ['kitchen'],
    });

  await settings.getByRole('button', { name: 'Remove #kitchen' }).click();
  await settings.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(settings).toContainText('No tags yet');
  await expect
    .poll(
      () =>
        getInboxItems(freshRsUser, freshRsToken).then(
          (items) => items.filter((i) => 'tags' in i).length,
        ),
      { timeout: 30_000 },
    )
    .toBe(0);
});
