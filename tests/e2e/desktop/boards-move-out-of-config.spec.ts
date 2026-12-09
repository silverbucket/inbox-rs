/**
 * Boards saved by older versions live in `config/app`. The app copies them
 * to their own documents (`boards/<id>`) once, and leaves the old list in
 * place so older versions of the app still show them.
 */

import type { AppConfig, Collection, ColumnSet } from '@inbox-rs/rs-module';
import { ARMADIETTO_ORIGIN, getInboxFolder } from '../helpers/armadietto';
import { expect, test } from '../helpers/fixtures';
import { seedRsSession } from '../helpers/pwa';

test('boards an older version saved in the settings move to their own documents', async ({
  context,
  freshRsUser: user,
  freshRsToken: token,
  webOrigin,
}) => {
  const base = `${ARMADIETTO_ORIGIN}/storage/${user.username}/inbox`;
  const headers = { Authorization: `Bearer ${token}` };
  const put = async (path: string, value: unknown) => {
    const r = await fetch(`${base}/${path}`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    expect(r.ok).toBe(true);
  };
  const board: ColumnSet = {
    id: 'legacy-watch',
    name: 'Watch list',
    createdAt: '2026-10-01T09:00:00Z',
    columns: [
      { id: 'unsorted', name: 'Unsorted', color: '#8a8378' },
      { id: 'tonight', name: 'Tonight', color: '#4f46e5' },
    ],
  };
  const collection: Collection = {
    id: 'legacy-films',
    name: 'Films',
    itemIds: [],
    boardSetId: board.id,
    createdAt: '2026-10-01T09:00:00Z',
  };
  await put('config/app', {
    columnSets: [board],
    collectionViews: { [collection.id]: 'board' },
  } satisfies AppConfig);
  await put(`collections/${collection.id}`, collection);

  await seedRsSession(context, user, token, { clientOrigin: webOrigin });
  const page = await context.newPage();
  await page.goto(`${webOrigin}/#/collection/${collection.id}`);
  await expect(page.getByText('Tonight', { exact: true })).toBeVisible({
    timeout: 20_000,
  });

  await expect
    .poll(
      async () => {
        const sets = await getInboxFolder<ColumnSet>(user, token, 'boards');
        const config = (await (
          await fetch(`${base}/config/app`, { headers })
        ).json()) as AppConfig;
        return {
          moved: sets.map((s) => s.id),
          flagged: config.columnSetsMoved,
          leftForOlderVersions: config.columnSets?.map((s) => s.id),
        };
      },
      { timeout: 30_000 },
    )
    .toEqual({
      moved: [board.id],
      flagged: true,
      leftForOlderVersions: [board.id],
    });
});
