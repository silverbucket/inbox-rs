import {
  legacyBinaryStringToArrayBuffer,
  recoverLegacyBinaryStringEncoding,
} from './legacy/binary-recovery.js';
import { legacySchemas, migrator } from './migrations.js';
import {
  appConfigSchema,
  audioMetaSchema,
  bookmarkSchema,
  calendarAccountSchema,
  collectionGroupSchema,
  collectionSchema,
  columnSetSchema,
  documentMetaSchema,
  emailSchema,
  imageMetaSchema,
  noteSchema,
  todoSchema,
  userSettingsSchema,
  videoMetaSchema,
} from './schemas.js';
import type {
  AppConfig,
  CalendarAccountCalendar,
  CalendarAccountRecord,
  Collection,
  CollectionGroup,
  ColumnSet,
  InboxItem,
  InboxItemType,
  UserSettings,
} from './types.js';
import type { MigrateResult } from './vendor/rs-migrate.js';

export { recoverLegacyBinaryStringEncoding } from './legacy/binary-recovery.js';
export type {
  ArticleFetchCode,
  DownloadedImage,
  FetchedArticle,
  ImageDownloadCode,
  LinkEvent,
  LinkMetadata,
  SockethubInfo,
} from './link-metadata.js';
export {
  ArticleFetchError,
  DEFAULT_SOCKETHUB_ENDPOINT,
  downloadLinkImage,
  fetchArticle,
  fetchLinkMetadata,
  fetchSockethubInfo,
  ImageDownloadError,
  imageExtension,
  isPlaceholderImage,
  normalizeMetadata,
  supportsArticleFetch,
  supportsImageDownload,
} from './link-metadata.js';
export { migrator, wrapCodeBlock } from './migrations.js';
export { noteTitleFromBody, truncateTitle } from './note-title.js';
export type {
  BrowserStorageArea,
  ConfigStore,
  ConnectViaOAuthOptions,
  RSConfig,
  RSDiscovery,
} from './runtime.js';
export {
  connectViaOAuth,
  createConfigStore,
  DEFAULT_CONFIG_STORAGE_KEY,
  DirectRS,
  discoverStorage,
  extractTokenFromRedirect,
  parseUserAddress,
  schemeForHost,
} from './runtime.js';
export type { ScheduleInput, ScheduleKind } from './schedule.js';
export { applySchedule, eventSchedule } from './schedule.js';
export type {
  RefreshTagNamesOptions,
  TagNameCache,
  TagNameStorage,
} from './tag-names.js';
export {
  browserTagNameStorage,
  countTagNames,
  loadTagNames,
  refreshTagNames,
  TAG_NAMES_STORAGE_KEY,
} from './tag-names.js';
export type { TagCount } from './tags.js';
export {
  cleanTags,
  completeTagList,
  normalizeTag,
  parseTagList,
  readsAsTitleTag,
  splitTitleTags,
  suggestForTagList,
} from './tags.js';

/** Current item types — legacy types like 'voice-memo' are excluded */
const CURRENT_TYPES: Set<string> = new Set<string>([
  'bookmark',
  'note',
  'image',
  'audio',
  'video',
  'document',
  'todo',
  'email',
] satisfies InboxItemType[]);

export type {
  AppConfig,
  ArticleCopyFields,
  AudioItem,
  BoardColumn,
  BookmarkItem,
  CalendarAccountCalendar,
  CalendarAccountRecord,
  Collection,
  CollectionCalendarLink,
  CollectionGroup,
  CollectionViewMode,
  ColumnSet,
  DocumentItem,
  EmailItem,
  ImageItem,
  InboxItem,
  InboxItemBase,
  InboxItemType,
  NoteItem,
  PlanKind,
  TodoItem,
  UserSettings,
  VideoItem,
} from './types.js';
export {
  ARTICLE_FIELDS,
  ARTICLE_MIME_TYPE,
  articleCopyOf,
  articleFilePath,
  BOARD_UNSORTED,
  withoutArticleCopy,
} from './types.js';

