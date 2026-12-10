export type InboxItemType =
  | 'bookmark'
  | 'note'
  | 'image'
  | 'audio'
  | 'video'
  | 'document'
  | 'todo'
  | 'email';

/** Soft-plan horizon kinds. See `InboxItemBase.planKind`. */
export type PlanKind = 'next' | 'week' | 'month' | 'someday';

export interface InboxItemBase {
  id: string;
  type: InboxItemType;
  title: string;
  description?: string;
  createdAt: string; // ISO 8601
  _migrateVersion?: number; // rs-migrate: tracks which migrations have been applied
  isTodo?: boolean;
  completed?: boolean;
  completedAt?: string;
  /** Keeps an active todo or reference at the top of its list. */
  pinned?: boolean;
  collectionId?: string; // undefined = Inbox for refs, unfiled for todos
  /**
   * Free-form labels, stored as their names: lowercase, no leading `#`, no
   * spaces, no duplicates. An item sits in one collection and can carry
   * many tags. Names (not ids) so other remoteStorage apps can read them;
   * renaming a tag rewrites the items that carry it.
   */
  tags?: string[];
  /**
   * Scheduling. The card is the editor — a calendar entry (once posted) is
   * a projection of these fields, never the other way around.
   * `startsAt` is the event start, or the due time when scheduleKind is
   * 'task'. ISO 8601. `endsAt` only applies to events. For all-day entries
   * both carry date-only semantics (time portion ignored).
   */
  startsAt?: string;
  endsAt?: string;
  allDay?: boolean;
  scheduleKind?: 'event' | 'task';
  /** The event was called off (iCal STATUS:CANCELLED). */
  cancelled?: boolean;
  /** Where it happens: venue, address or meeting link. */
  location?: string;
  /**
   * Soft plan — "roughly when", with no deadline. Only meaningful on open
   * todos, and only while `startsAt` is unset (a real date always wins).
   * `planKind` picks the horizon; `planStart` (YYYY-MM-DD, local) anchors
   * week and month plans to the Monday / first day of the planned period.
   * Periods are never rewritten as time passes: a plan whose period has
   * ended reads as "rolled over" into Up next, computed at render time.
   */
  planKind?: PlanKind;
  planStart?: string;
  /**
   * Board placement: column set id → column id. Keyed by set so an item
   * keeps its column in every set it has been on; moving a collection back
   * to an earlier set restores where its items were. A missing or unknown
   * column reads as the set's Unsorted column.
   */
  boardColumns?: Record<string, string>;
  /** CalDAV object href + etag once posted to a calendar; absent until then. */
  eventUrl?: string;
  eventEtag?: string;
  /**
   * Two-way sync with the calendar entry at `eventUrl`. `true` keeps the
   * card and entry in step; `false` is an explicit "not on a calendar"
   * that stops a linked collection from adding the card; unset with an
   * `eventUrl` means the card was sent once (a receipt only).
   */
  calendarSync?: boolean;
  /** When the card was brought in from a calendar. */
  importedAt?: string;
  /** The calendar entry's own CREATED / LAST-MODIFIED stamps, when known. */
  calendarCreatedAt?: string;
  calendarChangedAt?: string;
  /**
   * Set when posting an item to a calendar in "move" mode: the calendar now
   * owns it, so it leaves the active lists for its surface's collapsed
   * "on calendar" section (Inbox archived section for unfiled cards, the
   * Todos page's section for todos, the collection view's for filed items).
   * "Copy" mode never sets it. Re-enabling clears it locally — the calendar
   * entry is never deleted on the user's behalf.
   */
  archived?: boolean;
  archivedAt?: string;
  /** Why the card was archived. Missing on legacy calendar-moved cards. */
  archiveReason?: 'manual' | 'calendar';
}

export interface BookmarkItem extends InboxItemBase {
  type: 'bookmark';
  url: string;
  favicon?: string;
  ogImage?: string;
  siteName?: string;
  body?: string; // embedded content (tweet text, article excerpt, etc.)
  filePath?: string; // locally stored image (downloaded og:image, tweet photo, etc.)
  mimeType?: string; // mime type for filePath
  /**
   * The `ogImage` URL whose site answered "not found" when a copy was
   * downloaded. It marks the image as gone only while it still equals
   * `ogImage`, so a different image is tried afresh. Synced, so no device
   * downloads a dead image again.
   */
  imageGone?: string;
  /**
   * A text copy of the page's article, as a markdown file of its own
   * (`files/<id>.article.md`). It is not part of the item so that a long
   * article is only loaded when someone reads it. `body` stays the note the
   * person wrote about the link.
   */
  articlePath?: string;
  /** How many words the article copy has. */
  articleWords?: number;
  /** When the article copy was taken. ISO 8601. */
  articleSavedAt?: string;
  /**
   * Set when the copy is not of the live page but of a Wayback Machine
   * snapshot: when that snapshot was captured (ISO 8601), and its address.
   */
  articleArchivedAt?: string;
  articleArchiveUrl?: string;
  /** The page says it is paywalled, so the copy may be only its preview. */
  articlePartial?: boolean;
  /**
   * When the page was last looked at for an article and none was kept: it
   * has none, or the person removed the copy (ISO 8601). Synced, so no
   * device looks again on its own; asking from the card still does.
   */
  articleChecked?: string;
}

