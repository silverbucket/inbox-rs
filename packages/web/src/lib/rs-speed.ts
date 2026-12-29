import type RemoteStorage from 'remotestoragejs';

/**
 * Makes remotestoragejs read its cache and fetch an account faster. Three
 * of its habits dominate once an inbox holds thousands of cards:
 *
 * - `getAll` reads every document in an IndexedDB transaction of its own.
 *   Reads asked for in the same tick share one here.
 * - Sync starts ten requests, then starts no more until the finished ones are
 *   all processed and a 10 ms pause has passed, so most of a first sync is
 *   spent waiting. Here a finished request is replaced at once, and more run
 *   side by side while only small JSON documents are moving.
 * - Every fetched document saves its folder's whole listing again, changed or
 *   not, which makes a first sync quadratic. An unchanged one is left alone.
 *
 * A stopgap for 2.0.0-beta.10. The next release has the last one fixed; the
 * others are remotestorage.js#1467 and #1466. Remove each as its fix ships.
 */

/** Requests in flight while everything queued is a JSON document. */
export const DOCUMENT_REQUESTS = 30;

type Nodes = Record<string, unknown>;

type Cache = {
  db: IDBDatabase;
  getsRunning: number;
  getNodesFromDb(paths: string[]): Promise<Nodes>;
};

type Node = { local?: unknown } | undefined;

type Fetched = { toBeSaved: Record<string, Node>; missingChildren: object };

type SyncTask = { path: string };

type SyncEngine = {
  numThreads: number;
  stopped: boolean;
  _tasks: Record<string, unknown>;
  rs: { local: { getNodes(paths: string[]): Promise<Record<string, Node>> } };
  tasksWanted(): number;
  doTasks(): boolean;
  completeFetch(path: string, ...rest: unknown[]): Promise<Fetched>;
  finishSuccessfulTask(task: SyncTask, completed: boolean): Promise<void>;
};

/** Files are large and the library's request timeout covers the whole body. */
function isDocumentPath(path: string): boolean {
  return path.startsWith('/inbox/') && !path.startsWith('/inbox/files/');
}

/** Let every cache read made in one tick use the same transaction. */
export function shareReadTransactions(cache: Cache): void {
  const open = new WeakMap<Cache, IDBTransaction>();

  cache.getNodesFromDb = function (this: Cache, paths) {
    return new Promise((resolve, reject) => {
      let transaction = open.get(this);
      if (!transaction) {
        transaction = this.db.transaction(['nodes'], 'readonly');
        open.set(this, transaction);
        // Opened now, so it still precedes any write made after this call;
        // dropped before the browser can close it.
        queueMicrotask(() => open.delete(this));
      }
      const store = transaction.objectStore('nodes');
      const nodes: Nodes = {};
      this.getsRunning++;
      const fail = () => {
        this.getsRunning--;
        reject('get transaction error/abort');
      };
      for (const path of paths) {
        store.get(path).onsuccess = (event) => {
          nodes[path] = (event.target as IDBRequest).result;
        };
      }
      transaction.addEventListener('complete', () => {
        this.getsRunning--;
        resolve(nodes);
      });
      // A failed request also aborts the transaction, so this runs once.
      transaction.addEventListener('abort', fail);
    });
  };
}

/** Keep sync's request slots full instead of filling them in rounds. */
export function keepRequestsFlowing(sync: SyncEngine): void {
  const { tasksWanted, finishSuccessfulTask } = sync;

  sync.tasksWanted = function (this: SyncEngine) {
    const wanted = tasksWanted.call(this);
    // Fewer than usual means storage is offline or disconnected.
    if (wanted < this.numThreads) return wanted;
    return Object.keys(this._tasks).every(isDocumentPath)
      ? DOCUMENT_REQUESTS
      : wanted;
  };

  sync.finishSuccessfulTask = function (this: SyncEngine, task, completed) {
    // Frees the task's slot before its first await.
    const finished = finishSuccessfulTask.call(this, task, completed);
    // Never after a failure: that would retry the failing path in a loop.
    if (completed && !this.stopped) this.doTasks();
    return finished;
  };
}

/**
 * Save a fetched document without its folder, unless the folder had local
 * changes: those are the only part of it a fetch can alter.
 */
export function skipUnchangedFolders(sync: SyncEngine): void {
  const { completeFetch } = sync;
  sync.completeFetch = async function (this: SyncEngine, path, ...rest) {
    if (path.endsWith('/')) return completeFetch.call(this, path, ...rest);
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    let folderHadChanges = false;
    // The library changes the nodes it reads in place, so look at the folder
    // as it is handed over.
    const local = Object.create(this.rs.local, {
      getNodes: {
        value: async (paths: string[]) => {
          const nodes = await this.rs.local.getNodes(paths);
          folderHadChanges = nodes[folder]?.local !== undefined;
          return nodes;
        },
      },
    });
    const rs = Object.create(this.rs, { local: { value: local } });
    const self = Object.create(this, { rs: { value: rs } }) as SyncEngine;
    const fetched = await completeFetch.call(self, path, ...rest);
    if (!folderHadChanges) delete fetched.toBeSaved[folder];
    return fetched;
  };
}

const patched = new WeakSet<object>();

/** Call once, right after constructing the RemoteStorage instance. */
export function speedUpStorage(rs: RemoteStorage): void {
  const { Sync, IndexedDB } = (
    rs as unknown as {
      featureModules: Record<string, { prototype: object }>;
    }
  ).featureModules;
  if (patched.has(Sync.prototype)) return;
  patched.add(Sync.prototype);
  shareReadTransactions(IndexedDB.prototype as Cache);
  keepRequestsFlowing(Sync.prototype as SyncEngine);
  skipUnchangedFolders(Sync.prototype as SyncEngine);
}
