import type { InboxItem, InboxItemType } from '@inbox-rs/rs-module';

export const CARD_DRAFT_PREFIX = 'inbox-rs:card-draft:';

export interface CardDraft {
  id: string;
  type: InboxItemType;
  title: string;
  description: string;
  body?: string;
  url?: string;
  from?: string;
  notes?: string;
  completed?: boolean;
}

export function createCardDraft(item: InboxItem): CardDraft {
  const draft: CardDraft = {
    id: item.id,
    type: item.type,
    title: item.title,
    description: item.description ?? '',
  };
  if (item.type === 'bookmark' || item.type === 'image' || 'body' in item)
    draft.body = item.body ?? '';
  if (item.type === 'bookmark') draft.url = item.url;
  if (item.type === 'image') draft.url = item.sourceUrl ?? '';
  if (item.type === 'email') {
    draft.from = item.from ?? '';
    draft.notes = item.notes ?? '';
  }
  if (item.isTodo || item.type === 'todo') {
    draft.completed = !!item.completed;
  }
  return draft;
}

export function applyCardDraft(
  item: InboxItem,
  draft: CardDraft,
  now: Date = new Date(),
): InboxItem {
  const updated = {
    ...item,
    title: draft.title,
    description: draft.description || undefined,
  } as InboxItem;
  const record = updated as unknown as Record<string, unknown>;

  if (item.type === 'bookmark' || item.type === 'image') {
    record.body =
      draft.body === undefined ? item.body : draft.body || undefined;
  } else if ('body' in item) {
    record.body = draft.body ?? '';
  }
  if (item.type === 'bookmark') record.url = draft.url ?? '';
  if (item.type === 'image') record.sourceUrl = draft.url || undefined;
  if (item.type === 'email') {
    record.from = draft.from || undefined;
    record.notes = draft.notes || undefined;
  }
  if (item.isTodo || item.type === 'todo') {
    const completed = !!draft.completed;
    record.completed = completed;
    record.isTodo = true;
    if (completed && !item.completed) {
      record.completedAt = now.toISOString();
    }
  }
  return updated;
}

/**
 * Apply only what the user changed. `item` is the card as it is stored now,
 * which may be newer than the copy the draft was made from: a field the
 * user left alone since `synced` keeps the stored value, so a text save
 * never puts an older title, body or tick back over a newer one.
 */
export function applyCardEdits(
  item: InboxItem,
  draft: CardDraft,
  synced: CardDraft,
  now: Date = new Date(),
): InboxItem {
  return applyCardDraft(
    item,
    mergeExternalCardDraft(draft, synced, item) ?? draft,
    now,
  );
}

export function cardDraftKey(id: string): string {
  return `${CARD_DRAFT_PREFIX}${id}`;
}

/** Ids of every card that still has a recovery draft on this device. */
export function listCardDraftIds(
  storage: Pick<Storage, 'length' | 'key'>,
): string[] {
  const ids: string[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(CARD_DRAFT_PREFIX)) {
        ids.push(key.slice(CARD_DRAFT_PREFIX.length));
      }
    }
  } catch {
    // Storage can be disabled; there is nothing to recover then.
  }
  return ids;
}

function isCardDraft(
  value: unknown,
  item: Pick<InboxItem, 'id' | 'type'>,
): value is CardDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<CardDraft>;
  return (
    draft.id === item.id &&
    draft.type === item.type &&
    typeof draft.title === 'string' &&
    typeof draft.description === 'string'
  );
}

function parseStoredDraft(
  item: InboxItem,
  storage: Pick<Storage, 'getItem'>,
): { draft: CardDraft; baseline?: CardDraft } | null {
  try {
    const raw = storage.getItem(cardDraftKey(item.id));
    if (!raw) return null;
    const stored = JSON.parse(raw) as Record<string, unknown>;
    if (!isCardDraft(stored, item)) return null;
    const { baseline, ...fields } = stored;
    const draft = fields as CardDraft;
    return isCardDraft(baseline, item) ? { draft, baseline } : { draft };
  } catch {
    return null;
  }
}

