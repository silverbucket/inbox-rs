/**
 * Runs the real remotestoragejs caching layer and Sync against a fake server:
 * a faster first sync must still fetch everything, keep unsynced local work,
 * and leave files and failing servers to the library's own pacing.
 */

import RemoteStorage from 'remotestoragejs';
import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_REQUESTS,
  shareReadTransactions,
  speedUpStorage,
} from './rs-speed';
import { serializeCacheWrites } from './rs-write-lock';

type Listing = Record<string, { ETag: string }>;
type Node = {
  common?: { body?: string };
  local?: { itemsMap?: Record<string, boolean> };
};
type Sync = {
  addTask(path: string): void;
  sync(): Promise<void>;
  stopped: boolean;
  completeFetch(
    path: string,
    body: string | false,
    contentType: string,
    revision: string,
  ): Promise<{ toBeSaved: Record<string, Node> }>;
};
type Internals = {
  featureModules: { Sync: new (rs: unknown) => Sync };
  local: {
    put(path: string, body: string, contentType: string): Promise<unknown>;
    getNodes(paths: string[]): Promise<Record<string, Node>>;
    setNodes(nodes: Record<string, unknown>): Promise<void>;
  };
  sync: Sync;
  remote: Record<string, unknown>;
};

const ITEMS = '/inbox/items/';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A storage whose server holds `count` documents in `folder`. */
async function connected(count: number, folder = ITEMS, failing?: string) {
  const rs = new RemoteStorage({
    changeEvents: { local: false, window: false, remote: false },
  }) as RemoteStorage & Internals;
  serializeCacheWrites(rs);
  speedUpStorage(rs);
  rs.access.claim('inbox', 'rw');
  rs.caching.enable('/inbox/');
  await new Promise<void>((resolve) => rs.on('features-loaded', resolve));
  rs.on('error', () => {});

  const paths = Array.from({ length: count }, (_, i) => `${folder}doc-${i}`);
  const seen = { active: 0, most: 0, requests: [] as string[] };
  const listing = (names: string[]): Listing =>
    Object.fromEntries(names.map((name) => [name, { ETag: `rev-${name}` }]));
  const answer = (path: string) => {
    if (path === failing) return { statusCode: 500 };
    if (path === '/inbox/') {
      const body = listing([folder.slice('/inbox/'.length)]);
      return { statusCode: 200, body, revision: 'root' };
    }
    if (path === folder) {
      const body = listing(paths.map((p) => p.slice(folder.length)));
      return { statusCode: 200, body, revision: 'folder' };
    }
    return {
      statusCode: 200,
      body: `body of ${path}`,
      contentType: 'text/plain',
      revision: `rev-${path.slice(folder.length)}`,
    };
  };
  rs.remote = {
    connected: true,
    online: true,
    async get(path: string) {
      seen.requests.push(path);
      seen.active += 1;
      seen.most = Math.max(seen.most, seen.active);
      await wait(2);
      seen.active -= 1;
      return answer(path);
    },
    put: async () => ({ statusCode: 200, revision: 'pushed' }),
  };
  rs.sync = new rs.featureModules.Sync(rs);
  // What enabling caching for the module queues when the app starts.
  rs.sync.addTask('/inbox/');
  const cached = async () =>
    Object.values(await rs.local.getNodes(paths)).filter(
      (node) => node?.common?.body,
    ).length;
  return { rs, seen, cached };
}

describe('speedUpStorage', () => {
  it('fetches every document once, many at a time', async () => {
    const { rs, seen, cached } = await connected(250);
    await rs.sync.sync();
    await expect.poll(cached, { timeout: 8000 }).toBe(250);
    expect(seen.most).toBeGreaterThan(10);
    expect(seen.most).toBeLessThanOrEqual(DOCUMENT_REQUESTS);
    const items = seen.requests.filter((path) => path.startsWith(`${ITEMS}d`));
    expect(items).toHaveLength(250);
  }, 10_000);

  it('keeps the library limit while files are moving', async () => {
    const { rs, seen, cached } = await connected(40, '/inbox/files/');
    await rs.sync.sync();
    await expect.poll(cached, { timeout: 4000 }).toBe(40);
    expect(seen.most).toBeLessThanOrEqual(10);
  });

  it('saves a folder with a document only when it had local changes', async () => {
    const { rs } = await connected(0);
    const file = `${ITEMS}a`;
    const save = async (local?: object) => {
      const common = { itemsMap: { a: true, b: true } };
      await rs.local.setNodes({ [ITEMS]: { path: ITEMS, common, local } });
      // 404 on the server: the document must leave the local listing too.
      const fetched = await rs.sync.completeFetch(file, false, '', 'rev');
      return fetched.toBeSaved;
    };
    expect(Object.keys(await save())).toEqual([file]);
    const withLocal = await save({ itemsMap: { a: true, b: true, c: true } });
    expect(withLocal[ITEMS].local?.itemsMap).toEqual({ b: true, c: true });
  });

  it('does not hammer a document the server cannot serve', async () => {
    const broken = `${ITEMS}doc-3`;
    const { rs, seen } = await connected(95, ITEMS, broken);
    await rs.sync.sync();
    await wait(500);
    const tries = seen.requests.filter((path) => path === broken).length;
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThan(15);
  });

  it('stops refilling once sync is stopped', async () => {
    const { rs, seen } = await connected(200);
    const get = rs.remote.get as (path: string) => Promise<unknown>;
    rs.remote.get = (path: string) => {
      if (path.startsWith(`${ITEMS}d`)) rs.sync.stopped = true;
      return get(path);
    };
    await rs.sync.sync();
    await wait(300);
    // The round under way may finish; the rest of the queued hundred must not
    // follow it out.
    expect(seen.requests.length).toBeGreaterThan(2);
    expect(seen.requests.length).toBeLessThan(80);
  });
});

describe('shareReadTransactions', () => {
  it('answers reads from one tick in one transaction, later ones in another', async () => {
    let opened = 0;
    const db = {
      transaction() {
        opened += 1;
        const target = new EventTarget();
        setTimeout(() => target.dispatchEvent(new Event('complete')), 1);
        return Object.assign(target, {
          objectStore: () => ({
            get(path: string) {
              const request = {
                result: { path },
                onsuccess: (_: unknown) => {},
              };
              queueMicrotask(() => request.onsuccess({ target: request }));
              return request;
            },
          }),
        });
      },
    };
    const cache = { db, getsRunning: 0 } as unknown as Parameters<
      typeof shareReadTransactions
    >[0];
    shareReadTransactions(cache);
    const [a, b] = await Promise.all([
      cache.getNodesFromDb(['/a']),
      cache.getNodesFromDb(['/b', '/c']),
    ]);
    expect(a).toEqual({ '/a': { path: '/a' } });
    expect(Object.keys(b)).toEqual(['/b', '/c']);
    expect(opened).toBe(1);
    await cache.getNodesFromDb(['/d']);
    expect(opened).toBe(2);
    expect(cache.getsRunning).toBe(0);
  });
});
