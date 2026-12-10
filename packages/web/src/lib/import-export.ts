import type {
  AppConfig,
  Collection,
  CollectionGroup,
  ColumnSet,
  InboxItem,
  UserSettings,
} from '@inbox-rs/rs-module';
import { withoutArticleCopy } from '@inbox-rs/rs-module';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { get } from 'svelte/store';
import rs from './rs';
import {
  adoptStoredUserSettings,
  appConfig,
  collections,
  groups,
  holdColumnSetMove,
  items,
  loadArticleText,
  runForItem,
  storedColumnSets,
} from './stores';

export interface ExportManifest {
  version: 1;
  exportedAt: string;
  items: Record<string, InboxItem>;
  collections: Record<string, Collection>;
  groups: Record<string, CollectionGroup>;
  /** Missing from backups made before boards had their own documents. */
  boards?: Record<string, ColumnSet>;
  appConfig: AppConfig;
  userSettings: UserSettings;
  files: Record<string, { mimeType: string }>;
}

export interface ExportProgress {
  phase: 'metadata' | 'files' | 'zipping';
  current: number;
  total: number;
}

export interface ImportProgress {
  phase: 'reading' | 'clearing' | 'restoring';
  current: number;
  total: number;
}

const ARTICLE_MIME_TYPE = 'text/markdown';

function getInbox() {
  return rs.inbox;
}

