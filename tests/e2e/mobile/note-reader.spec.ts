/**
 * Reading view: a card's text alone, filling the phone's screen — lyrics on
 * a music stand, with hands on an instrument.
 *
 * What has to hold on a real phone layout: the view covers everything (no
 * card chrome reachable underneath), a tap on the text hides the controls
 * without moving the line being read, the text size sticks, and leaving
 * returns to the card. Keeping the screen on is opt-in each time a note is
 * opened — it holds off the lock screen, so it is never on unasked and never
 * outlives the view.
 *
 * Headless browsers refuse a real screen wake lock, so the wake-lock tests
 * stand in a recording one; everything else runs against the real page.
 */

import { putInboxItem } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

type Page = import('@playwright/test').Page;

const TITLE = 'Wayfaring Song';
const LYRICS = Array.from({ length: 16 }, (_, verse) =>
  [
    `Verse ${verse + 1} first line of the song`,
    'And the second line follows along',
    'A third line to round it out',
    'Then the last line before the break',
  ].join('\n'),
).join('\n\n');

const SONG = {
  id: 'e2e-reader-song',
  type: 'note',
  title: TITLE,
  body: LYRICS,
  createdAt: '2024-01-01T00:00:00.000Z',
} as const;

const test_ = test.extend<{ songPage: Page }>({
  songPage: async ({ context, freshRsUser, freshRsToken, webOrigin }, use) => {
    await putInboxItem(freshRsUser, freshRsToken, { item: SONG });
    await seedRsSession(context, freshRsUser, freshRsToken, {
      clientOrigin: webOrigin,
    });
    const page = await context.newPage();
    await use(page);
    await page.close();
  },
});

async function openReader(page: Page) {
  await page.goto('/');
  const card = page.getByRole('button', { name: `Open ${TITLE}` });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.tap();
  await page.getByRole('button', { name: 'Read full screen' }).tap();
  const reader = page.getByRole('dialog', { name: 'Reading view' });
  await expect(reader).toBeVisible();
  await expect(reader.locator('.reader-prose p').first()).toBeVisible();
  return reader;
}

/** Where the first stanza sits on screen. */
const firstStanzaTop = (page: Page) =>
  page
    .locator('.reader-prose p')
    .first()
    .evaluate((el) => el.getBoundingClientRect().top);

/** Is the topmost thing at each sampled point part of the reading view? */
const pointsInsideReader = (page: Page) =>
  page.evaluate(() => {
    const xs = [8, innerWidth / 2, innerWidth - 8];
    const ys = [8, innerHeight / 3, innerHeight / 2, innerHeight - 8];
    return xs.flatMap((x) =>
      ys.map((y) => !!document.elementFromPoint(x, y)?.closest('.reader')),
    );
  });

test_(
  'the reading view covers the whole screen and Back returns to the card',
  async ({ songPage: page }) => {
    const reader = await openReader(page);

    await expect(reader.getByRole('heading', { name: TITLE })).toBeVisible();
    await expect(reader).toContainText('Verse 1 first line of the song');
    // Line breaks survive: four lines to a stanza, not one run-on paragraph.
    expect(
      await reader.locator('.reader-prose p').first().locator('br').count(),
    ).toBe(3);

    // Edge to edge, with nothing of the card reachable through it.
    const box = await reader.boundingBox();
    const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
    expect(box).toMatchObject({
      x: 0,
      y: 0,
      width: viewport[0],
      height: viewport[1],
    });
    expect(await pointsInsideReader(page)).not.toContain(false);

    // Lyrics never need sideways scrolling.
    expect(
      await page
        .locator('.reader-scroll')
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);

    await reader.getByRole('button', { name: 'Back' }).tap();
    await expect(reader).toHaveCount(0);
    // Back to the card it was opened from — not out to the list.
    await expect(
      page.getByRole('button', { name: 'Read full screen' }),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(
      TITLE,
    );
  },
);

test_(
  'the phone’s own Back leaves the reading view for the card, not the page',
  async ({ songPage: page }) => {
    const reader = await openReader(page);

    await page.goBack();
    await expect(reader).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Read full screen' }),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(
      TITLE,
    );

    // Leaving by the view's own Back button uses the entry up, so the
    // phone's Back afterwards isn't a dead press on a spent one.
    await page.getByRole('button', { name: 'Read full screen' }).tap();
    await expect(reader).toBeVisible();
    await reader.getByRole('button', { name: 'Back' }).tap();
    await expect(reader).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.history.state?.reader))
      .toBeUndefined();
  },
);

