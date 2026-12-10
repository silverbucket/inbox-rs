/**
 * Pure per-item-type builders that translate the AddEntryModal's per-type
 * form state into a fully-formed `InboxItem` (plus optional `fileData` for
 * binary types). Pulled out of the Svelte form components so the
 * field-shaping rules — title fallbacks, edit-time metadata preservation,
 * file extension picking, completedAt stamping — can be unit-tested
 * without mounting the UI.
 *
 * Each function takes a `ctx` (id/createdAt/editItem) plus a typed `data`
 * bag of the form's own state. Synchronous types return `BuildItemResult`
 * directly; file-backed types are async because they have to materialise
 * `arrayBuffer()` from a `File` or `Blob`. Functions that can fail in a
 * non-error way (e.g. an Image form with no file picked and no existing
 * file to keep) return `null` — the caller treats that as "save is a
 * no-op right now".
 */

import type {
  AudioItem,
  BookmarkItem,
  DocumentItem,
  EmailItem,
  ImageItem,
  InboxItem,
  NoteItem,
  TodoItem,
} from '@inbox-rs/rs-module';
import {
  applySchedule,
  articleCopyOf,
  noteTitleFromBody,
} from '@inbox-rs/rs-module';
import { type BuildItemResult, getFileExtension } from './add-entry-modal';
import { generateThumbnail, THUMB_MIME_TYPE } from './thumbnail';

/** Lightweight check kept inline so `./ics` (and its timezone tables) stays lazy. */
function isCalendarFile(file: File): boolean {
  return file.type === 'text/calendar' || /\.ics$/i.test(file.name);
}

export interface BuildContext {
  id: string;
  createdAt: string;
  editItem?: InboxItem;
}

/**
 * Carry the edit target's type-agnostic fields onto a freshly-rebuilt item.
 * Collection membership, scheduling, soft plans and board columns are placement/metadata the per-type
 * forms never surface, so without this every edit would silently move the
 * item back to the Inbox and strip its calendar schedule (losing the
 * eventUrl/eventEtag pointer to an already-posted entry). Applied
 * unconditionally on edit (including across type conversions).
 */
function preserveCollection<T extends InboxItem>(
  ctx: BuildContext,
  item: T,
): T {
  if (ctx.editItem?.collectionId) {
    item.collectionId = ctx.editItem.collectionId;
  }
  if (ctx.editItem) {
    const schedule: Partial<InboxItem> = {};
    for (const key of [
      'startsAt',
      'endsAt',
      'allDay',
      'scheduleKind',
      'cancelled',
      'location',
      'eventUrl',
      'eventEtag',
      'archived',
      'archivedAt',
      'archiveReason',
      // Soft plan ("next week") — a content edit must not unplan the todo.
      'planKind',
      'planStart',
      // Board placement — an edit must not send the card back to Unsorted.
      'boardColumns',
      // Tags — an edit must not strip them.
      'tags',
    ] as const) {
      if (ctx.editItem[key] !== undefined) {
        (schedule as Record<string, unknown>)[key] = ctx.editItem[key];
      }
    }
    Object.assign(item, schedule);
  }
  return item;
}

export interface BookmarkFormData {
  url: string;
  title: string;
  description: string;
  body?: string;
}

export function buildBookmarkItem(
  ctx: BuildContext,
  data: BookmarkFormData,
): BuildItemResult {
  const bookmark: BookmarkItem = {
    id: ctx.id,
    type: 'bookmark',
    title: data.title || data.url,
    url: data.url,
    description: data.description || undefined,
    body: data.body || undefined,
    createdAt: ctx.createdAt,
  };
  // Preserve enrichment metadata fetched by the extension (favicon,
  // ogImage, siteName, downloaded image). Older callers do not pass body,
  // so preserve extension-captured content for those callers; the bookmark
  // form passes body explicitly and can therefore edit or clear it.
  if (ctx.editItem && ctx.editItem.type === 'bookmark') {
    if (ctx.editItem.favicon) bookmark.favicon = ctx.editItem.favicon;
    if (ctx.editItem.ogImage) bookmark.ogImage = ctx.editItem.ogImage;
    if (ctx.editItem.siteName) bookmark.siteName = ctx.editItem.siteName;
    if (data.body === undefined && ctx.editItem.body) {
      bookmark.body = ctx.editItem.body;
    }
    if (ctx.editItem.filePath) bookmark.filePath = ctx.editItem.filePath;
    if (ctx.editItem.mimeType) bookmark.mimeType = ctx.editItem.mimeType;
    // The saved article copy is a file the bookmark points at: an edit that
    // dropped the pointer would orphan the file and lose the article.
    if (ctx.editItem.articlePath) {
      Object.assign(bookmark, articleCopyOf(ctx.editItem));
    }
    // "Looked, and kept nothing" is about one page: a new address is a
    // page nobody has looked at.
    if (ctx.editItem.articleChecked && ctx.editItem.url === bookmark.url) {
      bookmark.articleChecked = ctx.editItem.articleChecked;
    }
  }
  return { item: preserveCollection(ctx, bookmark) };
}