export function readCardDraft(
  item: InboxItem,
  storage: Pick<Storage, 'getItem'>,
): CardDraft | null {
  return parseStoredDraft(item, storage)?.draft ?? null;
}

/**
 * The card as it stood when this draft's edits began. Recovery uses it to
 * tell the user's typing from a field another device changed meanwhile.
 * Missing on drafts written before the baseline was stored.
 */
export function readCardDraftBaseline(
  item: InboxItem,
  storage: Pick<Storage, 'getItem'>,
): CardDraft | null {
  return parseStoredDraft(item, storage)?.baseline ?? null;
}

export function writeCardDraft(
  draft: CardDraft,
  storage: Pick<Storage, 'setItem'>,
  baseline?: CardDraft,
): void {
  try {
    storage.setItem(
      cardDraftKey(draft.id),
      JSON.stringify(baseline ? { ...draft, baseline } : draft),
    );
  } catch {
    // Storage can be disabled or full. Autosave still proceeds normally.
  }
}

export function clearCardDraft(
  id: string,
  storage: Pick<Storage, 'removeItem'>,
): void {
  try {
    storage.removeItem(cardDraftKey(id));
  } catch {
    // Non-fatal: a successfully persisted card remains the source of truth.
  }
}

const MERGEABLE_DRAFT_KEYS = [
  'title',
  'description',
  'body',
  'url',
  'from',
  'notes',
  'completed',
] as const satisfies readonly (keyof CardDraft)[];

function draftField(
  draft: CardDraft,
  key: (typeof MERGEABLE_DRAFT_KEYS)[number],
): string | boolean | undefined {
  return draft[key];
}

/** True when two drafts carry the same editable field values. */
export function draftsEqual(a: CardDraft, b: CardDraft): boolean {
  return MERGEABLE_DRAFT_KEYS.every(
    (key) => draftField(a, key) === draftField(b, key),
  );
}

/**
 * The baseline to measure the next save against, once `written` has been
 * saved. Fields that save wrote (they differed from `measuredAgainst`, the
 * baseline it used) now read as written. The others keep what `current`
 * says the store was last seen to hold, which may be newer than the save's
 * own snapshot.
 */
export function baselineAfterSave(
  current: CardDraft,
  written: CardDraft,
  measuredAgainst: CardDraft,
): CardDraft {
  const next = { ...current };
  for (const key of MERGEABLE_DRAFT_KEYS) {
    if (draftField(written, key) !== draftField(measuredAgainst, key)) {
      (next as Record<string, unknown>)[key] = draftField(written, key);
    }
  }
  return next;
}

/**
 * Pull externally-updated fields into a local draft without clobbering
 * values the user has changed since the last persisted/synced snapshot.
 */
export function mergeExternalCardDraft(
  draft: CardDraft,
  synced: CardDraft,
  item: InboxItem,
  /** A save under way: what it is writing, and the baseline it measured
      against. The fields it writes are left alone until it lands. The store
      is about to show them, and whatever it shows before that is older
      than what the user typed (also when they have since typed a field
      back to its old value). */
  writing?: { written: CardDraft; against: CardDraft },
): CardDraft | null {
  const external = createCardDraft(item);
  const merged = { ...draft };
  let changed = false;

  for (const key of MERGEABLE_DRAFT_KEYS) {
    if (
      writing &&
      draftField(writing.written, key) !== draftField(writing.against, key)
    ) {
      continue;
    }
    if (draftField(draft, key) === draftField(synced, key)) {
      const next = draftField(external, key);
      if (draftField(draft, key) !== next) {
        (merged as Record<string, unknown>)[key] = next;
        changed = true;
      }
    }
  }

  return changed ? merged : null;
}