test_(
  'browser Back closes a card and stays in Inbox',
  async ({ songPage: page }) => {
    await page.goto('/#/collections');
    const tabs = page.getByRole('navigation', { name: 'Primary (mobile)' });
    await tabs.getByRole('button', { name: /^Inbox/ }).tap();
    const card = page.getByRole('button', { name: `Open ${TITLE}` });
    const dialog = page.getByRole('dialog');

    await card.tap();
    await expect(dialog).toBeVisible();
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeVisible();

    await card.tap();
    await dialog.getByRole('button', { name: 'Back', exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(card).toBeVisible();
    await page.goBack();
    await expect(
      tabs.getByRole('button', { name: 'Collections' }),
    ).toHaveAttribute('aria-current', 'page');
  },
);

test_(
  'Back from a reader link returns to the source card, then Inbox',
  async ({ songPage: page, freshRsUser, freshRsToken }) => {
    const target = { ...SONG, id: 'e2e-reader-target', title: 'Second song' };
    await putInboxItem(freshRsUser, freshRsToken, { item: target });
    await putInboxItem(freshRsUser, freshRsToken, {
      item: {
        ...SONG,
        body: `[${target.title}](#/item/${target.id})\n\n${LYRICS}`,
      },
    });
    const reader = await openReader(page);
    await reader.getByRole('link', { name: target.title }).tap();
    const title = page.getByRole('textbox', { name: 'Title' });
    await expect(title).toHaveValue(target.title);
    await expect(reader).toHaveCount(0);

    await page.goBack();
    await expect(title).toHaveValue(TITLE);
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: `Open ${TITLE}` }),
    ).toBeVisible();
  },
);

test_(
  'Forward reaches an app page linked from the reader',
  async ({ songPage: page, freshRsUser, freshRsToken }) => {
    await putInboxItem(freshRsUser, freshRsToken, {
      item: { ...SONG, body: `[Todos](#/todos)\n\n${LYRICS}` },
    });
    const reader = await openReader(page);
    await reader.getByRole('link', { name: 'Todos' }).tap();
    await expect(page).toHaveURL(/#\/todos/);
    await expect(reader).toHaveCount(0);

    await page.goBack();
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(
      TITLE,
    );
    await page.goForward();
    await expect(page).toHaveURL(/#\/todos/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  },
);

test_(
  'Back still closes the card after going Forward to a closed reader',
  async ({ songPage: page }) => {
    const reader = await openReader(page);
    await page.goBack();
    await expect(reader).toHaveCount(0);
    await page.goForward();
    await expect(reader).toHaveCount(0);

    const card = page.getByRole('dialog');
    await card.getByRole('button', { name: 'Back', exact: true }).tap();
    await expect(card).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: `Open ${TITLE}` }),
    ).toBeVisible();
  },
);

test_(
  'a tap on the text hides the controls without moving the text',
  async ({ songPage: page }) => {
    const reader = await openReader(page);
    const bar = reader.locator('.reader-bar');
    const before = await firstStanzaTop(page);

    await reader.locator('.reader-prose p').nth(1).tap();
    await expect(bar).toHaveCSS('opacity', '0');
    expect(await firstStanzaTop(page)).toBe(before);
    // The space the controls took is the text's now.
    expect(
      await page.evaluate(
        () =>
          !!document
            .elementFromPoint(innerWidth / 2, 20)
            ?.closest('.reader-scroll'),
      ),
    ).toBe(true);

    await reader.locator('.reader-prose p').nth(1).tap();
    await expect(bar).toHaveCSS('opacity', '1');
    await expect(reader.getByRole('button', { name: 'Back' })).toBeVisible();
  },
);