export interface NoteFormData {
  title: string;
  body: string;
  description: string;
}

export function buildNoteItem(
  ctx: BuildContext,
  data: NoteFormData,
): BuildItemResult {
  const item: NoteItem = {
    id: ctx.id,
    type: 'note',
    title: data.title || noteTitleFromBody(data.body),
    body: data.body,
    description: data.description || undefined,
    createdAt: ctx.createdAt,
  };
  return { item: preserveCollection(ctx, item) };
}

export interface ImageFormData {
  title: string;
  description: string;
  file: File | null;
  /** Markdown notes kept with the image. Omitted leaves an edit's notes as-is. */
  body?: string;
}

export async function buildImageItem(
  ctx: BuildContext,
  data: ImageFormData,
): Promise<BuildItemResult | null> {
  if (data.file) {
    // On edit, reuse the original file path so the new bytes overwrite
    // the existing storage location instead of leaving the old blob behind.
    const existingPath =
      ctx.editItem?.type === 'image' ? ctx.editItem.filePath : undefined;
    const ext = getFileExtension(data.file.name);
    const filePath = existingPath || `files/${ctx.id}${ext}`;
    const fileData = await data.file.arrayBuffer();
    // Best-effort thumbnail for grid cards (null when the original is already
    // small or the browser can't decode it — consumers fall back to filePath).
    // On edit, reuse the existing thumb path so replaced bytes overwrite it.
    const existingThumbPath =
      ctx.editItem?.type === 'image' ? ctx.editItem.thumbPath : undefined;
    const thumb = await generateThumbnail(data.file);
    const thumbPath = thumb
      ? existingThumbPath || `files/${ctx.id}.thumb.jpg`
      : undefined;
    // If an edit drops the thumbnail (new bytes can't be downscaled) or moves
    // it to a different path, the old thumb file is no longer referenced by
    // anything — flag it for the caller to delete so it doesn't linger in
    // storage. When the thumb is regenerated at the same path it's simply
    // overwritten, so there's nothing to remove.
    const removePaths =
      existingThumbPath && existingThumbPath !== thumbPath
        ? [existingThumbPath]
        : undefined;
    const item: ImageItem = {
      id: ctx.id,
      type: 'image',
      title: data.title || data.file.name,
      filePath,
      mimeType: data.file.type,
      thumbPath,
      thumbMimeType: thumb ? THUMB_MIME_TYPE : undefined,
      description: data.description || undefined,
      createdAt: ctx.createdAt,
    };
    const body =
      data.body ??
      (ctx.editItem?.type === 'image' ? ctx.editItem.body : undefined);
    if (body) item.body = body;
    return {
      item: preserveCollection(ctx, item),
      fileData,
      thumbData: thumb?.data,
      ...(removePaths ? { removePaths } : {}),
    };
  }
  if (ctx.editItem && ctx.editItem.type === 'image') {
    const item: ImageItem = {
      ...ctx.editItem,
      title: data.title || ctx.editItem.title,
      description: data.description || undefined,
    };
    if (data.body !== undefined) item.body = data.body || undefined;
    return { item };
  }
  return null;
}

/**
 * Turn a note into an image item that keeps the note's id, title, notes and
 * placement, so dropping a picture onto a note joins the two in one card.
 */
