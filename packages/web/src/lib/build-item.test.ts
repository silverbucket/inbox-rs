// @vitest-environment jsdom
import type {
  AudioItem,
  BookmarkItem,
  DocumentItem,
  EmailItem,
  ImageItem,
  NoteItem,
  TodoItem,
} from '@inbox-rs/rs-module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BuildContext,
  buildAudioItem,
  buildBookmarkItem,
  buildDocumentItem,
  buildEmailItem,
  buildImageItem,
  buildNoteItem,
  buildTodoItem,
  noteImageFor,
  noteToImage,
} from './build-item';
import { buildIcs } from './ics';

const FIXED_NOW = '2026-04-30T12:00:00.000Z';

beforeEach(() => {
  // Pin Date so completedAt stamping is deterministic.
  vi.useFakeTimers();
  vi.setSystemTime(new Date(FIXED_NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

const ctx = (overrides: Partial<BuildContext> = {}): BuildContext => ({
  id: overrides.id ?? 'item-1',
  createdAt: overrides.createdAt ?? '2026-04-29T08:00:00.000Z',
  editItem: overrides.editItem,
});

describe('buildBookmarkItem', () => {
  it('creates a new bookmark with title falling back to URL', () => {
    const result = buildBookmarkItem(ctx(), {
      url: 'https://example.com/article',
      title: '',
      description: '',
    });

    expect(result.fileData).toBeUndefined();
    expect(result.item).toEqual({
      id: 'item-1',
      type: 'bookmark',
      title: 'https://example.com/article',
      url: 'https://example.com/article',
      description: undefined,
      createdAt: '2026-04-29T08:00:00.000Z',
    });
  });

  it("keeps a bookmark's saved article copy across an edit", () => {
    const editItem: BookmarkItem = {
      id: 'bm-1',
      type: 'bookmark',
      title: 'Old title',
      url: 'https://example.com/a-post',
      articlePath: 'files/bm-1.article.md',
      articleWords: 1830,
      articleSavedAt: '2026-12-01T10:00:00.000Z',
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    const { item } = buildBookmarkItem(
      { id: editItem.id, createdAt: editItem.createdAt, editItem },
      { url: editItem.url, title: 'New title', description: '' },
    );
    expect(item).toMatchObject({
      title: 'New title',
      articlePath: 'files/bm-1.article.md',
      articleWords: 1830,
      articleSavedAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it('keeps everything said about the article copy, such as where it came from', () => {
    const editItem: BookmarkItem = {
      id: 'bm-2',
      type: 'bookmark',
      title: 'Old title',
      url: 'https://example.com/a-post',
      articlePath: 'files/bm-2.article.md',
      articleWords: 900,
      articleSavedAt: '2026-12-01T10:00:00.000Z',
      articleArchivedAt: '2024-03-01T09:00:00Z',
      articleArchiveUrl: 'https://web.archive.org/web/2024/x',
      articlePartial: true,
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    const { item } = buildBookmarkItem(
      { id: editItem.id, createdAt: editItem.createdAt, editItem },
      { url: editItem.url, title: 'New title', description: '' },
    );
    expect(item).toMatchObject({
      articleArchivedAt: '2024-03-01T09:00:00Z',
      articleArchiveUrl: 'https://web.archive.org/web/2024/x',
      articlePartial: true,
    });
  });

  it('remembers that a page had no article only while the address is the same', () => {
    const editItem: BookmarkItem = {
      id: 'bm-3',
      type: 'bookmark',
      title: 'A listing',
      url: 'https://example.com/',
      articleChecked: '2026-12-01T10:00:00.000Z',
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    const ctx3 = { id: editItem.id, createdAt: editItem.createdAt, editItem };
    expect(
      buildBookmarkItem(ctx3, {
        url: editItem.url,
        title: 'Renamed',
        description: '',
      }).item,
    ).toHaveProperty('articleChecked', '2026-12-01T10:00:00.000Z');
    expect(
      buildBookmarkItem(ctx3, {
        url: 'https://example.com/a-post',
        title: 'Renamed',
        description: '',
      }).item,
    ).not.toHaveProperty('articleChecked');
  });

  it('uses the provided title when present and trims empty descriptions', () => {
    const result = buildBookmarkItem(ctx(), {
      url: 'https://example.com',
      title: 'Best Article',
      description: '   ',
    });

    expect((result.item as BookmarkItem).title).toBe('Best Article');
    // Whitespace-only is left as-is by the form (it's a non-empty string),
    // documenting current behaviour. If we ever want to trim, do it in the
    // builder so this test guards the change.
    expect((result.item as BookmarkItem).description).toBe('   ');
  });

  it('stores Markdown notes separately from the fetched page description', () => {
    const result = buildBookmarkItem(ctx(), {
      url: 'https://example.com',
      title: 'Example',
      description: 'Page summary',
      body: '## My notes\n\nRemember **this**.',
    });

    expect(result.item).toMatchObject({
      description: 'Page summary',
      body: '## My notes\n\nRemember **this**.',
    });
  });

  it('can clear an existing bookmark body', () => {
    const editItem: BookmarkItem = {
      id: 'item-1',
      type: 'bookmark',
      title: 'Example',
      url: 'https://example.com',
      body: 'Old captured content',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const result = buildBookmarkItem(ctx({ editItem }), {
      url: editItem.url,
      title: editItem.title,
      description: '',
      body: '',
    });

    expect((result.item as BookmarkItem).body).toBeUndefined();
  });

  it('preserves extension-fetched metadata across edits', () => {
    const editItem: BookmarkItem = {
      id: 'item-1',
      type: 'bookmark',
      title: 'Old Title',
      url: 'https://example.com',
      createdAt: '2026-04-29T08:00:00.000Z',
      favicon: 'https://example.com/favicon.ico',
      ogImage: 'https://example.com/og.png',
      siteName: 'Example',
      body: 'embedded tweet text',
      filePath: 'files/abc.png',
      mimeType: 'image/png',
    };

    const result = buildBookmarkItem(ctx({ editItem }), {
      url: 'https://example.com',
      title: 'New Title',
      description: 'note',
    });

    expect(result.item).toMatchObject({
      title: 'New Title',
      description: 'note',
      favicon: 'https://example.com/favicon.ico',
      ogImage: 'https://example.com/og.png',
      siteName: 'Example',
      body: 'embedded tweet text',
      filePath: 'files/abc.png',
      mimeType: 'image/png',
    });
  });

  it('does not pull metadata from a non-bookmark editItem', () => {
    // Defensive: parent shell normally hands in a same-type editItem, but
    // we still guard against type-cross contamination in the builder.
    const editItem = {
      id: 'item-1',
      type: 'note',
      title: 'Some note',
      body: 'body',
      createdAt: '2026-04-29T08:00:00.000Z',
    } as const;

    const result = buildBookmarkItem(ctx({ editItem }), {
      url: 'https://example.com',
      title: 'New',
      description: '',
    });

    expect((result.item as BookmarkItem).body).toBeUndefined();
    expect((result.item as BookmarkItem).filePath).toBeUndefined();
  });

  it('preserves collectionId when editing a bookmark filed in a collection', () => {
    const editItem: BookmarkItem = {
      id: 'item-1',
      type: 'bookmark',
      title: 'Old',
      url: 'https://example.com',
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildBookmarkItem(ctx({ id: 'item-1', editItem }), {
      url: 'https://example.com',
      title: 'New',
      description: '',
    });

    expect((result.item as BookmarkItem).collectionId).toBe('col-42');
  });
});

describe('edit preservation of type-agnostic fields', () => {
  it('editing keeps the schedule and posted-entry pointer', () => {
    const editItem: NoteItem = {
      id: 'item-1',
      type: 'note',
      title: 'Old',
      body: 'old',
      createdAt: '2026-04-01T00:00:00Z',
      collectionId: 'col-1',
      startsAt: '2026-05-01T09:00:00.000Z',
      endsAt: '2026-05-01T10:00:00.000Z',
      scheduleKind: 'event',
      eventUrl: 'https://cal.example.org/nick/personal/item-1%40inbox-rs.ics',
      eventEtag: '"e1"',
    };
    const result = buildNoteItem(ctx({ editItem }), {
      title: 'New title',
      body: 'new body',
      description: '',
    });
    expect(result.item).toMatchObject({
      title: 'New title',
      collectionId: 'col-1',
      startsAt: '2026-05-01T09:00:00.000Z',
      endsAt: '2026-05-01T10:00:00.000Z',
      scheduleKind: 'event',
      eventUrl: 'https://cal.example.org/nick/personal/item-1%40inbox-rs.ics',
      eventEtag: '"e1"',
    });
  });

  it('editing keeps a soft plan', () => {
    const editItem: NoteItem = {
      id: 'item-1',
      type: 'note',
      title: 'Old',
      body: 'old',
      createdAt: '2026-04-01T00:00:00Z',
      isTodo: true,
      planKind: 'week',
      planStart: '2026-11-09',
    };
    const result = buildNoteItem(ctx({ editItem }), {
      title: 'New title',
      body: 'new body',
      description: '',
    });
    expect(result.item).toMatchObject({
      title: 'New title',
      planKind: 'week',
      planStart: '2026-11-09',
    });
  });

  it('an edit keeps an imported event cancelled', () => {
    const editItem: NoteItem = {
      id: 'item-1',
      type: 'note',
      title: 'Standup',
      body: '',
      createdAt: '2026-04-01T00:00:00Z',
      startsAt: '2026-11-09T18:00:00.000Z',
      scheduleKind: 'event',
      cancelled: true,
    };
    const result = buildNoteItem(ctx({ editItem }), {
      title: 'Standup (moved)',
      body: '',
      description: '',
    });
    expect(result.item).toMatchObject({ cancelled: true });
  });

  it('unscheduled edits stay unscheduled', () => {
    const editItem: NoteItem = {
      id: 'item-1',
      type: 'note',
      title: 'Old',
      body: 'old',
      createdAt: '2026-04-01T00:00:00Z',
    };
    const result = buildNoteItem(ctx({ editItem }), {
      title: 'New',
      body: 'new',
      description: '',
    });
    expect(result.item.startsAt).toBeUndefined();
    expect(result.item.eventUrl).toBeUndefined();
  });
});

describe('buildNoteItem', () => {
  it('falls back to the first 50 chars of body, marked as cut, when title is empty', () => {
    const longBody = 'a'.repeat(80);
    const result = buildNoteItem(ctx(), {
      title: '',
      body: longBody,
      description: '',
    });

    expect(result.item.title).toBe(`${'a'.repeat(50)}…`);
    expect((result.item as { body: string }).body).toBe(longBody);
  });

  it('does not include later body lines in the fallback title', () => {
    const result = buildNoteItem(ctx(), {
      title: '',
      body: 'a short title\nand some more text about stuff',
      description: '',
    });

    expect(result.item.title).toBe('a short title');
  });

  it('keeps body verbatim and converts empty description to undefined', () => {
    const result = buildNoteItem(ctx(), {
      title: 'Title',
      body: 'Some body',
      description: '',
    });

    expect(result.item).toMatchObject({
      type: 'note',
      title: 'Title',
      body: 'Some body',
      description: undefined,
    });
  });

  it('preserves collectionId when editing a note filed in a collection', () => {
    // Regression: editing a note that lives in a collection must keep it
    // there. Previously the builder created a fresh item without
    // collectionId, so saving an edit silently moved the note back to the
    // Inbox.
    const editItem: NoteItem = {
      id: 'note-1',
      type: 'note',
      title: 'Old title',
      body: 'Old body',
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildNoteItem(ctx({ id: 'note-1', editItem }), {
      title: 'New title',
      body: 'New body',
      description: '',
    });

    expect((result.item as NoteItem).collectionId).toBe('col-42');
  });

  it('keeps a note in its board column when it is edited', () => {
    const editItem: NoteItem = {
      id: 'note-1',
      type: 'note',
      title: 'Old title',
      body: 'Old body',
      collectionId: 'movies',
      boardColumns: { watch: 'want' },
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildNoteItem(ctx({ id: 'note-1', editItem }), {
      title: 'New title',
      body: 'New body',
      description: '',
    });

    expect(result.item.boardColumns).toEqual({ watch: 'want' });
  });

  it("keeps a note's tags when it is edited", () => {
    const editItem: NoteItem = {
      id: 'note-1',
      type: 'note',
      title: 'Old title',
      body: 'Old body',
      tags: ['garden', 'weekend'],
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildNoteItem(ctx({ id: 'note-1', editItem }), {
      title: 'New title',
      body: 'New body',
      description: '',
    });

    expect(result.item.tags).toEqual(['garden', 'weekend']);
  });

  it('leaves collectionId undefined for a brand-new note (stays in Inbox)', () => {
    const result = buildNoteItem(ctx(), {
      title: 'Title',
      body: 'Some body',
      description: '',
    });

    expect((result.item as NoteItem).collectionId).toBeUndefined();
  });
});

describe('buildImageItem', () => {
  it('returns null when neither a file nor an editItem image is available', async () => {
    const result = await buildImageItem(ctx(), {
      title: '',
      description: '',
      file: null,
    });

    expect(result).toBeNull();
  });

  it('builds a fresh image with a new files/{id}.{ext} path', async () => {
    const file = new File(['hello'], 'photo.png', { type: 'image/png' });
    const result = await buildImageItem(ctx({ id: 'img-1' }), {
      title: '',
      description: '',
      file,
    });

    expect(result).not.toBeNull();
    expect(result?.fileData).toBeInstanceOf(ArrayBuffer);
    expect(result?.fileData?.byteLength).toBe(5);
    expect(result?.item).toMatchObject({
      type: 'image',
      title: 'photo.png',
      filePath: 'files/img-1.png',
      mimeType: 'image/png',
      description: undefined,
    });
  });

  it('reuses the existing filePath when replacing the bytes during edit', async () => {
    const editItem: ImageItem = {
      id: 'img-1',
      type: 'image',
      title: 'Old',
      filePath: 'files/img-1-original.png',
      mimeType: 'image/png',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const replacement = new File(['xyz'], 'replacement.jpg', {
      type: 'image/jpeg',
    });

    const result = await buildImageItem(ctx({ id: 'img-1', editItem }), {
      title: 'New title',
      description: '',
      file: replacement,
    });

    expect((result?.item as ImageItem).filePath).toBe(
      'files/img-1-original.png',
    );
    expect((result?.item as ImageItem).mimeType).toBe('image/jpeg');
    expect((result?.item as ImageItem).title).toBe('New title');
  });

  it('preserves collectionId when replacing the bytes of a filed image', async () => {
    const editItem: ImageItem = {
      id: 'img-1',
      type: 'image',
      title: 'Old',
      filePath: 'files/img-1.png',
      mimeType: 'image/png',
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const replacement = new File(['xyz'], 'replacement.jpg', {
      type: 'image/jpeg',
    });

    const result = await buildImageItem(ctx({ id: 'img-1', editItem }), {
      title: 'New title',
      description: '',
      file: replacement,
    });

    expect((result?.item as ImageItem).collectionId).toBe('col-42');
  });

  it('returns a metadata-only update when editing without replacing the file', async () => {
    const editItem: ImageItem = {
      id: 'img-1',
      type: 'image',
      title: 'Old',
      filePath: 'files/img-1.png',
      mimeType: 'image/png',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = await buildImageItem(ctx({ id: 'img-1', editItem }), {
      title: 'New',
      description: 'a new caption',
      file: null,
    });

    expect(result?.fileData).toBeUndefined();
    expect(result?.item).toMatchObject({
      filePath: 'files/img-1.png', // preserved
      title: 'New',
      description: 'a new caption',
    });
  });

  // In jsdom there's no createImageBitmap, so generateThumbnail resolves to
  // null — the same path a real replacement that can't be downscaled takes.
  it('flags the previous thumbnail for removal when a replacement yields no thumb', async () => {
    const editItem: ImageItem = {
      id: 'img-1',
      type: 'image',
      title: 'Old',
      filePath: 'files/img-1.png',
      mimeType: 'image/png',
      thumbPath: 'files/img-1.thumb.jpg',
      thumbMimeType: 'image/jpeg',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const replacement = new File(['xyz'], 'replacement.jpg', {
      type: 'image/jpeg',
    });

    const result = await buildImageItem(ctx({ id: 'img-1', editItem }), {
      title: '',
      description: '',
      file: replacement,
    });

    expect((result?.item as ImageItem).thumbPath).toBeUndefined();
    expect(result?.removePaths).toEqual(['files/img-1.thumb.jpg']);
  });

  it('does not flag removal when the edited image had no previous thumbnail', async () => {
    const editItem: ImageItem = {
      id: 'img-1',
      type: 'image',
      title: 'Old',
      filePath: 'files/img-1.png',
      mimeType: 'image/png',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const replacement = new File(['xyz'], 'replacement.jpg', {
      type: 'image/jpeg',
    });

    const result = await buildImageItem(ctx({ id: 'img-1', editItem }), {
      title: '',
      description: '',
      file: replacement,
    });

    expect(result?.removePaths).toBeUndefined();
  });
});

describe('buildAudioItem', () => {
  it('picks .webm extension for a webm-typed recording', async () => {
    const blob = new Blob(['audio'], { type: 'audio/webm; codecs=opus' });

    const result = await buildAudioItem(ctx({ id: 'rec-1' }), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: blob,
      recordingDuration: 12,
      transcript: '',
    });

    expect((result?.item as AudioItem).filePath).toBe('files/rec-1.webm');
    expect((result?.item as AudioItem).mimeType).toBe(
      'audio/webm; codecs=opus',
    );
    expect((result?.item as AudioItem).duration).toBe(12);
  });

  it('picks .mp4 extension when the blob is mp4-typed', async () => {
    const blob = new Blob(['audio'], { type: 'audio/mp4' });

    const result = await buildAudioItem(ctx({ id: 'rec-2' }), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: blob,
      recordingDuration: 0,
      transcript: '',
    });

    expect((result?.item as AudioItem).filePath).toBe('files/rec-2.mp4');
    // Zero duration means "didn't measure" — collapse to undefined so the
    // schema doesn't end up with a literal 0 second clip.
    expect((result?.item as AudioItem).duration).toBeUndefined();
  });

  it('falls back to .ogg extension for unknown blob types', async () => {
    const blob = new Blob(['audio'], { type: 'audio/something-weird' });

    const result = await buildAudioItem(ctx({ id: 'rec-3' }), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: blob,
      recordingDuration: 5,
      transcript: '',
    });

    expect((result?.item as AudioItem).filePath).toBe('files/rec-3.ogg');
  });

  it('uses transcript as title and body when both are empty', async () => {
    const blob = new Blob(['audio'], { type: 'audio/webm' });

    const result = await buildAudioItem(ctx({ id: 'rec-4' }), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: blob,
      recordingDuration: 0,
      transcript: 'Hello there general Kenobi',
      // transcript is the captured speech-to-text result; we want it to
      // surface as the default title without forcing the user to type one.
    });

    expect((result?.item as AudioItem).title).toBe(
      'Hello there general Kenobi',
    );
    expect((result?.item as AudioItem).body).toBe('Hello there general Kenobi');
    expect((result?.item as AudioItem).transcribed).toBe(true);
  });

  it('defaults title to "Audio" when no transcript or user input is available', async () => {
    const blob = new Blob(['audio'], { type: 'audio/webm' });

    const result = await buildAudioItem(ctx(), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: blob,
      recordingDuration: 0,
      transcript: '',
    });

    expect((result?.item as AudioItem).title).toBe('Audio');
    // No transcript text (failed or skipped offline) → not transcribed, so
    // the item view still offers the Transcribe button.
    expect((result?.item as AudioItem).transcribed).toBeUndefined();
  });

  it('uses uploaded file extension when no recording is present', async () => {
    const file = new File(['audio'], 'memo.m4a', { type: 'audio/mp4' });

    const result = await buildAudioItem(ctx({ id: 'rec-5' }), {
      title: 'My memo',
      body: '',
      description: '',
      file,
      recordedBlob: null,
      recordingDuration: 0,
      transcript: '',
    });

    expect((result?.item as AudioItem).filePath).toBe('files/rec-5.m4a');
    expect((result?.item as AudioItem).mimeType).toBe('audio/mp4');
  });

  it('returns null when neither recording, file, nor edit-target is set', async () => {
    const result = await buildAudioItem(ctx(), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: null,
      recordingDuration: 0,
      transcript: '',
    });

    expect(result).toBeNull();
  });

  it('returns metadata-only update on edit without re-uploading bytes', async () => {
    const editItem: AudioItem = {
      id: 'rec-6',
      type: 'audio',
      title: 'Old title',
      filePath: 'files/rec-6.webm',
      mimeType: 'audio/webm',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = await buildAudioItem(ctx({ id: 'rec-6', editItem }), {
      title: 'New title',
      body: 'New body',
      description: 'desc',
      file: null,
      recordedBlob: null,
      recordingDuration: 0,
      transcript: '',
    });

    expect(result?.fileData).toBeUndefined();
    expect(result?.item).toMatchObject({
      filePath: 'files/rec-6.webm',
      title: 'New title',
      body: 'New body',
      description: 'desc',
    });
  });

  it('preserves collectionId when re-recording a filed audio memo', async () => {
    const editItem: AudioItem = {
      id: 'rec-6',
      type: 'audio',
      title: 'Old',
      filePath: 'files/rec-6.webm',
      mimeType: 'audio/webm',
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const blob = new Blob(['audio'], { type: 'audio/webm' });

    const result = await buildAudioItem(ctx({ id: 'rec-6', editItem }), {
      title: '',
      body: '',
      description: '',
      file: null,
      recordedBlob: blob,
      recordingDuration: 3,
      transcript: '',
    });

    expect((result?.item as AudioItem).collectionId).toBe('col-42');
  });
});

describe('buildDocumentItem', () => {
  it('gives a typeless file an octet-stream mimeType so its bytes upload', async () => {
    const result = await buildDocumentItem(ctx({ id: 'doc-x' }), {
      title: '',
      description: '',
      file: new File(['bytes'], 'notes.bin', { type: '' }),
    });
    expect(result?.item).toMatchObject({
      type: 'document',
      mimeType: 'application/octet-stream',
    });
  });

  it('turns a calendar file into a scheduled note instead of a document', async () => {
    const ics =
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Standup\nDTSTART:20261110T090000Z\nDTEND:20261110T093000Z\nLOCATION:Room 1\nEND:VEVENT\nEND:VCALENDAR';
    const result = await buildDocumentItem(ctx({ id: 'cal-1' }), {
      title: '',
      description: '',
      file: new File([ics], 'invite.ics', { type: 'text/calendar' }),
    });
    expect(result?.fileData).toBeUndefined();
    expect(result?.item).toMatchObject({
      id: 'cal-1',
      type: 'note',
      title: 'Standup',
      body: '',
      location: 'Room 1',
      scheduleKind: 'event',
      startsAt: '2026-11-10T09:00:00.000Z',
      endsAt: '2026-11-10T09:30:00.000Z',
    });
  });

  it('keeps the invite description where the card and exports read it', async () => {
    const ics =
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Standup\nDTSTART:20261110T090000Z\nDTEND:20261110T090020Z\nDESCRIPTION:Bring notes\nURL:https://x.example/e\nEND:VEVENT\nEND:VCALENDAR';
    const result = await buildDocumentItem(ctx({ id: 'cal-3' }), {
      title: '',
      description: 'From Nick',
      file: new File([ics], 'invite.ics', { type: 'text/calendar' }),
    });
    expect(result?.item).toMatchObject({
      body: 'https://x.example/e',
      description: 'From Nick\n\nBring notes',
      // a 20-second span keeps its exact end
      endsAt: '2026-11-10T09:00:20.000Z',
    });
    expect(buildIcs(result!.item)?.text).toContain(
      'DESCRIPTION:From Nick\\n\\nBring notes',
    );
    expect(buildIcs(result!.item)?.text).toContain('URL:https://x.example/e');
  });

  it('notes an unrecognised time zone in the description', async () => {
    const ics =
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Sync\nDTSTART;TZID=Narnia Standard Time:20261110T090000\nDESCRIPTION:Agenda\nEND:VEVENT\nEND:VCALENDAR';
    const result = await buildDocumentItem(ctx({ id: 'cal-5' }), {
      title: '',
      description: '',
      file: new File([ics], 'invite.ics', { type: 'text/calendar' }),
    });
    expect(result?.item).toMatchObject({
      startsAt: new Date(2026, 10, 10, 9).toISOString(),
      description:
        "Agenda\n\nTime zone 'Narnia Standard Time' not recognised; shown in local time",
    });
  });

  it('imports a cancelled event as cancelled, title untouched', async () => {
    const ics =
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Standup\nDTSTART:20261110T090000Z\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR';
    const result = await buildDocumentItem(ctx({ id: 'cal-5' }), {
      title: '',
      description: '',
      file: new File([ics], 'invite.ics', { type: 'text/calendar' }),
    });
    expect(result?.item).toMatchObject({ title: 'Standup', cancelled: true });
  });

  it('imports a completed VTODO as a done task', async () => {
    const ics =
      'BEGIN:VCALENDAR\nBEGIN:VTODO\nSUMMARY:Slides\nDUE:20261112T170000Z\nSTATUS:COMPLETED\nCOMPLETED:20261110T080000Z\nEND:VTODO\nEND:VCALENDAR';
    const result = await buildDocumentItem(ctx({ id: 'cal-4' }), {
      title: '',
      description: '',
      file: new File([ics], 'todo.ics', { type: 'text/calendar' }),
    });
    expect(result?.item).toMatchObject({
      scheduleKind: 'task',
      completed: true,
      completedAt: '2026-11-10T08:00:00.000Z',
    });
  });

  it('stores an unparseable .ics as a plain document', async () => {
    const result = await buildDocumentItem(ctx({ id: 'cal-2' }), {
      title: '',
      description: '',
      file: new File(['not a calendar'], 'broken.ics', {
        type: 'text/calendar',
      }),
    });
    expect(result?.item).toMatchObject({
      type: 'document',
      fileName: 'broken.ics',
    });
  });

  it('returns null without a file or edit target', async () => {
    expect(
      await buildDocumentItem(ctx(), {
        title: '',
        description: '',
        file: null,
      }),
    ).toBeNull();
  });

  it('captures fileSize and fileName from the picked file', async () => {
    const file = new File(['hello'], 'report.pdf', {
      type: 'application/pdf',
    });

    const result = await buildDocumentItem(ctx({ id: 'doc-1' }), {
      title: '',
      description: '',
      file,
    });

    expect(result?.item).toMatchObject({
      type: 'document',
      filePath: 'files/doc-1.pdf',
      mimeType: 'application/pdf',
      fileSize: 5,
      fileName: 'report.pdf',
      title: 'report.pdf',
    });
  });

  it('reuses the existing filePath on replacement edit', async () => {
    const editItem: DocumentItem = {
      id: 'doc-1',
      type: 'document',
      title: 'Old',
      filePath: 'files/doc-1.pdf',
      mimeType: 'application/pdf',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const file = new File(['hi'], 'updated.pdf', {
      type: 'application/pdf',
    });

    const result = await buildDocumentItem(ctx({ id: 'doc-1', editItem }), {
      title: '',
      description: '',
      file,
    });

    expect((result?.item as DocumentItem).filePath).toBe('files/doc-1.pdf');
  });

  it('preserves collectionId when replacing a filed document', async () => {
    const editItem: DocumentItem = {
      id: 'doc-1',
      type: 'document',
      title: 'Old',
      filePath: 'files/doc-1.pdf',
      mimeType: 'application/pdf',
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const file = new File(['hi'], 'updated.pdf', { type: 'application/pdf' });

    const result = await buildDocumentItem(ctx({ id: 'doc-1', editItem }), {
      title: '',
      description: '',
      file,
    });

    expect((result?.item as DocumentItem).collectionId).toBe('col-42');
  });
});

describe('buildEmailItem', () => {
  it('falls back to "Untitled email" when subject is blank', () => {
    const result = buildEmailItem(ctx(), {
      title: '',
      body: 'Hello world',
      from: '',
      notes: '',
    });

    expect((result.item as EmailItem).title).toBe('Untitled email');
    expect((result.item as EmailItem).from).toBeUndefined();
    expect((result.item as EmailItem).notes).toBeUndefined();
    expect((result.item as EmailItem).messageUrl).toBeUndefined();
  });

  it('preserves messageUrl from edit target', () => {
    const editItem: EmailItem = {
      id: 'mail-1',
      type: 'email',
      title: 'Hello',
      body: 'orig',
      messageUrl: 'mid:abc@example.com',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildEmailItem(ctx({ id: 'mail-1', editItem }), {
      title: 'Hello',
      body: 'updated',
      from: 'sender@example.com',
      notes: '',
    });

    expect(result.item).toMatchObject({
      title: 'Hello',
      body: 'updated',
      from: 'sender@example.com',
      messageUrl: 'mid:abc@example.com',
    });
  });

  it('does not preserve messageUrl when crossing types', () => {
    const editItem = {
      id: 'note-1',
      type: 'note',
      title: 'Old note',
      body: 'note body',
      createdAt: '2026-04-29T08:00:00.000Z',
    } as const;

    const result = buildEmailItem(ctx({ editItem }), {
      title: 'New email',
      body: 'b',
      from: '',
      notes: '',
    });

    expect((result.item as EmailItem).messageUrl).toBeUndefined();
  });

  it('preserves collectionId when editing an email filed in a collection', () => {
    const editItem: EmailItem = {
      id: 'mail-1',
      type: 'email',
      title: 'Hello',
      body: 'orig',
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildEmailItem(ctx({ id: 'mail-1', editItem }), {
      title: 'Hello',
      body: 'updated',
      from: '',
      notes: '',
    });

    expect((result.item as EmailItem).collectionId).toBe('col-42');
  });
});

describe('buildTodoItem', () => {
  it('stamps completedAt on a fresh false→true completion', () => {
    const result = buildTodoItem(ctx({ id: 'todo-1' }), {
      title: 'Buy milk',
      body: '',
      description: '',
      completed: true,
    });

    expect((result.item as TodoItem).completed).toBe(true);
    expect((result.item as TodoItem).completedAt).toBe(FIXED_NOW);
    expect((result.item as TodoItem).isTodo).toBe(true);
  });

  it('preserves the historical completedAt when re-saving an already-completed todo', () => {
    const editItem: TodoItem = {
      id: 'todo-1',
      type: 'todo',
      title: 'Buy milk',
      completed: true,
      completedAt: '2025-12-01T00:00:00.000Z',
      isTodo: true,
      createdAt: '2025-11-30T00:00:00.000Z',
    };

    const result = buildTodoItem(ctx({ id: 'todo-1', editItem }), {
      title: 'Buy milk (and bread)',
      body: '',
      description: '',
      completed: true,
    });

    expect((result.item as TodoItem).completedAt).toBe(
      '2025-12-01T00:00:00.000Z',
    );
  });

  it('keeps the historical completedAt even when the user unchecks completed', () => {
    // Regression guard: a previous refactor draft cleared completedAt on
    // uncheck, which silently lost completion history. We intentionally
    // pass the old timestamp through so downstream UI can still surface
    // "previously completed at <time>" if it wants to.
    const editItem: TodoItem = {
      id: 'todo-1',
      type: 'todo',
      title: 'Buy milk',
      completed: true,
      completedAt: '2025-12-01T00:00:00.000Z',
      isTodo: true,
      createdAt: '2025-11-30T00:00:00.000Z',
    };

    const result = buildTodoItem(ctx({ id: 'todo-1', editItem }), {
      title: 'Buy milk',
      body: '',
      description: '',
      completed: false,
    });

    expect((result.item as TodoItem).completed).toBe(false);
    expect((result.item as TodoItem).completedAt).toBe(
      '2025-12-01T00:00:00.000Z',
    );
  });

  it('leaves completedAt undefined when neither the form nor the edit target had completion', () => {
    const result = buildTodoItem(ctx(), {
      title: 'New todo',
      body: '',
      description: '',
      completed: false,
    });

    expect((result.item as TodoItem).completed).toBe(false);
    expect((result.item as TodoItem).completedAt).toBeUndefined();
  });

  it('coerces empty body and description to undefined', () => {
    const result = buildTodoItem(ctx(), {
      title: 'Title',
      body: '',
      description: '',
      completed: false,
    });

    expect((result.item as TodoItem).body).toBeUndefined();
    expect((result.item as TodoItem).description).toBeUndefined();
  });

  it('preserves collectionId when editing a todo filed in a collection', () => {
    const editItem: TodoItem = {
      id: 'todo-1',
      type: 'todo',
      title: 'Buy milk',
      completed: false,
      isTodo: true,
      collectionId: 'col-42',
      createdAt: '2026-04-29T08:00:00.000Z',
    };

    const result = buildTodoItem(ctx({ id: 'todo-1', editItem }), {
      title: 'Buy milk and bread',
      body: '',
      description: '',
      completed: false,
    });

    expect((result.item as TodoItem).collectionId).toBe('col-42');
  });
});

describe('noteToImage', () => {
  it('keeps the note id, title, notes and placement on the new image', async () => {
    const note: NoteItem = {
      id: 'note-1',
      type: 'note',
      title: 'Bridge sketch',
      body: '# Notes\n\nA **long** write-up.',
      description: 'Field trip',
      collectionId: 'col-1',
      pinned: true,
      isTodo: true,
      startsAt: '2026-11-10T09:00:00.000Z',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const file = new File(['png'], 'bridge.png', { type: 'image/png' });

    const result = await noteToImage(note, file);

    expect(result?.fileData?.byteLength).toBe(3);
    expect(result?.item).toEqual({
      id: 'note-1',
      type: 'image',
      title: 'Bridge sketch',
      body: '# Notes\n\nA **long** write-up.',
      description: 'Field trip',
      filePath: 'files/note-1.png',
      mimeType: 'image/png',
      thumbPath: undefined,
      thumbMimeType: undefined,
      collectionId: 'col-1',
      pinned: true,
      isTodo: true,
      startsAt: '2026-11-10T09:00:00.000Z',
      createdAt: '2026-04-29T08:00:00.000Z',
    });
  });

  it('falls back to the file name for an untitled note', async () => {
    const note: NoteItem = {
      id: 'note-2',
      type: 'note',
      title: '',
      body: 'notes',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });

    const result = await noteToImage(note, file);

    expect(result?.item.title).toBe('photo.jpg');
  });
});

describe('noteImageFor', () => {
  it('keeps the picture and takes everything else from the newer note', async () => {
    const note: NoteItem = {
      id: 'note-3',
      type: 'note',
      title: 'Bridge sketch',
      body: 'first draft',
      createdAt: '2026-04-29T08:00:00.000Z',
    };
    const file = new File(['png'], 'bridge.png', { type: 'image/png' });
    const built = await noteToImage(note, file);

    // Tagged, pinned and retitled while the picture was being read.
    const newer: NoteItem = {
      ...note,
      title: 'Bridge sketch, final',
      tags: ['garden'],
      pinned: true,
      collectionId: 'col-1',
    };

    expect(noteImageFor(newer, built?.item as ImageItem)).toEqual({
      id: 'note-3',
      type: 'image',
      title: 'Bridge sketch, final',
      body: 'first draft',
      description: undefined,
      filePath: 'files/note-3.png',
      mimeType: 'image/png',
      thumbPath: undefined,
      thumbMimeType: undefined,
      collectionId: 'col-1',
      tags: ['garden'],
      pinned: true,
      createdAt: '2026-04-29T08:00:00.000Z',
    });
  });
});

describe('buildImageItem notes', () => {
  it('stores markdown notes with a new image', async () => {
    const file = new File(['x'], 'p.png', { type: 'image/png' });
    const result = await buildImageItem(ctx({ id: 'img-9' }), {
      title: '',
      description: '',
      file,
      body: '- one\n- two',
    });
    expect((result?.item as ImageItem).body).toBe('- one\n- two');
  });
});