/** Every field of a bookmark that describes its saved article copy. */
export const ARTICLE_FIELDS = [
  'articlePath',
  'articleWords',
  'articleSavedAt',
  'articleArchivedAt',
  'articleArchiveUrl',
  'articlePartial',
] as const satisfies readonly (keyof BookmarkItem)[];

export type ArticleCopyFields = Pick<
  BookmarkItem,
  (typeof ARTICLE_FIELDS)[number]
>;

/** How an article copy is stored: UTF-8 markdown. */
export const ARTICLE_MIME_TYPE = 'text/markdown; charset=utf-8';

/** Where a bookmark's article copy is stored. */
export function articleFilePath(id: string): string {
  return `files/${id}.article.md`;
}

/** The article-copy fields of `item`, to carry onto another copy of it. */
export function articleCopyOf(item: BookmarkItem): ArticleCopyFields {
  const copy: Record<string, unknown> = {};
  for (const field of ARTICLE_FIELDS) {
    if (item[field] !== undefined) copy[field] = item[field];
  }
  return copy as ArticleCopyFields;
}

/** `item` with no article copy: the pointer and everything said about it. */
export function withoutArticleCopy<T extends BookmarkItem>(item: T): T {
  const rest = { ...item };
  for (const field of ARTICLE_FIELDS) delete rest[field];
  return rest;
}

export interface NoteItem extends InboxItemBase {
  type: 'note';
  body: string;
}

export interface ImageItem extends InboxItemBase {
  type: 'image';
  filePath?: string; // absent when a source host blocks local capture
  mimeType?: string;
  sourceUrl?: string; // original URL the image was saved from
  body?: string; // markdown notes retained when converting a bookmark
  /**
   * Optional downscaled preview stored alongside the original (grid cards
   * load this; the lightbox loads filePath). Absent on items captured by
   * clients that don't generate thumbnails — consumers must fall back to
   * filePath.
   */
  thumbPath?: string;
  thumbMimeType?: string;
}

export interface AudioItem extends InboxItemBase {
  type: 'audio';
  filePath: string;
  mimeType: string;
  duration?: number; // seconds
  body?: string; // transcription text
  transcribed?: boolean; // whether transcription has been handled
}

export interface VideoItem extends InboxItemBase {
  type: 'video';
  filePath: string;
  mimeType: string;
  duration?: number; // seconds
  body?: string; // transcription text
}

export interface DocumentItem extends InboxItemBase {
  type: 'document';
  filePath: string;
  mimeType: string;
  fileSize?: number;
  fileName?: string;
}

export interface TodoItem extends InboxItemBase {
  type: 'todo';
  body?: string;
  completed: boolean;
  completedAt?: string;
}

export interface EmailItem extends InboxItemBase {
  type: 'email';
  body: string;
  from?: string;
  notes?: string;
  messageUrl?: string; // mid: URI to open in mail client
}

export type InboxItem =
  | BookmarkItem
  | NoteItem
  | ImageItem
  | AudioItem
  | VideoItem
  | DocumentItem
  | TodoItem
  | EmailItem;

export interface UserSettings {
  abbreviation?: string;
  theme?: 'system' | 'light' | 'dark';
  /** Fetch link metadata (title/description/preview image) for bookmarks.
   *  Undefined means enabled. */
  linkPreviews?: boolean;
  /** Store a copy of each saved link's preview image next to it, so the
   *  image outlives its original host. Undefined means enabled. */
  keepLinkImages?: boolean;
  /** Keep a text copy of a saved page's article next to its bookmark, so
   *  it can be read after the page changes or goes away. Undefined means
   *  enabled. */
  saveArticleText?: boolean;
  /** Sockethub HTTP actions endpoint used for link-metadata fetching.
   *  Undefined/empty means the app's default server. */
  sockethubUrl?: string;
  /** Whether posting an item to a calendar moves it (archives it in the
   *  app) or keeps an active copy. Undefined means 'move'. */
  calendarPostMode?: 'move' | 'copy';
}

