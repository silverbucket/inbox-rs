/**
 * Global search: the `#/search?q=` page, the header button, the `/` and
 * ⌘/Ctrl+K shortcut, and results drawn from every surface (inbox cards,
 * filed references, todos).
 *
 * Items are seeded straight into storage before the app connects, so the
 * results here reflect a real sync round-trip rather than local state.
 */

import type { InboxItem } from '@inbox-rs/rs-module';
import { putInboxItem } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import {
  assertNoConsoleErrors,
  attachConsoleCapture,
  seedRsSession,
} from '../helpers/pwa';

const SEEDED: InboxItem[] = [
  {
    id: 'search-note-1',
    type: 'note',
    title: 'Sourdough starter log',
    body: 'fed the starter with rye flour, very bubbly',
    createdAt: '2026-08-01T10:00:00.000Z',
  },
  {
    id: 'search-todo-1',
    type: 'todo',
    title: 'Bake sourdough on Saturday',
    completed: false,
    createdAt: '2026-08-02T10:00:00.000Z',
  },
  {
    id: 'search-note-2',
    type: 'note',
    title: 'Garden watering schedule',
    body: 'tomatoes every other day',
    createdAt: '2026-08-03T10:00:00.000Z',
  },
];

test.describe('search', () => {
  test('finds seeded cards and todos, and mirrors the query in the URL', async ({
    browser,
    freshRsUser,
    freshRsToken,
    webOrigin,
  }) => {
    for (const item of SEEDED) {
      await putInboxItem(freshRsUser, freshRsToken, { item });
    }
    const context = await browser.newContext();
    await seedRsSession(context, freshRsUser, freshRsToken, {
      clientOrigin: webOrigin,
    });
    const page = await context.newPage();
    const log = attachConsoleCapture(page);
    await page.goto(webOrigin);
    await page.waitForLoadState('networkidle');

    // Wait for the sync to land before searching, so an empty result can't
    // be mistaken for "not synced yet".
    await expect(page.getByText('Sourdough starter log')).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(/#\/search$/);
    const box = page.getByRole('searchbox', { name: 'Search' });
    await expect(box).toBeFocused();

    await box.fill('sourdough');
    await expect(page).toHaveURL(/#\/search\?q=sourdough$/);

    // One todo (its own section) and one card; the garden note stays out.
    const todos = page.getByRole('region', { name: 'Matching todos' });
    const cards = page.getByRole('region', { name: 'Matching cards' });
    await expect(todos.getByText('Bake sourdough on Saturday')).toBeVisible();
    await expect(cards.getByText('Sourdough starter log')).toBeVisible();
    await expect(page.getByText('Garden watering schedule')).toHaveCount(0);
    await expect(page.getByRole('status')).toContainText('2 results');

    // Body text matches too, and the header button reads as the current page.
    await box.fill('rye flour');
    await expect(cards.getByText('Sourdough starter log')).toBeVisible();
    await expect(todos).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Search', exact: true }),
    ).toHaveAttribute('aria-current', 'page');

    // A miss says so rather than showing a blank page.
    await box.fill('zeppelin');
    await expect(page.getByText('Nothing matches “zeppelin”')).toBeVisible();

    // Escape exits search.
    await box.press('Escape');
    await expect(page).toHaveURL(/#\/?$/);

    assertNoConsoleErrors(log);
    await context.close();
  });

  test('folds completed and archived matches below the live ones', async ({
    browser,
    freshRsUser,
    freshRsToken,
    webOrigin,
  }) => {
    const closed: InboxItem[] = [
      {
        id: 'search-todo-done',
        type: 'todo',
        title: 'Buy sourdough flour',
        completed: true,
        completedAt: '2026-08-05T10:00:00.000Z',
        createdAt: '2026-08-04T10:00:00.000Z',
      },
      {
        id: 'search-note-archived',
        type: 'note',
        title: 'Old sourdough recipe',
        body: 'superseded',
        archived: true,
        archivedAt: '2026-08-05T10:00:00.000Z',
        createdAt: '2026-08-04T11:00:00.000Z',
      },
    ];
    for (const item of [...SEEDED, ...closed]) {
      await putInboxItem(freshRsUser, freshRsToken, { item });
    }
    const context = await browser.newContext();
    await seedRsSession(context, freshRsUser, freshRsToken, {
      clientOrigin: webOrigin,
    });
    const page = await context.newPage();
    await page.goto(`${webOrigin}/#/search?q=sourdough`);
    await page.waitForLoadState('networkidle');

    const todos = page.getByRole('region', { name: 'Matching todos' });
    const cards = page.getByRole('region', { name: 'Matching cards' });
    const closedRegion = page.getByRole('region', {
      name: 'Completed or archived matches',
    });
    const fold = closedRegion.getByRole('button', {
      name: '2 completed or archived',
    });

    // All four match, but only the two live ones are listed.
    await expect(fold).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('status')).toContainText('4 results');
    await expect(todos.getByText('Bake sourdough on Saturday')).toBeVisible();
    await expect(cards.getByText('Sourdough starter log')).toBeVisible();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('Buy sourdough flour')).toHaveCount(0);
    await expect(page.getByText('Old sourdough recipe')).toHaveCount(0);

    // The fold sits under both live sections.
    const foldTop = (await fold.boundingBox())?.y ?? 0;
    const cardsBox = await cards.boundingBox();
    expect(foldTop).toBeGreaterThanOrEqual(
      (cardsBox?.y ?? 0) + (cardsBox?.height ?? 0),
    );

    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(closedRegion.getByText('Buy sourdough flour')).toBeVisible();
    await expect(closedRegion.getByText('Old sourdough recipe')).toBeVisible();

    await context.close();
  });

  test('deep link runs the search on load and reload', async ({
    browser,
    freshRsUser,
    freshRsToken,
    webOrigin,
  }) => {
    for (const item of SEEDED) {
      await putInboxItem(freshRsUser, freshRsToken, { item });
    }
    const context = await browser.newContext();
    await seedRsSession(context, freshRsUser, freshRsToken, {
      clientOrigin: webOrigin,
    });
    const page = await context.newPage();
    await page.goto(`${webOrigin}/#/search?q=garden+watering`);
    await page.waitForLoadState('networkidle');

    const box = page.getByRole('searchbox', { name: 'Search' });
    await expect(box).toHaveValue('garden watering');
    await expect(page.getByText('Garden watering schedule')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('Sourdough starter log')).toHaveCount(0);

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(box).toHaveValue('garden watering');
    await expect(page.getByText('Garden watering schedule')).toBeVisible({
      timeout: 15_000,
    });

    await context.close();
  });

  test('keyboard shortcuts open search from other pages', async ({
    connectedPage,
    webOrigin,
  }) => {
    await connectedPage.goto(`${webOrigin}/#/todos`);
    await connectedPage.waitForLoadState('networkidle');
    await expect(
      connectedPage.getByRole('button', { name: 'Todos' }).first(),
    ).toHaveAttribute('aria-current', 'page');

    // ⌘/Ctrl+K from the page body (nothing focused).
    await connectedPage.locator('body').click({ position: { x: 5, y: 5 } });
    await connectedPage.keyboard.press('ControlOrMeta+k');
    await expect(connectedPage).toHaveURL(/#\/search$/);
    const box = connectedPage.getByRole('searchbox', { name: 'Search' });
    await expect(box).toBeFocused();
    // The keystroke that opened the page must not land in the field.
    await expect(box).toHaveValue('');

    // ⌘/Ctrl+K works even while the inbox capture bar holds focus (it
    // autofocuses, empty, on that page).
    await connectedPage
      .getByRole('button', { name: 'Inbox', exact: true })
      .first()
      .click();
    const capture = connectedPage.getByPlaceholder(
      'Paste a link, jot a note, or drop a file…',
    );
    await expect(capture).toBeFocused();
    await connectedPage.keyboard.press('ControlOrMeta+k');
    await expect(connectedPage).toHaveURL(/#\/search$/);
    await expect(box).toBeFocused();

    // The shortcut still navigates with a draft, and Escape restores it.
    await connectedPage
      .getByRole('button', { name: 'Inbox', exact: true })
      .first()
      .click();
    await capture.fill('half-written thought');
    await connectedPage.keyboard.press('ControlOrMeta+k');
    await expect(connectedPage).toHaveURL(/#\/search$/);
    await expect(box).toBeFocused();
    await connectedPage.keyboard.press('Escape');
    await expect(connectedPage).toHaveURL(/#\/?$/);
    await expect(capture).toHaveValue('half-written thought');
    // Remounting the capture field can place the caret at the start of the
    // restored draft. Put it at the end before testing punctuation input.
    await capture.press('End');
    // Unmodified punctuation is plain text inside a field.
    await capture.press('/');
    await expect(capture).toHaveValue('half-written thought/');
    await expect(connectedPage).toHaveURL(/#\/?$/);

    // The Todos quick-entry draft survives the same search round trip.
    await connectedPage.getByRole('button', { name: 'Todos' }).first().click();
    const todoQuickAdd = connectedPage.getByPlaceholder(
      /Add a todo|What needs doing/,
    );
    await todoQuickAdd.fill('another unfinished thought');
    await connectedPage.keyboard.press('ControlOrMeta+k');
    await expect(connectedPage).toHaveURL(/#\/search$/);
    await expect(box).toBeFocused();
    await connectedPage.keyboard.press('Escape');
    await expect(connectedPage).toHaveURL(/#\/?$/);
    await connectedPage.getByRole('button', { name: 'Todos' }).first().click();
    await expect(connectedPage).toHaveURL(/#\/todos$/);
    await expect(todoQuickAdd).toHaveValue('another unfinished thought');
  });

  test('global shortcuts respect typing and open overlays predictably', async ({
    connectedPage,
    webOrigin,
  }) => {
    await connectedPage.goto(webOrigin);
    await connectedPage.waitForLoadState('networkidle');

    const capture = connectedPage.getByPlaceholder(
      'Paste a link, jot a note, or drop a file…',
    );
    const help = connectedPage.getByRole('dialog', {
      name: 'Keyboard shortcuts',
    });

    // Unmodified punctuation remains text while an editor owns focus.
    await expect(capture).toBeFocused();
    await connectedPage.keyboard.type('?');
    await expect(capture).toHaveValue('?');
    await expect(help).toHaveCount(0);

    // The same protection covers every contenteditable form, including a
    // bare contenteditable attribute rather than only contenteditable=true.
    const editable = connectedPage.locator('[data-test="bare-editable"]');
    await connectedPage.evaluate(() => {
      const element = document.createElement('div');
      element.setAttribute('contenteditable', '');
      element.dataset.test = 'bare-editable';
      document.body.append(element);
    });
    await editable.focus();
    await connectedPage.keyboard.type('?');
    await expect(editable).toHaveText('?');
    await expect(help).toHaveCount(0);

    // The modified help shortcut works from an editor. Other global overlays
    // stay gated until it closes.
    await capture.focus();
    await connectedPage.keyboard.press('ControlOrMeta+/');
    await expect(help).toBeVisible();
    await connectedPage.keyboard.press('ControlOrMeta+,');
    await expect(
      connectedPage.getByRole('dialog', { name: 'Settings' }),
    ).toHaveCount(0);
    await connectedPage.keyboard.press('ControlOrMeta+/');
    await expect(help).toHaveCount(0);

    // Modified shortcuts are available from quick entry, and opening an
    // overlay does not discard the draft.
    await capture.focus();
    await connectedPage.keyboard.press('ControlOrMeta+Shift+p');
    const palette = connectedPage.getByRole('dialog', {
      name: 'Command palette',
    });
    await expect(palette).toBeVisible();
    const commandSearch = palette.getByRole('textbox', {
      name: 'Find a command',
    });
    await expect(commandSearch).toBeFocused();
    await commandSearch.fill('to');
    await expect(
      palette.getByRole('button', { name: /Go to Todos/ }),
    ).toHaveAttribute('aria-current', 'true');
    await commandSearch.fill('add todo');
    await expect(
      palette.getByRole('button', { name: /Add todo/ }),
    ).toHaveAttribute('aria-current', 'true');
    await commandSearch.fill('add card');
    await expect(
      palette.getByRole('button', { name: /Add card/ }),
    ).toHaveAttribute('aria-current', 'true');
    await connectedPage.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await expect(capture).toHaveValue('?');

    await capture.focus();
    await connectedPage.keyboard.press('ControlOrMeta+,');
    await expect(
      connectedPage.getByRole('dialog', { name: 'Settings' }),
    ).toBeVisible();
    await expect(capture).toHaveValue('?');
  });

  test('hides help and disables global shortcuts when the sidebar moves above content', async ({
    connectedPage,
    webOrigin,
  }) => {
    await connectedPage.setViewportSize({ width: 768, height: 900 });
    await connectedPage.goto(`${webOrigin}/#/todos`);
    await connectedPage.waitForLoadState('networkidle');

    await expect(
      connectedPage.getByRole('button', { name: 'Keyboard shortcuts' }),
    ).toBeHidden();

    await connectedPage.locator('body').click({ position: { x: 5, y: 5 } });
    await connectedPage.keyboard.press('?');
    await connectedPage.keyboard.press('ControlOrMeta+Shift+p');
    await connectedPage.keyboard.press('ControlOrMeta+,');
    await connectedPage.keyboard.press('/');

    await expect(connectedPage).toHaveURL(/#\/todos$/);
    await expect(connectedPage.getByRole('dialog')).toHaveCount(0);
  });

  test('dedicated shortcuts open todo and card creation', async ({
    connectedPage,
    webOrigin,
  }) => {
    await connectedPage.goto(webOrigin);
    await connectedPage.waitForLoadState('networkidle');

    const capture = connectedPage.getByPlaceholder(
      'Paste a link, jot a note, or drop a file…',
    );
    // On an empty bar the todo shortcut opens an empty editor (typed text
    // goes into it instead — see capture-todo-shortcut.spec.ts).
    await capture.fill('');
    await connectedPage.keyboard.press('ControlOrMeta+Shift+Enter');
    await expect(
      connectedPage.getByRole('heading', { name: 'Add Todo' }),
    ).toBeVisible();
    await connectedPage.keyboard.press('Escape');

    // Unfocused, so this exercises the global shortcut, not the bar's own.
    await capture.fill('draft stays here');
    await capture.blur();

    await connectedPage.keyboard.press('ControlOrMeta+Enter');
    await expect(
      connectedPage.getByRole('heading', { name: 'Add Note' }),
    ).toBeVisible();
    await connectedPage.keyboard.press('Escape');
    await expect(capture).toHaveValue('draft stays here');
  });
});
