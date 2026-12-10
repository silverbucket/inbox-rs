import type { InboxItem } from '@inbox-rs/rs-module';
import { cleanTags } from '@inbox-rs/rs-module';
import { get } from 'svelte/store';
import {
  buildBookmarkItem,
  buildDocumentItem,
  buildImageItem,
  buildNoteItem,
} from './build-item';
import { detectCaptureKind, splitNoteTags } from './capture-detect';
import {
  downloadDirectImage,
  imageNameFromUrl,
  isDirectImageUrl,
} from './direct-image';
import { collections, moveItemToCollection, storeItem } from './stores';

export { downloadDirectImage } from './direct-image';

export interface CaptureOptions {
  /**
   * Read `#words` as tags. For text the user typed only: a pasted sentence
   * or tweet has hashtags of its own, and those are content, not filing.
   */
  readTags?: boolean;
  /** Tags the capture gets whatever it is: the ones its list is filtered by. */
  tags?: readonly string[];
}

/** Detect, build and store a quick capture. Returns the created item so the
 *  caller can offer Undo; null when there's nothing to capture. When a
 *  collectionId is given (capturing from a collection view), the item is filed
 *  into that collection. */
export async function captureDetected(
  raw: string,
  collectionId?: string,
  options: CaptureOptions = {},
): Promise<{ item: InboxItem } | null> {
  const found = detectCaptureKind(raw);
  // `#words` typed in a one-line note are its tags. A link is never read
  // for them (its `#` is a fragment), nor is pasted text.
  const typed =
    options.readTags && found.kind === 'note'
      ? splitNoteTags(found.body)
      : null;
  const detected: typeof found = typed
    ? { kind: 'note', body: typed.body }
    : found;
  const tags = cleanTags([...(options.tags ?? []), ...(typed?.tags ?? [])]);
  const ctx = { id: crypto.randomUUID(), createdAt: new Date().toISOString() };

  if (detected.kind === 'empty') return null;

  // Validate the destination before storing: moveItemToCollection silently
  // no-ops for a missing collection, which would otherwise leave the item in
  // the Inbox while this function still reported success. Fail up front so the
  // caller can surface the error and no orphaned item is left behind.
  if (collectionId && !get(collections)[collectionId]) {
    throw new Error('Target collection no longer exists');
  }

  const directImage =
    detected.kind === 'bookmark'
      ? await downloadDirectImage(detected.url)
      : null;
  const remoteImageUrl =
    detected.kind === 'bookmark' &&
    !directImage &&
    isDirectImageUrl(detected.url)
      ? detected.url
      : null;
  const built = directImage
    ? await buildImageItem(ctx, {
        title: directImage.name,
        description: '',
        file: directImage,
      })
    : remoteImageUrl
      ? {
          item: {
            id: ctx.id,
            type: 'image' as const,
            title: imageNameFromUrl(remoteImageUrl),
            sourceUrl: remoteImageUrl,
            createdAt: ctx.createdAt,
          },
        }
      : detected.kind === 'bookmark'
        ? buildBookmarkItem(ctx, {
            url: detected.url,
            title: '',
            description: '',
          })
        : buildNoteItem(ctx, {
            title: '',
            body: detected.body,
            description: '',
          });

  if (!built) return null;
  if (directImage && built.item.type === 'image') {
    built.item.sourceUrl =
      detected.kind === 'bookmark' ? detected.url : undefined;
  }
  if (tags.length) built.item.tags = tags;

  // Stored pre-filed so the item is written once; the move only registers
  // it in the collection's itemIds (see moveItemToCollection). The returned
  // draft stays as built, like before.
  await storeItem(
    collectionId ? { ...built.item, collectionId } : built.item,
    built.fileData,
    built.thumbData,
  );
  if (collectionId) {
    await moveItemToCollection(built.item.id, collectionId);
  }
  // Fill the bookmark's title/description/preview image from the page's
  // metadata, then keep its article, in the background — the capture itself
  // must never wait on (or fail because of) the link preview service.
  if (built.item.type === 'bookmark') {
    const bookmark = built.item;
    void import('./article-copy')
      .then((m) => m.fillNewBookmark(bookmark))
      .catch(() => {
        // Background enrichment must never fail a capture.
      });
  }
  return { item: built.item };
}

/** Build and store a dropped/pasted file directly — the chrome-less counterpart
 *  to the ⊕ picker, which opens the full form. Images become image items,
 *  everything else a document item. An optional caption becomes the title
 *  (the builders fall back to the filename when it's blank). Returns the
 *  created item so the caller can offer Undo. */
export async function captureFile(
  file: File,
  caption = '',
  collectionId?: string,
  tags: readonly string[] = [],
): Promise<{ item: InboxItem } | null> {
  const ctx = { id: crypto.randomUUID(), createdAt: new Date().toISOString() };
  const title = caption.trim();

  // Mirror captureDetected: validate the destination before storing so a
  // missing collection fails up front rather than silently orphaning the item
  // in the Inbox (moveItemToCollection no-ops for a missing collection).
  if (collectionId && !get(collections)[collectionId]) {
    throw new Error('Target collection no longer exists');
  }

  const built = file.type.startsWith('image/')
    ? await buildImageItem(ctx, { title, description: '', file })
    : await buildDocumentItem(ctx, { title, description: '', file });
  // The builders only return null without a file; we always pass one.
  if (!built) return null;
  const clean = cleanTags(tags);
  if (clean.length) built.item.tags = clean;

  // Stored pre-filed so the item is written once; the move only registers
  // it in the collection's itemIds (see moveItemToCollection). The returned
  // draft stays as built, like before.
  await storeItem(
    collectionId ? { ...built.item, collectionId } : built.item,
    built.fileData,
    built.thumbData,
  );
  if (collectionId) {
    await moveItemToCollection(built.item.id, collectionId);
  }
  return { item: built.item };
}