export interface AppConfig {
  todosCollapsed?: boolean;
  collectionsOrder?: string[]; // ordered list of collection IDs for nav display
  groupsOrder?: string[]; // ordered list of group IDs for nav display
  todosOrder?: string[]; // ordered list of inbox todo IDs for manual sorting (within-inbox)
  expandedCollections?: string[]; // IDs of collections currently expanded
  /**
   * Group IDs that are toggled ON in the filter row.
   * When undefined: treat all groups as active (default for new users).
   * When set: only groups in this list are visible/filtered in.
   */
  activeGroupFilters?: string[];
  /**
   * Collection IDs explicitly toggled OFF in the sidebar layout. A deny-list
   * (unlike activeGroupFilters' allow-list) so new collections default to
   * active without needing migration, and so a collection stays visible while
   * its group is active unless individually switched off.
   */
  inactiveCollectionFilters?: string[];
  /**
   * Ordered list of todo IDs for the flat Todos page. Controls cross-collection
   * drag-sort order on that page only — collection-internal order (used by the
   * Collections page) still lives in `Collection.itemIds`.
   * Ids missing from this list fall back to their natural order (newest first).
   */
  todosGlobalOrder?: string[];
  /**
   * Whether the completed-todos section on the Todos page is expanded.
   * Defaults to false (collapsed behind "N completed").
   */
  completedTodosExpanded?: boolean;
  /**
   * Best-effort hint for the group the user most recently saved a new
   * collection into. Callers must validate the referenced id still exists
   * before using it, because groups can be deleted between sessions.
   */
  lastSelectedGroupId?: string;
  /**
   * Favourite collections, in the user's order. Shown first in the sidebar
   * and in every collection picker. Ids that no longer exist are ignored.
   */
  favoriteCollectionIds?: string[];
  /**
   * Todos-page plan sections the user has folded (or unfolded). Undefined
   * means the defaults: later horizons folded, near ones open.
   */
  collapsedPlanSections?: string[];
  /**
   * How the Todos page lays out the plan. Undefined means the default:
   * 'today' on narrow screens, 'horizon' otherwise.
   */
  todosView?: 'today' | 'horizon' | 'board' | 'calendar';
  /**
   * Where older versions kept boards. Boards now live in their own
   * documents (`boards/<id>`); this copy is left for older versions and
   * read once, to move its boards over (see `columnSetsMoved`).
   */
  columnSets?: ColumnSet[];
  /** True once `columnSets` has been copied to `boards/`. */
  columnSetsMoved?: boolean;
  /** How each collection is shown: collection id → view. Default: grid. */
  collectionViews?: Record<string, CollectionViewMode>;
}

export type CollectionViewMode = 'grid' | 'list' | 'board';

/** Id of every set's first column, where new and unplaced items land. */
export const BOARD_UNSORTED = 'unsorted';

export interface BoardColumn {
  id: string;
  name: string;
  color: string;
  /** Checking a todo on the board moves it here instead of hiding it. */
  done?: boolean;
}

export interface ColumnSet {
  id: string;
  name: string;
  /** First is always Unsorted (id `BOARD_UNSORTED`), which can't be deleted. */
  columns: BoardColumn[];
  createdAt: string;
}

export interface Collection {
  id: string;
  name: string;
  description?: string;
  itemIds: string[]; // ordered array — controls sort order within collection
  createdAt: string; // ISO 8601
  color?: string; // optional accent color
  groupId?: string; // optional group membership
  archived?: boolean;
  archivedAt?: string;
  /** Column set this collection's board uses; unset means no board. */
  boardSetId?: string;
  /**
   * A list (Movies, a reading list): its todos stay off the Todos plan.
   * `planColumnId` brings one board column's todos back as Someday.
   */
  offPlan?: boolean;
  planColumnId?: string;
  /**
   * The calendar this collection is linked to. Its new entries arrive here,
   * and todos and dated cards filed here are kept in sync with it. `url` is
   * the calendar's CalDAV href; name and color are kept so devices without
   * the account can still label the link.
   */
  calendar?: CollectionCalendarLink;
}

export interface CollectionCalendarLink {
  url: string;
  name: string;
  color?: string;
}

/**
 * A calendar (CalDAV) account, shared between the user's devices so each one
 * shows the same accounts and calendars. The password is deliberately absent:
 * storage syncs in plaintext, so every device keeps its own copy and asks for
 * it once.
 */
export interface CalendarAccountRecord {
  /** Derived from the server and username, so the same account added on two
   *  devices lands in one record. */
  id: string;
  label: string;
  url: string;
  username: string;
  /** Sockethub HTTP actions endpoint the account's requests go through.
   *  Empty means the app's default server. */
  endpoint?: string;
  /** Endpoint staging builds use instead. Unset falls back to `endpoint`. */
  stagingEndpoint?: string;
  calendars: CalendarAccountCalendar[];
  hiddenCalendarIds?: string[];
  defaultCalendarId?: string;
}

export interface CalendarAccountCalendar {
  /** The calendar's CalDAV href. */
  id: string;
  name: string;
  color?: string;
  components: Array<'event' | 'task'>;
}

export interface CollectionGroup {
  id: string;
  name: string;
  collectionIds: string[]; // ordered list of collection IDs in this group
  createdAt: string; // ISO 8601
  color?: string; // optional accent color
  archived?: boolean;
  archivedAt?: string;
}