export async function exportToZipBytes(
  onProgress?: (progress: ExportProgress) => void,
): Promise<Uint8Array> {
  const inbox = getInbox();
  if (!inbox) throw new Error('Storage not connected');

  onProgress?.({ phase: 'metadata', current: 0, total: 1 });

  // The config first: once it says the boards were moved, their copies are
  // stored, so the boards read after it has them.
  const config = (await inbox.getConfig()) as AppConfig;
  const [allItems, allCollections, allGroups, boards, settings] =
    await Promise.all([
      inbox.getAll() as Promise<Record<string, InboxItem>>,
      inbox.getAllCollections() as Promise<Record<string, Collection>>,
      inbox.getAllGroups() as Promise<Record<string, CollectionGroup>>,
      inbox.getAllColumnSets() as Promise<Record<string, ColumnSet>>,
      inbox.getUserSettings() as Promise<UserSettings>,
    ]);

  onProgress?.({ phase: 'metadata', current: 1, total: 1 });

  // Collect items that have binary files
  const fileItems: { filePath: string; mimeType: string }[] = [];
  for (const item of Object.values(allItems)) {
    if (
      'filePath' in item &&
      item.filePath &&
      'mimeType' in item &&
      item.mimeType
    ) {
      fileItems.push({ filePath: item.filePath, mimeType: item.mimeType });
    }
  }

  // Fetch binary files — fail on errors to avoid incomplete backups
  const zipData: Record<string, Uint8Array> = {};
  const filesManifest: Record<string, { mimeType: string }> = {};
  const failedFiles: string[] = [];

  for (let i = 0; i < fileItems.length; i++) {
    const { filePath, mimeType } = fileItems[i];
    onProgress?.({ phase: 'files', current: i, total: fileItems.length });
    try {
      const file = await inbox.getFile(filePath);
      if (file?.data) {
        zipData[`files/${filePath}`] = new Uint8Array(file.data);
        filesManifest[filePath] = { mimeType };
      } else {
        failedFiles.push(filePath);
      }
    } catch (_e) {
      failedFiles.push(filePath);
    }
  }

  // Saved article copies are text files a bookmark points at by a second
  // path. They are read as text: `getFile` is for binaries.
  for (const item of Object.values(allItems)) {
    if (item.type !== 'bookmark' || !item.articlePath) continue;
    const text = await loadArticleText(item.articlePath);
    if (text === null) {
      failedFiles.push(item.articlePath);
      continue;
    }
    zipData[`files/${item.articlePath}`] = strToU8(text);
    filesManifest[item.articlePath] = { mimeType: ARTICLE_MIME_TYPE };
  }

  if (failedFiles.length > 0) {
    throw new Error(
      `Export failed: ${failedFiles.length} file(s) could not be retrieved:\n${failedFiles.join('\n')}`,
    );
  }

  onProgress?.({
    phase: 'files',
    current: fileItems.length,
    total: fileItems.length,
  });

  const manifest: ExportManifest = {
    version: 1,
    exportedAt: new Date().toISOString(),
    items: allItems,
    collections: allCollections,
    groups: allGroups,
    boards,
    appConfig: config,
    userSettings: settings,
    files: filesManifest,
  };

  onProgress?.({ phase: 'zipping', current: 0, total: 1 });

  zipData['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  const zipped = zipSync(zipData);

  onProgress?.({ phase: 'zipping', current: 1, total: 1 });

  return zipped;
}

export async function exportAllData(
  onProgress?: (progress: ExportProgress) => void,
): Promise<Blob> {
  const zipped = await exportToZipBytes(onProgress);
  return new Blob([zipped as BlobPart], { type: 'application/zip' });
}

/** Replace everything with a backup. Boards aren't moved while it runs. */
export function importFromZipBytes(
  data: Uint8Array,
  onProgress?: (progress: ImportProgress) => void,
): Promise<void> {
  return holdColumnSetMove(() => importBackup(data, onProgress));
}

async function importBackup(
  data: Uint8Array,
  onProgress?: (progress: ImportProgress) => void,
): Promise<void> {
  const inbox = getInbox();
  if (!inbox) throw new Error('Storage not connected');

  onProgress?.({ phase: 'reading', current: 0, total: 1 });

  const unzipped = unzipSync(data);

  const manifestBytes = unzipped['manifest.json'];
  if (!manifestBytes) {
    throw new Error('Invalid export file: missing manifest.json');
  }

  const manifest: ExportManifest = JSON.parse(strFromU8(manifestBytes));
  if (manifest.version !== 1) {
    throw new Error(`Unsupported export version: ${manifest.version}`);
  }

  onProgress?.({ phase: 'reading', current: 1, total: 1 });

  // Clear existing data
  const existingItems = get(items);
  const existingCollections = get(collections);
  const existingGroups = get(groups);
  const existingBoards = get(storedColumnSets);
  const totalToRemove =
    Object.keys(existingItems).length +
    Object.keys(existingCollections).length +
    Object.keys(existingGroups).length +
    Object.keys(existingBoards).length;
  let removed = 0;

  onProgress?.({ phase: 'clearing', current: 0, total: totalToRemove });

  for (const [id, item] of Object.entries(existingItems)) {
    // Through the per-item queue so a save still landing can't follow the
    // clear and resurrect the item.
    // Remove what is stored once our turn comes: a queued save may have
    // moved the binaries the snapshot names.
    await runForItem(id, () => inbox.remove(id, get(items)[id] ?? item));
    removed++;
    onProgress?.({ phase: 'clearing', current: removed, total: totalToRemove });
  }
  for (const id of Object.keys(existingCollections)) {
    await inbox.removeCollection(id);
    removed++;
    onProgress?.({ phase: 'clearing', current: removed, total: totalToRemove });
  }
  for (const id of Object.keys(existingGroups)) {
    await inbox.removeGroup(id);
    removed++;
    onProgress?.({ phase: 'clearing', current: removed, total: totalToRemove });
  }
  for (const id of Object.keys(existingBoards)) {
    await inbox.removeColumnSet(id);
    removed++;
    onProgress?.({ phase: 'clearing', current: removed, total: totalToRemove });
  }

  // Older backups carry their boards in the app config, and one made before
  // they were moved holds both: the config fills in what the list lacks.
  const legacy = manifest.appConfig?.columnSetsMoved
    ? []
    : (manifest.appConfig?.columnSets ?? []);
  const boards: ColumnSet[] = Object.values({
    ...Object.fromEntries(legacy.map((s) => [s.id, s])),
    ...manifest.boards,
  });

  // Restore data: groups -> collections -> items
  const totalToRestore =
    boards.length +
    Object.keys(manifest.groups).length +
    Object.keys(manifest.collections).length +
    Object.keys(manifest.items).length;
  let restored = 0;

  onProgress?.({ phase: 'restoring', current: 0, total: totalToRestore });

  for (const set of boards) {
    await inbox.storeColumnSet(set);
    restored++;
    onProgress?.({
      phase: 'restoring',
      current: restored,
      total: totalToRestore,
    });
  }

  for (const group of Object.values(manifest.groups)) {
    await inbox.storeGroup(group);
    restored++;
    onProgress?.({
      phase: 'restoring',
      current: restored,
      total: totalToRestore,
    });
  }

  for (const collection of Object.values(manifest.collections)) {
    await inbox.storeCollection(collection);
    restored++;
    onProgress?.({
      phase: 'restoring',
      current: restored,
      total: totalToRestore,
    });
  }

  for (const item of Object.values(manifest.items)) {
    let fileData: ArrayBuffer | undefined;
    if ('filePath' in item && item.filePath) {
      const zipPath = `files/${item.filePath}`;
      const bytes = unzipped[zipPath];
      if (bytes) {
        fileData = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
      }
    }
    const articleBytes =
      item.type === 'bookmark' && item.articlePath
        ? unzipped[`files/${item.articlePath}`]
        : undefined;
    await runForItem(item.id, async () => {
      if (item.type !== 'bookmark' || !item.articlePath) {
        await inbox.store(item, fileData);
        return;
      }
      if (!articleBytes) {
        // The archive has no such file. A pointer to nothing would offer an
        // article that cannot open, and fail every later export.
        await inbox.store(withoutArticleCopy(item), fileData);
        return;
      }
      await inbox.storeFile(
        item.articlePath,
        ARTICLE_MIME_TYPE,
        articleBytes.buffer.slice(
          articleBytes.byteOffset,
          articleBytes.byteOffset + articleBytes.byteLength,
        ) as ArrayBuffer,
      );
      await inbox.store(item, fileData);
    });
    restored++;
    onProgress?.({
      phase: 'restoring',
      current: restored,
      total: totalToRestore,
    });
  }

  // Restore config and settings (always write, even if empty, to clear old
  // values). Its boards were restored above, so they are not moved again.
  await inbox.setConfig({ ...manifest.appConfig, columnSetsMoved: true });
  await inbox.setUserSettings(manifest.userSettings ?? {});

  // Reload all stores
  const [allItems, allCollections, allGroups, allBoards, config, settings] =
    await Promise.all([
      inbox.getAll() as Promise<Record<string, InboxItem>>,
      inbox.getAllCollections() as Promise<Record<string, Collection>>,
      inbox.getAllGroups() as Promise<Record<string, CollectionGroup>>,
      inbox.getAllColumnSets() as Promise<Record<string, ColumnSet>>,
      inbox.getConfig() as Promise<AppConfig>,
      inbox.getUserSettings() as Promise<UserSettings>,
    ]);
  items.set(allItems);
  collections.set(allCollections);
  groups.set(allGroups);
  storedColumnSets.set(allBoards);
  appConfig.set(config);
  adoptStoredUserSettings(settings);
}

export async function importAllData(
  file: File,
  onProgress?: (progress: ImportProgress) => void,
): Promise<void> {
  const buffer = await file.arrayBuffer();
  return importFromZipBytes(new Uint8Array(buffer), onProgress);
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
