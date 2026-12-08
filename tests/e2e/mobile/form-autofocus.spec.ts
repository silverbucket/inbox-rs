/**
 * A form's first field focuses itself a frame after the form opens. On a
 * busy phone that frame can arrive late: after the field has been filled in
 * and the next one tapped. Taking focus back then sends what is typed next
 * into the wrong field (#427: "HouseHome" in Name, nothing in the group).
 *
 * The late frame is made certain here by holding every animation frame back
 * for a moment, so the form is opened, filled in and moved on from before
 * the first field's autofocus runs.
 */

import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

const FRAME_DELAY_MS = 300;

test('a late autofocus does not take focus back from the field the user moved to', async ({
  context,
  webOrigin,
  freshRsUser,
  freshRsToken,
}) => {
  await seedRsSession(context, freshRsUser, freshRsToken, {
    clientOrigin: webOrigin,
  });
  const page = await context.newPage();
  await page.goto(`${webOrigin}/#/collections`);
  await page.waitForLoadState('networkidle');

  // From here on a frame takes its time, as on a device with work to do.
  await page.evaluate((delay) => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      window.setTimeout(() => raf(callback), delay);
  }, FRAME_DELAY_MS);

  await page
    .getByRole('button', { name: /New collection/ })
    .first()
    .click();
  const name = page.getByPlaceholder('e.g. Reading List');
  const group = page.getByPlaceholder('e.g. Personal');
  await name.fill('House');
  await group.focus();
  // The held-back frame, and the autofocus on it, come and go.
  await page.waitForTimeout(FRAME_DELAY_MS * 3);
  await expect(group).toBeFocused();
  await page.keyboard.type('Home');
  await expect(name).toHaveValue('House');
  await expect(group).toHaveValue('Home');
});

test('an untouched form still starts in its first field', async ({
  context,
  webOrigin,
  freshRsUser,
  freshRsToken,
}) => {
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
  await expect(page.getByPlaceholder('e.g. Reading List')).toBeFocused();
  await page.keyboard.type('House');
  await expect(page.getByPlaceholder('e.g. Reading List')).toHaveValue('House');
});