export async function noteToImage(
  note: NoteItem,
  file: File,
): Promise<BuildItemResult | null> {
  const built = await buildImageItem(
    { id: note.id, createdAt: note.createdAt, editItem: note },
    {
      title: note.title,
      description: note.description ?? '',
      body: note.body,
      file,
    },
  );
  if (!built) return null;
  return { ...built, item: noteImageFor(note, built.item as ImageItem) };
}

/**
 * The image card `noteToImage` made, for a newer copy of the same note: the
 * picture stays, everything the note carries (text, placement, schedule,
 * tags, pin, todo state) is taken from `note`. Reading the picture takes a
 * while, and the note can change meanwhile; the caller applies this to the
 * stored note at the moment it writes.
 */
export function noteImageFor(note: NoteItem, image: ImageItem): ImageItem {
  const item: ImageItem = {
    id: note.id,
    type: 'image',
    // An untitled note took the file's name.
    title: note.title || image.title,
    filePath: image.filePath,
    mimeType: image.mimeType,
    thumbPath: image.thumbPath,
    thumbMimeType: image.thumbMimeType,
    description: note.description || undefined,
    createdAt: note.createdAt,
  };
  if (note.body) item.body = note.body;
  preserveCollection(
    { id: note.id, createdAt: note.createdAt, editItem: note },
    item,
  );
  if (note.pinned) item.pinned = true;
  if (note.isTodo) {
    item.isTodo = true;
    if (note.completed) item.completed = true;
    if (note.completedAt) item.completedAt = note.completedAt;
  }
  return item;
}

export interface AudioFormData {
  title: string;
  body: string;
  description: string;
  file: File | null;
  recordedBlob: Blob | null;
  recordingDuration: number;
  transcript: string;
}

export async function buildAudioItem(
  ctx: BuildContext,
  data: AudioFormData,
): Promise<BuildItemResult | null> {
  if (data.recordedBlob || data.file) {
    const existingPath =
      ctx.editItem?.type === 'audio' ? ctx.editItem.filePath : undefined;
    let filePath: string;
    let mimeType: string;
    let duration: number | undefined;
    let fileData: ArrayBuffer;
    if (data.recordedBlob) {
      const ext = data.recordedBlob.type.includes('webm')
        ? '.webm'
        : data.recordedBlob.type.includes('mp4')
          ? '.mp4'
          : '.ogg';
      filePath = existingPath || `files/${ctx.id}${ext}`;
      mimeType = data.recordedBlob.type || 'audio/webm';
      fileData = await data.recordedBlob.arrayBuffer();
      duration = data.recordingDuration || undefined;
    } else if (data.file) {
      const ext = getFileExtension(data.file.name);
      filePath = existingPath || `files/${ctx.id}${ext}`;
      mimeType = data.file.type;
      fileData = await data.file.arrayBuffer();
    } else {
      return null;
    }
    const memoBody = data.body || data.transcript || undefined;
    const autoTitle = data.title || data.transcript || 'Audio';
    // Only text counts. A recording whose transcription failed or was
    // skipped (offline) must keep offering Transcribe in the item view.
    const transcribed = !!(data.transcript || data.body) || undefined;
    const item: AudioItem = {
      id: ctx.id,
      type: 'audio',
      title: autoTitle,
      filePath,
      mimeType,
      duration,
      body: memoBody,
      transcribed,
      description: data.description || undefined,
      createdAt: ctx.createdAt,
    };
    return { item: preserveCollection(ctx, item), fileData };
  }
  if (ctx.editItem && ctx.editItem.type === 'audio') {
    const item: AudioItem = {
      ...ctx.editItem,
      title: data.title || ctx.editItem.title,
      body: data.body || undefined,
      description: data.description || undefined,
    };
    return { item };
  }
  return null;
}

export interface DocumentFormData {
  title: string;
  description: string;
  file: File | null;
}

