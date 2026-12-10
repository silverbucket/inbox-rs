type Doc = Record<string, unknown>;

const isDoc = (v: unknown): v is Doc =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => same(v, b[i]));
  }
  if (isDoc(a) && isDoc(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => k in b && same(a[k], b[k]))
    );
  }
  return false;
}

/**
 * Settle a sync conflict on a settings document (`config/app`,
 * `config/user`).
 *
 * When two devices save the same document from different versions, the
 * server keeps the first, and remoteStorage throws away the other device's
 * whole save: a board made on a phone vanishes because a laptop folded a
 * section. This keeps the server's copy and re-applies every field this
 * device changed since the version both last agreed on (`base`). A field
 * both changed merges key by key when both are plain objects; otherwise
 * this device's value wins, since that is the edit the user just made.
 */
export function mergeConflict(local: Doc, remote: Doc, base: Doc = {}): Doc {
  const merged: Doc = { ...remote };
  for (const key of new Set([...Object.keys(local), ...Object.keys(base)])) {
    const mine = local[key];
    const was = base[key];
    if (same(mine, was)) continue;
    const theirs = remote[key];
    if (isDoc(mine) && isDoc(theirs) && !same(theirs, was)) {
      merged[key] = mergeConflict(mine, theirs, isDoc(was) ? was : {});
    } else if (mine === undefined) {
      delete merged[key];
    } else {
      merged[key] = mine;
    }
  }
  return merged;
}

/** The merge for a conflict event, or null when it isn't one to merge. */
export function mergeConflictEvent(event: {
  oldValue?: unknown;
  newValue?: unknown;
  lastCommonValue?: unknown;
}): { merged: Doc; changed: boolean } | null {
  const { oldValue: local, newValue: remote, lastCommonValue: base } = event;
  if (!isDoc(local) || !isDoc(remote)) return null;
  const merged = mergeConflict(local, remote, isDoc(base) ? base : {});
  return { merged, changed: !same(merged, remote) };
}