export interface InboxModuleExports {
  getAll(): Promise<Record<string, InboxItem>>;
  getById(id: string): Promise<InboxItem | undefined>;
  store(
    item: InboxItem,
    fileData?: ArrayBuffer,
    thumbData?: ArrayBuffer,
  ): Promise<void>;
  remove(id: string, item?: InboxItem): Promise<void>;
  /** Delete a single stored file by path (e.g. an orphaned thumbnail). */
  removeFile(path: string): Promise<void>;
  getFile(
    path: string,
    cachedOnly?: boolean,
  ): Promise<{ data: ArrayBuffer; mimeType: string } | undefined>;
  /** Store a file on its own, for one an item points at by a second path. */
  storeFile(path: string, mimeType: string, data: ArrayBuffer): Promise<void>;
  /**
   * Read a UTF-8 text file (a saved article) as text. When the server
   * cannot be reached, this device's own copy is returned. With
   * `cachedOnly`, only this device's copy is read and nothing is fetched.
   */
  getTextFile(path: string, cachedOnly?: boolean): Promise<string | undefined>;
  getConfig(): Promise<AppConfig>;
  setConfig(config: AppConfig): Promise<void>;
  getUserSettings(): Promise<UserSettings>;
  setUserSettings(settings: UserSettings): Promise<void>;
  getAllCollections(): Promise<Record<string, Collection>>;
  getCollectionById(id: string): Promise<Collection | undefined>;
  storeCollection(collection: Collection): Promise<void>;
  removeCollection(id: string): Promise<void>;
  getAllColumnSets(): Promise<Record<string, ColumnSet>>;
  storeColumnSet(set: ColumnSet): Promise<void>;
  removeColumnSet(id: string): Promise<void>;
  getAllGroups(): Promise<Record<string, CollectionGroup>>;
  getGroupById(id: string): Promise<CollectionGroup | undefined>;
  storeGroup(group: CollectionGroup): Promise<void>;
  removeGroup(id: string): Promise<void>;
  getAllCalendarAccounts(): Promise<Record<string, CalendarAccountRecord>>;
  storeCalendarAccount(account: CalendarAccountRecord): Promise<void>;
  removeCalendarAccount(id: string): Promise<void>;
  onChange(handler: (event: unknown) => void): void;
  runAllMigrations(): Promise<MigrateResult[]>;
}

/** Maps item type to remoteStorage schema alias */
function schemaAlias(type: string): string {
  switch (type) {
    case 'audio':
      return 'audio-meta';
    case 'image':
      return 'image-meta';
    case 'video':
      return 'video-meta';
    case 'document':
      return 'document-meta';
    default:
      return type;
  }
}

/**
 * Minimal shape of the remotestoragejs `BaseClient` we receive in the module
 * builder. Defined locally so we don't pull the whole `remotestoragejs` type
 * dependency tree into this module's public types — and because the library's
 * own typings declare most methods as returning `Promise<unknown>`, which we'd
 * have to cast through anyway.
 */
type RSPrivateClient = {
  declareType(name: string, schema: object): void;
  getAll(path: string, maxAge?: false | number): Promise<unknown>;
  getObject(path: string): Promise<unknown>;
  storeObject(type: string, path: string, obj: object): Promise<unknown>;
  storeFile(
    mimeType: string,
    path: string,
    data: ArrayBuffer,
  ): Promise<unknown>;
  getFile(path: string, maxAge?: false | number): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  makePath(path: string): string;
  storage?: {
    remote?: {
      connected: boolean;
      delete(path: string): Promise<{ statusCode?: number }>;
    };
  };
  on(event: 'change', handler: (event: unknown) => void): void;
};