export async function buildDocumentItem(
  ctx: BuildContext,
  data: DocumentFormData,
): Promise<BuildItemResult | null> {
  // A calendar file (mail invite, event-site export) is worth more as a
  // scheduled note than as an opaque file: title, time and details land on
  // the card and it can go straight to a calendar. Unparseable files still
  // store as documents.
  if (data.file && !ctx.editItem && isCalendarFile(data.file)) {
    const [{ parseIcs }, text] = await Promise.all([
      import('./ics'),
      data.file.text(),
    ]);
    const parsed = parseIcs(text);
    if (parsed) {
      const note = buildNoteItem(ctx, {
        title: data.title || parsed.title,
        body: parsed.body,
        description: [
          data.description,
          parsed.description,
          parsed.unresolvedZone &&
            `Time zone '${parsed.unresolvedZone}' not recognised; shown in local time`,
        ]
          .filter(Boolean)
          .join('\n\n'),
      });
      // Exact, not rounded: the end instant round-trips to exports as is.
      const durationMin = parsed.end
        ? (parsed.end.getTime() - parsed.start.getTime()) / 60_000
        : undefined;
      const scheduled = applySchedule(note.item, {
        kind: parsed.kind,
        start: parsed.start,
        end: parsed.end,
        durationMin,
        allDay: parsed.allDay,
        location: parsed.location,
      });
      if (parsed.cancelled) scheduled.cancelled = true;
      return {
        item: parsed.completed
          ? {
              ...scheduled,
              completed: true,
              completedAt: parsed.completedAt?.toISOString() ?? ctx.createdAt,
            }
          : scheduled,
      };
    }
  }
  if (data.file) {
    const existingPath =
      ctx.editItem?.type === 'document' ? ctx.editItem.filePath : undefined;
    const ext = getFileExtension(data.file.name);
    const filePath = existingPath || `files/${ctx.id}${ext}`;
    const fileData = await data.file.arrayBuffer();
    const item: DocumentItem = {
      id: ctx.id,
      type: 'document',
      title: data.title || data.file.name,
      filePath,
      // An 'Open with' file can carry no type; storage skips the upload
      // when mimeType is empty.
      mimeType: data.file.type || 'application/octet-stream',
      fileSize: data.file.size,
      fileName: data.file.name,
      description: data.description || undefined,
      createdAt: ctx.createdAt,
    };
    return { item: preserveCollection(ctx, item), fileData };
  }
  if (ctx.editItem && ctx.editItem.type === 'document') {
    const item: DocumentItem = {
      ...ctx.editItem,
      title: data.title || ctx.editItem.title,
      description: data.description || undefined,
    };
    return { item };
  }
  return null;
}

export interface EmailFormData {
  title: string;
  body: string;
  from: string;
  notes: string;
}

export function buildEmailItem(
  ctx: BuildContext,
  data: EmailFormData,
): BuildItemResult {
  // Preserve the mid: URI when editing — this links the captured email
  // back to the user's mail client and isn't surfaced in the form.
  const messageUrl =
    ctx.editItem?.type === 'email' ? ctx.editItem.messageUrl : undefined;
  const item: EmailItem = {
    id: ctx.id,
    type: 'email',
    title: data.title || 'Untitled email',
    body: data.body,
    from: data.from || undefined,
    notes: data.notes || undefined,
    messageUrl,
    createdAt: ctx.createdAt,
  };
  return { item: preserveCollection(ctx, item) };
}

export interface TodoFormData {
  title: string;
  body: string;
  description: string;
  completed: boolean;
}

export function buildTodoItem(
  ctx: BuildContext,
  data: TodoFormData,
): BuildItemResult {
  // Stamp `completedAt` only on the false→true transition. Otherwise we
  // pass the editItem's existing value through untouched — including the
  // case where the user *unchecks* a previously-completed todo, where we
  // intentionally retain the historical timestamp instead of clearing
  // it. This matches the pre-refactor behaviour and means downstream
  // surfaces can still show "last completed at <time>" hints on a
  // re-opened todo.
  const wasCompleted =
    ctx.editItem && 'completed' in ctx.editItem && !!ctx.editItem.completed;
  const previousCompletedAt =
    ctx.editItem && 'completedAt' in ctx.editItem
      ? ctx.editItem.completedAt
      : undefined;
  const completedAt =
    data.completed && !wasCompleted
      ? new Date().toISOString()
      : previousCompletedAt;
  const item: TodoItem = {
    id: ctx.id,
    type: 'todo',
    title: data.title,
    body: data.body || undefined,
    completed: data.completed,
    completedAt,
    description: data.description || undefined,
    createdAt: ctx.createdAt,
    isTodo: true,
  };
  return { item: preserveCollection(ctx, item) };
}
