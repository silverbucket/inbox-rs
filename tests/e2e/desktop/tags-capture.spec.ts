/**
 * Tags at capture time (#421).
 *
 * `#words` typed in the inbox capture bar become the note's tags, as they
 * do in the todo quick-add. Pasted text is content: a sentence or a tweet
 * has hashtags of its own, so it is stored exactly as it reads. The full
 * add form has a Tags row, and a title sent to it from a quick entry
 * arrives with its `#words` already there as tags.
 *
 * Every step is checked on the server: that is where a tag has to end up.
 */

import type { InboxItem } from '@inbox-rs/rs-module';
import { getInboxItems } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

const PLACEHOLDER = 'Paste a link, jot a note, or drop a file…';

test('the capture bar reads typed #words as tags and leaves pasted text alone', async ({
  context,
  freshRsUser,
  freshRsToken,
  webOrigin,
}) => {
  test.setTimeout(90_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: webOrigin,
  });
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(webOrigin);
  await page.waitForLoadState('networkidle');

  const capture = page.getByPlaceholder(PLACEHOLDER);
  const hint = page.locator('.capture .hint');

  // Typed: the bar says which tags the note will get before Enter.
  await capture.click();
  await capture.pressSequentially('Buy seeds #garden');
  await expect(hint).toContainText('tagged #garden');
  await capture.press('Enter');
  await expect(capture).toHaveValue('');
  const typedCard = page.locator('article.card', { hasText: 'Buy seeds' });
  await expect(typedCard).toBeVisible();
  await expect(typedCard.locator('.tag')).toHaveText(['#garden']);
  await expect(typedCard).not.toContainText('#garden #garden');

  // A tag already in use is offered while the next one is typed.
  await capture.pressSequentially('Order compost #ga');
  await expect(
    page.getByRole('listbox', { name: 'Tags' }).getByRole('option'),
  ).toHaveText([/#garden/]);
  await capture.press('Tab');
  await expect(capture).toHaveValue('Order compost #garden ');
  await capture.press('Enter');
  await expect(
    page.locator('article.card', { hasText: 'Order compost' }).locator('.tag'),
  ).toHaveText(['#garden']);

  // Pasted: a real paste from the clipboard. No tags are promised, and
  // none are taken.
  const pasted = 'Loving the new #svelte release';
  await page.evaluate((text) => navigator.clipboard.writeText(text), pasted);
  await capture.click();
  await capture.press('ControlOrMeta+V');
  await expect(capture).toHaveValue(pasted);
  await expect(hint).toContainText('Save as note');
  await expect(hint).not.toContainText('tagged');
  await capture.press('Enter');
  await expect(page.locator('article.card', { hasText: pasted })).toBeVisible();

  // A link keeps its #fragment and gets no tag.
  await capture.pressSequentially('https://example.com/page#section');
  await expect(hint).toContainText('Save bookmark');
  await capture.press('Enter');
  await expect(capture).toHaveValue('');

  const stored = () =>
    getInboxItems(freshRsUser, freshRsToken).then((items) =>
      items
        .map((i: InboxItem) => ({
          type: i.type,
          text: i.type === 'bookmark' ? i.url : 'body' in i ? i.body : '',
          tags: i.tags ?? null,
        }))
        .sort((a, b) => String(a.text).localeCompare(String(b.text))),
    );
  await expect.poll(stored, { timeout: 30_000 }).toEqual([
    { type: 'note', text: 'Buy seeds', tags: ['garden'] },
    {
      type: 'bookmark',
      text: 'https://example.com/page#section',
      tags: null,
    },
    { type: 'note', text: pasted, tags: null },
    { type: 'note', text: 'Order compost', tags: ['garden'] },
  ]);
});

test('the add form has a Tags row, and a quick entry brings its #words into it', async ({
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
  const capture = page.getByPlaceholder(PLACEHOLDER);

  // ⌘/Ctrl-Shift-Enter: the todo editor opens with the tags out of the
  // title and in the Tags row, where one more can be added.
  await capture.click();
  await capture.pressSequentially('Water the beds #garden #Weekly');
  await capture.press('ControlOrMeta+Shift+Enter');
  const todoForm = page.getByRole('dialog', { name: 'Add Todo' });
  await expect(todoForm.getByPlaceholder('What needs to be done?')).toHaveValue(
    'Water the beds',
  );
  await expect(
    todoForm.getByRole('button', { name: /^Remove tag/ }),
  ).toHaveCount(2);
  await todoForm.getByLabel('Add a tag').fill('Outside');
  await todoForm.getByLabel('Add a tag').press('Enter');
  // Enter in the Tags field adds the tag; it does not save the form.
  await expect(todoForm).toBeVisible();
  await todoForm.getByRole('button', { name: 'Remove tag weekly' }).click();
  await todoForm.getByPlaceholder('What needs to be done?').press('Enter');
  await expect(todoForm).toHaveCount(0);

  // ⌘/Ctrl-Enter: the same for a note.
  await capture.click();
  await capture.pressSequentially('Plan the borders #garden');
  await capture.press('ControlOrMeta+Enter');
  const noteForm = page.getByRole('dialog', { name: 'Add Note' });
  await expect(noteForm.getByPlaceholder('Note title')).toHaveValue(
    'Plan the borders',
  );
  await expect(
    noteForm.getByRole('button', { name: 'Remove tag garden' }),
  ).toBeVisible();
  // A tag typed but not confirmed with Enter is still kept on Save.
  await noteForm.getByLabel('Add a tag').fill('ideas');
  await noteForm.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(noteForm).toHaveCount(0);

  // The Todos quick-add's "open in the editor" shortcut does the same.
  await page.goto(`${webOrigin}/#/todos`);
  const quick = page.getByPlaceholder('Add a todo…');
  await quick.click();
  await quick.pressSequentially('Prune the roses #garden');
  await quick.press('ControlOrMeta+Shift+Enter');
  const second = page.getByRole('dialog', { name: 'Add Todo' });
  await expect(second.getByPlaceholder('What needs to be done?')).toHaveValue(
    'Prune the roses',
  );
  await expect(
    second.getByRole('button', { name: 'Remove tag garden' }),
  ).toBeVisible();
  await second.getByPlaceholder('What needs to be done?').press('Enter');
  await expect(second).toHaveCount(0);

  const stored = () =>
    getInboxItems(freshRsUser, freshRsToken).then((items) =>
      Object.fromEntries(
        items.map((i: InboxItem) => [String(i.title), i.tags ?? null]),
      ),
    );
  await expect.poll(stored, { timeout: 30_000 }).toEqual({
    'Water the beds': ['garden', 'outside'],
    'Plan the borders': ['garden', 'ideas'],
    'Prune the roses': ['garden'],
  });
});