test_(
  'smaller text fits more on screen, and the size is remembered',
  async ({ songPage: page }) => {
    const reader = await openReader(page);
    const fontSize = () =>
      reader
        .locator('.reader-page')
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    /** How many stanzas start inside the viewport. */
    const stanzasInView = () =>
      reader
        .locator('.reader-prose p')
        .evaluateAll(
          (els) =>
            els.filter((el) => el.getBoundingClientRect().top < innerHeight)
              .length,
        );

    const startSize = await fontSize();
    const startStanzas = await stanzasInView();

    const smaller = reader.getByRole('button', { name: 'Smaller text' });
    await smaller.tap();
    await smaller.tap();
    await expect.poll(fontSize).toBeLessThan(startSize);
    expect(await stanzasInView()).toBeGreaterThan(startStanzas);
    const chosen = await fontSize();

    await reader.getByRole('button', { name: 'Larger text' }).tap();
    await expect.poll(fontSize).toBeGreaterThan(chosen);
    await smaller.tap();

    // Leave and come back: still the chosen size.
    await reader.getByRole('button', { name: 'Back' }).tap();
    await page.getByRole('button', { name: 'Read full screen' }).tap();
    await expect(reader).toBeVisible();
    expect(await fontSize()).toBe(chosen);
  },
);

test_.describe('keeping the screen on', () => {
  /** Stand in a wake lock that records what the page asks of it. */
  async function recordWakeLock(page: Page) {
    await page.addInitScript(() => {
      const log = { requests: 0, held: 0 };
      (window as unknown as { __wake: typeof log }).__wake = log;
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          async request() {
            log.requests += 1;
            log.held += 1;
            const lock = new EventTarget() as EventTarget & {
              released: boolean;
              release(): Promise<void>;
            };
            lock.released = false;
            lock.release = async () => {
              if (lock.released) return;
              lock.released = true;
              log.held -= 1;
              lock.dispatchEvent(new Event('release'));
            };
            return lock;
          },
        },
      });
    });
  }
  const wake = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { __wake: { requests: number; held: number } })
          .__wake,
    );

  test_(
    'the screen is left alone until the switch is turned on',
    async ({ songPage: page }) => {
      await recordWakeLock(page);
      const reader = await openReader(page);
      const keepOn = reader.getByRole('switch', { name: 'Keep screen on' });

      await expect(keepOn).not.toBeChecked();
      expect(await wake(page)).toEqual({ requests: 0, held: 0 });

      await keepOn.tap();
      await expect(keepOn).toBeChecked();
      expect(await wake(page)).toEqual({ requests: 1, held: 1 });

      await keepOn.tap();
      await expect(keepOn).not.toBeChecked();
      await expect.poll(async () => (await wake(page)).held).toBe(0);
    },
  );

  test_(
    'leaving the note gives the lock screen back, and reopening starts off',
    async ({ songPage: page }) => {
      await recordWakeLock(page);
      const reader = await openReader(page);
      const keepOn = reader.getByRole('switch', { name: 'Keep screen on' });
      await keepOn.tap();
      await expect(keepOn).toBeChecked();

      await reader.getByRole('button', { name: 'Back' }).tap();
      await expect(reader).toHaveCount(0);
      await expect.poll(async () => (await wake(page)).held).toBe(0);

      // The same note again: off, and nothing asked of the screen.
      await page.getByRole('button', { name: 'Read full screen' }).tap();
      await expect(reader).toBeVisible();
      await expect(keepOn).not.toBeChecked();
      expect(await wake(page)).toEqual({ requests: 1, held: 0 });

      // A fresh launch of the app starts off too.
      await page.reload();
      await openReader(page);
      await expect(keepOn).not.toBeChecked();
      expect(await wake(page)).toEqual({ requests: 0, held: 0 });
    },
  );
});