const InboxModule = {
  name: 'inbox',
  builder: (privateClient: RSPrivateClient) => {
    privateClient.declareType('bookmark', bookmarkSchema);
    privateClient.declareType('note', noteSchema);
    privateClient.declareType('image-meta', imageMetaSchema);
    privateClient.declareType('audio-meta', audioMetaSchema);
    privateClient.declareType('video-meta', videoMetaSchema);
    privateClient.declareType('document-meta', documentMetaSchema);

    // Register legacy schemas so old items can still be read for migration
    for (const ls of legacySchemas) {
      privateClient.declareType(ls.type, ls.schema);
    }
    privateClient.declareType('todo', todoSchema);
    privateClient.declareType('email', emailSchema);
    privateClient.declareType('app-config', appConfigSchema);
    privateClient.declareType('user-settings', userSettingsSchema);
    privateClient.declareType('collection', collectionSchema);
    privateClient.declareType('column-set', columnSetSchema);
    privateClient.declareType('collection-group', collectionGroupSchema);
    privateClient.declareType('calendar-account', calendarAccountSchema);

    /**
     * Delete a binary. `remove` works through the local cache and skips a
     * path this device has never read or written (`Cannot delete
     * non-existing node`), which would leave a file stored by another
     * device on the server with nothing pointing at it. Such a file is
     * deleted on the server directly, and a failure there is thrown.
     * `remote.connected` says an account is configured, not that the server
     * can be reached, so that includes being offline. With no account there
     * is no server to ask; the cache remove is still attempted.
     */
    async function removeStoredFile(path: string): Promise<void> {
      const cached = (await privateClient.getFile(path, false)) as
        | { data?: unknown }
        | undefined;
      const remote = privateClient.storage?.remote;
      if (cached?.data === undefined && remote?.connected) {
        const { statusCode } = await remote.delete(
          privateClient.makePath(path),
        );
        // 404: already gone, which is what was asked for.
        if (statusCode && statusCode >= 400 && statusCode !== 404) {
          throw new Error(`Deleting ${path} failed: HTTP ${statusCode}`);
        }
        return;
      }
      await privateClient.remove(path);
    }

    return {
      exports: {
        async getAll(): Promise<Record<string, InboxItem>> {
          // Pass `maxAge: false` to skip the cache-freshness check.
          //
          // remotestoragejs's default is `2 * syncInterval` (≈20s when
          // connected), and with that default `getAll` queues a remote sync
          // GET when cached nodes are older than the threshold and only
          // resolves once that sync round-trip completes. On a cold refresh
          // this means landing on a page like /todos shows nothing for
          // several seconds while the GET drains, and any item operation
          // queued in the meantime appears to "block" until sync fires.
          //
          // We get fresh data through the `change` event subscription
          // (origin: 'remote') in stores.ts, so the snapshot can be cache-
          // first without losing remote updates — this just stops blocking
          // the UI on the first fetch.
          const items = (await privateClient.getAll('items/', false)) as
            | Record<string, InboxItem>
            | undefined;
          if (!items) return {};
          // Stamp _migrateVersion on items that lack it (e.g. written by
          // the mobile app's direct HTTP client) so they aren't falsely
          // flagged as needing migration by getPending().
          // Only stamp current types — legacy types (e.g. voice-memo) must
          // remain unstamped so their migrations still run.
          const latestVersion = migrator.getLatestVersion('items');
          for (const item of Object.values(items) as InboxItem[]) {
            if (
              item &&
              typeof item === 'object' &&
              item._migrateVersion === undefined &&
              CURRENT_TYPES.has(item.type)
            ) {
              item._migrateVersion = latestVersion;
            }
          }
          return items;
        },

        async getById(id: string): Promise<InboxItem | undefined> {
          const item = (await privateClient.getObject(`items/${id}`)) as
            | InboxItem
            | undefined;
          if (
            item &&
            item._migrateVersion === undefined &&
            CURRENT_TYPES.has(item.type)
          ) {
            item._migrateVersion = migrator.getLatestVersion('items');
          }
          return item;
        },

        async store(
          item: InboxItem,
          fileData?: ArrayBuffer,
          thumbData?: ArrayBuffer,
        ): Promise<void> {
          // Stamp new items with the current migration version so they aren't
          // flagged as needing migration by getPending().
          if (item._migrateVersion === undefined) {
            item._migrateVersion = migrator.getLatestVersion('items');
          }
          if (
            fileData &&
            'filePath' in item &&
            item.filePath &&
            'mimeType' in item &&
            item.mimeType
          ) {
            // Pass the original ArrayBuffer (not a binary string): the local
            // IndexedDB cache stores it exactly, and the sync layer pushes it
            // to the server intact on the next cycle.
            await privateClient.storeFile(
              item.mimeType,
              item.filePath,
              fileData,
            );
          }
          if (
            thumbData &&
            'thumbPath' in item &&
            item.thumbPath &&
            'thumbMimeType' in item &&
            item.thumbMimeType
          ) {
            await privateClient.storeFile(
              item.thumbMimeType,
              item.thumbPath,
              thumbData,
            );
          }
          await privateClient.storeObject(
            schemaAlias(item.type),
            `items/${item.id}`,
            item,
          );
        },

        async remove(id: string, item?: InboxItem): Promise<void> {
          // Metadata first, then the binaries. The card is gone once its
          // item is, so a binary that cannot be deleted (offline, a server
          // error) is logged and does not fail the removal. That leaves an
          // orphaned, invisible file — harmless and reclaimable. The
          // previous order (file first) could strand an item whose file was
          // already gone: a permanently broken card in every client.
          await privateClient.remove(`items/${id}`);
          const paths = [
            item && 'filePath' in item ? item.filePath : undefined,
            item && 'thumbPath' in item ? item.thumbPath : undefined,
            item && 'articlePath' in item ? item.articlePath : undefined,
          ];
          for (const path of paths) {
            if (!path) continue;
            try {
              await removeStoredFile(path);
            } catch (error) {
              console.error(
                "[inbox] could not delete a removed card's file:",
                path,
                error,
              );
            }
          }
        },

        async removeFile(path: string): Promise<void> {
          await removeStoredFile(path);
        },

        async getFile(
          path: string,
          cachedOnly = false,
        ): Promise<{ data: ArrayBuffer; mimeType: string } | undefined> {
          const file = (await (cachedOnly
            ? privateClient.getFile(path, false)
            : privateClient.getFile(path))) as
            | {
                data: ArrayBuffer | string;
                mimeType?: string;
                contentType?: string;
              }
            | undefined;
          if (!file?.data) return undefined;
          const mimeType = file.mimeType || file.contentType || '';
          // Both branches are no-ops for correctly-uploaded files; they
          // recover bytes from the v1.8-and-earlier store path. See
          // `legacy/binary-recovery.ts` for the detection invariant.
          const data =
            typeof file.data === 'string'
              ? legacyBinaryStringToArrayBuffer(file.data)
              : recoverLegacyBinaryStringEncoding(file.data);
          return { data, mimeType };
        },

        async storeFile(
          path: string,
          mimeType: string,
          data: ArrayBuffer,
        ): Promise<void> {
          await privateClient.storeFile(mimeType, path, data);
        },

        async getTextFile(
          path: string,
          cachedOnly = false,
        ): Promise<string | undefined> {
          type TextFile = { data?: ArrayBuffer | string } | undefined;
          let file: TextFile;
          try {
            file = (await (cachedOnly
              ? privateClient.getFile(path, false)
              : privateClient.getFile(path))) as TextFile;
          } catch (error) {
            if (cachedOnly) throw error;
            // The freshness check failed (the server is unreachable): the
            // copy this device already has is still the article.
            file = (await privateClient.getFile(path, false)) as TextFile;
          }
          if (file?.data === undefined) return undefined;
          // remotestoragejs hands text back already decoded, and bytes when
          // this device stored the file itself. `getFile` above is for
          // binaries: its legacy recovery would mangle either shape of text.
          return typeof file.data === 'string'
            ? file.data
            : new TextDecoder('utf-8').decode(file.data);
        },

        async getConfig(): Promise<AppConfig> {
          return (
            ((await privateClient.getObject('config/app')) as AppConfig) || {}
          );
        },

        async setConfig(config: AppConfig): Promise<void> {
          await privateClient.storeObject('app-config', 'config/app', config);
        },

        async getUserSettings(): Promise<UserSettings> {
          return (
            ((await privateClient.getObject('config/user')) as UserSettings) ||
            {}
          );
        },

        async setUserSettings(settings: UserSettings): Promise<void> {
          await privateClient.storeObject(
            'user-settings',
            'config/user',
            settings,
          );
        },

        async getAllCollections(): Promise<Record<string, Collection>> {
          // See `getAll` above for why we pass `maxAge: false`.
          const cols = (await privateClient.getAll('collections/', false)) as
            | Record<string, Collection>
            | undefined;
          return cols || {};
        },

        async getCollectionById(id: string): Promise<Collection | undefined> {
          return (await privateClient.getObject(`collections/${id}`)) as
            | Collection
            | undefined;
        },

        async storeCollection(collection: Collection): Promise<void> {
          await privateClient.storeObject(
            'collection',
            `collections/${collection.id}`,
            collection,
          );
        },

        async removeCollection(id: string): Promise<void> {
          await privateClient.remove(`collections/${id}`);
        },

        async getAllColumnSets(): Promise<Record<string, ColumnSet>> {
          // See `getAll` above for why we pass `maxAge: false`.
          const sets = (await privateClient.getAll('boards/', false)) as
            | Record<string, ColumnSet>
            | undefined;
          return sets || {};
        },

        async storeColumnSet(set: ColumnSet): Promise<void> {
          await privateClient.storeObject(
            'column-set',
            `boards/${set.id}`,
            set,
          );
        },

        async removeColumnSet(id: string): Promise<void> {
          await privateClient.remove(`boards/${id}`);
        },

        async getAllGroups(): Promise<Record<string, CollectionGroup>> {
          // See `getAll` above for why we pass `maxAge: false`.
          const groups = (await privateClient.getAll('groups/', false)) as
            | Record<string, CollectionGroup>
            | undefined;
          return groups || {};
        },

        async getGroupById(id: string): Promise<CollectionGroup | undefined> {
          return (await privateClient.getObject(`groups/${id}`)) as
            | CollectionGroup
            | undefined;
        },

        async storeGroup(group: CollectionGroup): Promise<void> {
          await privateClient.storeObject(
            'collection-group',
            `groups/${group.id}`,
            group,
          );
        },

        async removeGroup(id: string): Promise<void> {
          await privateClient.remove(`groups/${id}`);
        },

        async getAllCalendarAccounts(): Promise<
          Record<string, CalendarAccountRecord>
        > {
          // See `getAll` above for why we pass `maxAge: false`.
          const accounts = (await privateClient.getAll(
            'calendar-accounts/',
            false,
          )) as Record<string, CalendarAccountRecord> | undefined;
          return accounts || {};
        },

        async storeCalendarAccount(
          account: CalendarAccountRecord,
        ): Promise<void> {
          await privateClient.storeObject(
            'calendar-account',
            `calendar-accounts/${account.id}`,
            account,
          );
        },

        async removeCalendarAccount(id: string): Promise<void> {
          await privateClient.remove(`calendar-accounts/${id}`);
        },

        onChange(handler: (event: unknown) => void): void {
          privateClient.on('change', handler);
        },

        async runAllMigrations(): Promise<MigrateResult[]> {
          return migrator.migrateAll('items', {
            getAll: () =>
              privateClient
                .getAll('items/', false)
                .then((r) => (r ?? {}) as Record<string, unknown>),
            save: async (key: string, doc: Record<string, unknown>) => {
              await privateClient.storeObject(
                schemaAlias((doc.type as string) ?? ''),
                `items/${key}`,
                doc,
              );
            },
          });
        },
      } satisfies InboxModuleExports,
    };
  },
};

export default InboxModule;
