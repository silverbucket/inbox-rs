<script lang="ts">
  import { onMount } from 'svelte';
  import {
    captureImage,
    captureNote,
    captureSharedFile,
    type SharedLink,
    captureVoice,
    type CaptureMode,
    type CaptureRecord,
    clearConfig,
    type DeliveryStatus,
    finishConnectFromRedirect,
    flushQueue,
    formatDuration,
    getConfig,
    getHistory,
    loadKnownTags,
    pendingCount,
    removeRecord,
    startConnect,
  } from './store';
  import { bookmarkUrlFromText } from '../lib/capture-detect';
  import {
    consumeSharedFiles,
    discardSharedFiles,
    listSharedFiles,
    SHARE_CACHE,
    type SharedEntry,
  } from '../lib/share-target';
  import {
    type Accent,
    ACCENT_LABELS,
    ACCENT_SWATCHES,
    ACCENTS,
    applyTheme,
    initTheme,
    type Mode,
  } from './theme';
  import StagingBadge from '../components/StagingBadge.svelte';
  import TagSuggest from '../components/tags/TagSuggest.svelte';
  import type { TagCount } from '../lib/tags';

  // File Handling API ("Open with Inbox RS" on desktop Chromium).
  type LaunchQueue = {
    setConsumer: (
      consumer: (params: { files: FileSystemFileHandle[] }) => void,
    ) => void;
  };

  type BeforeInstallPromptEvent = Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  };

  let mode = $state<CaptureMode>('note');
  let captureText = $state('');
  // Set when the share sheet handed us a link: its title is kept apart from
  // the composer so the capture becomes a titled bookmark, not a note.
  let sharedLink = $state<SharedLink | null>(null);
  // `#words` typed in a one-line note become its tags, as in the main app.
  // Text that was shared, pasted or dropped in is content (a tweet has
  // hashtags of its own) and is saved as it reads. Emptying the field
  // starts over.
  let foreignText = $state(false);
  $effect(() => {
    if (!captureText) foreignText = false;
  });
  let textField = $state<HTMLTextAreaElement | null>(null);
  // The tags already in use, suggested while a `#word` is typed. Only a
  // note typed on one line is read for tags, so only then are they offered.
  let knownTags = $state<TagCount[]>([]);
  const suggestingTags = $derived(
    mode === 'note' && !foreignText && !/[\r\n]/.test(captureText.trim()),
  );
  let history = $state<CaptureRecord[]>([]);
  let status = $state('');
  let syncing = $state(false);
  let syncAgain = false;
  // Files a POST share stashed. The worker can't tell an OS share from a
  // cross-origin form post (Sec-Fetch-* never reaches it), so these wait
  // for a tap, like shared text does — nothing is saved on a stranger's
  // say-so. They stay in the cache until saved or discarded, so a reload or
  // a failed save keeps them.
  let sharedFiles = $state<SharedEntry[]>([]);

  let connectedAddress = $state('');
  let userAddress = $state('');

  let showHistory = $state(false);
  let showSettings = $state(false);

  // voice
  let recording = $state(false);
  let recordedBlob = $state<Blob | null>(null);
  let recordedUrl = $state<string | null>(null);
  let recordDuration = $state(0);
  let recordError = $state('');
  let mediaRecorder: MediaRecorder | null = null;
  let recordTimer: ReturnType<typeof setInterval> | null = null;

  // image
  let selectedFile = $state<File | null>(null);
  let imageUrl = $state<string | null>(null);

  // theme + install
  let accent = $state<Accent>('indigo');
  let themeMode = $state<Mode>('system');
  let installPrompt = $state<BeforeInstallPromptEvent | null>(null);
  let isIos = $state(false);

  const pending = $derived(pendingCount(history));
  const canSend = $derived(
    mode === 'note'
      ? captureText.trim() !== ''
      : mode === 'voice'
        ? recordedBlob !== null
        : selectedFile !== null,
  );

  onMount(() => {
    const theme = initTheme();
    accent = theme.accent;
    themeMode = theme.mode;

    const config = finishConnectFromRedirect() ?? getConfig();
    connectedAddress = config?.userAddress ?? '';
    userAddress = connectedAddress;
    history = getHistory();
    isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    status = idleStatus();
    void loadKnownTags((tags) => (knownTags = tags), config);
    // Files from a POST share (stashed by the service worker) are offered
    // for saving; existing captures sync regardless, and a pickup failure
    // must outlive that sync's status line.
    void receiveSharedFiles().then(async (ok) => {
      await syncNow();
      if (!ok) status = 'Could not read the shared file';
    });
    const launchQueue = (window as Window & { launchQueue?: LaunchQueue })
      .launchQueue;
    launchQueue?.setConsumer(({ files }) => {
      void (async () => {
        for (const handle of files) {
          await captureSharedFile(await handle.getFile());
        }
        if (files.length > 0) afterFilesCaptured();
        await syncNow();
      })().catch(reportFileError);
    });

    // Web Share Target: the OS share sheet lands here as
    // /capture/?title=…&text=…&url=…. Prefill the note composer and scrub the
    // params from the address bar so a reload doesn't re-prefill. These keys
    // never collide with the OAuth callback (access_token/error), which
    // finishConnectFromRedirect has already consumed above.
    const shareParams = new URLSearchParams(window.location.search);
    // A shared link usually arrives as `url` (some apps put it in `text`
    // instead). Prefill only the URL so it captures as a bookmark; the
    // title rides along separately. Anything else is prefilled verbatim.
    const sharedUrl =
      bookmarkUrlFromText((shareParams.get('url') ?? '').trim()) ??
      bookmarkUrlFromText((shareParams.get('text') ?? '').trim());
    const sharedParts = sharedUrl
      ? [sharedUrl]
      : [
          shareParams.get('title'),
          shareParams.get('text'),
          shareParams.get('url'),
        ].filter((part): part is string => !!part?.trim());
    if (sharedParts.length > 0) {
      mode = 'note';
      if (sharedUrl) {
        sharedLink = { url: sharedUrl, title: shareParams.get('title') ?? '' };
      }
      captureText = captureText
        ? `${captureText}\n${sharedParts.join('\n')}`
        : sharedParts.join('\n');
      foreignText = true;
      window.history.replaceState(null, '', window.location.pathname);
      requestAnimationFrame(() => textField?.focus());
    }

    // Drive the app height from the *visual* viewport so the layout shrinks when
    // the on-screen keyboard opens, keeping the Send button above it. The layout
    // viewport (100%/100vh) ignores the keyboard, which otherwise hides Send.
    const vv = window.visualViewport;
    const applyViewportHeight = () => {
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--app-height', `${h}px`);
    };
    applyViewportHeight();
    vv?.addEventListener('resize', applyViewportHeight);
    vv?.addEventListener('scroll', applyViewportHeight);

    const onOnline = () => void syncNow();
    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      installPrompt = event as BeforeInstallPromptEvent;
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    return () => {
      // Release the mic if we unmount mid-recording.
      if (recording && mediaRecorder) {
        for (const track of mediaRecorder.stream.getTracks()) track.stop();
      }
      vv?.removeEventListener('resize', applyViewportHeight);
      vv?.removeEventListener('scroll', applyViewportHeight);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeinstallprompt', onInstallPrompt);
      if (recordTimer) clearInterval(recordTimer);
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  });

  async function shareCache(): Promise<Cache | null> {
    if (!('caches' in window) || !(await caches.has(SHARE_CACHE))) return null;
    return caches.open(SHARE_CACHE);
  }

  async function receiveSharedFiles(): Promise<boolean> {
    try {
      const cache = await shareCache();
      sharedFiles = cache ? await listSharedFiles(cache) : [];
      return true;
    } catch (error) {
      console.error('Could not read the shared file', error);
      return false;
    }
  }

  // Both act only on what the banner showed; a file stashed since waits
  // for its own confirmation.
  async function saveSharedFiles() {
    const keys = sharedFiles.map((e) => e.key);
    try {
      const cache = await shareCache();
      if (cache) await consumeSharedFiles(cache, captureSharedFile, keys);
      afterFilesCaptured();
      await syncNow();
    } catch (error) {
      reportFileError(error);
    }
    // Whatever is still stashed (nothing, the failed file and those after
    // it, or new arrivals) is what the banner should offer.
    await receiveSharedFiles();
  }

  async function discardShared() {
    const keys = sharedFiles.map((e) => e.key);
    const cache = await shareCache();
    if (cache) await discardSharedFiles(cache, keys);
    await receiveSharedFiles();
  }

  function afterFilesCaptured() {
    history = getHistory();
    status = navigator.onLine ? 'Saved ✓' : 'Saved offline';
  }

  function reportFileError(error: unknown) {
    console.error('Could not capture the shared file', error);
    status = 'Could not save the shared file';
  }

  function idleStatus(): string {
    if (!connectedAddress) return 'Not connected';
    const p = pendingCount();
    return p ? `${p} waiting to sync` : 'Ready';
  }

  async function send() {
    if (!canSend) return;
    let tagged = '';
    if (mode === 'note') {
      const record = captureNote(captureText, sharedLink ?? undefined, {
        readTags: !foreignText,
      });
      tagged = (record.item.tags ?? []).map((tag) => ` #${tag}`).join('');
      sharedLink = null;
      // Refocus synchronously (still within the tap gesture) so the keyboard
      // stays up for rapid write → send → write entry.
      textField?.focus();
    } else if (mode === 'voice' && recordedBlob) {
      await captureVoice(recordedBlob, recordDuration, captureText);
      clearVoice();
    } else if (mode === 'image' && selectedFile) {
      await captureImage(selectedFile, captureText);
      clearImage();
    }
    captureText = '';
    history = getHistory();
    status = `${navigator.onLine ? 'Saved ✓' : 'Saved offline'}${tagged}`;
    await syncNow();
  }

  async function syncNow() {
    if (syncing) {
      // A capture queued mid-flush isn't in that batch; go again after it.
      syncAgain = true;
      return;
    }
    const config = getConfig();
    if (!config?.href || !config.token) {
      history = getHistory();
      status = pending ? 'Saved · connect to sync' : idleStatus();
      return;
    }
    syncing = true;
    try {
      history = await flushQueue(config);
      connectedAddress = config.userAddress;
      const p = pendingCount(history);
      status = p ? `${p} waiting to sync` : 'All synced ✓';
    } catch (error) {
      history = getHistory();
      status = error instanceof Error ? error.message : 'Sync failed';
    } finally {
      syncing = false;
    }
    if (syncAgain) {
      syncAgain = false;
      await syncNow();
    }
  }

  // --- voice ---
  async function startRecording() {
    recordError = '';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      mediaRecorder.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        const mimeType = mediaRecorder?.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mimeType });
        recordedBlob = blob;
        if (recordedUrl) URL.revokeObjectURL(recordedUrl);
        recordedUrl = URL.createObjectURL(blob);
      };
      mediaRecorder.start();
      recording = true;
      recordDuration = 0;
      recordTimer = setInterval(() => {
        recordDuration += 1;
      }, 1000);
    } catch {
      recordError = 'Microphone unavailable';
    }
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    recording = false;
    if (recordTimer) {
      clearInterval(recordTimer);
      recordTimer = null;
    }
  }

  function clearVoice() {
    recordedBlob = null;
    recordDuration = 0;
    if (recordedUrl) {
      URL.revokeObjectURL(recordedUrl);
      recordedUrl = null;
    }
  }

  // --- image ---
  function onFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    if (!file) return;
    selectedFile = file;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = URL.createObjectURL(file);
  }
  function clearImage() {
    selectedFile = null;
    if (imageUrl) {
      URL.revokeObjectURL(imageUrl);
      imageUrl = null;
    }
  }

  // --- connection ---
  async function connect() {
    const address = userAddress.trim();
    if (!address) return;
    status = 'Opening remoteStorage login…';
    try {
      await startConnect(address);
    } catch (error) {
      status = error instanceof Error ? error.message : 'Could not connect';
    }
  }
  function disconnect() {
    clearConfig();
    knownTags = [];
    connectedAddress = '';
    status = 'Disconnected';
  }

  // --- theme ---
  function setAccent(value: Accent) {
    accent = value;
    applyTheme(accent, themeMode);
  }
  function setMode(value: Mode) {
    themeMode = value;
    applyTheme(accent, value);
  }

  // --- history ---
  async function remove(id: string) {
    history = await removeRecord(id);
    status = idleStatus();
  }

  async function install() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
  }

  // biome-ignore lint/correctness/noUnusedVariables: used as a Svelte action (use:autofocus)
  function autofocus(node: HTMLTextAreaElement) {
    node.focus();
  }

  function onNoteKey(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void send();
    }
  }

  async function pasteFromClipboard() {
    try {
      const pasted = await navigator.clipboard.readText();
      if (!pasted) {
        status = 'Clipboard is empty';
        return;
      }
      captureText = appendText(captureText, pasted);
      foreignText = true;
      textField?.focus();
      status = 'Pasted ✓';
    } catch {
      status = 'Clipboard access was denied';
    }
  }

  function appendText(current: string, pasted: string): string {
    return current ? `${current}\n${pasted}` : pasted;
  }

  const STATUS_LABEL: Record<DeliveryStatus, string> = {
    queued: 'Queued',
    sending: 'Sending…',
    synced: 'Sent',
    failed: 'Failed',
  };
  function recordTime(iso: string): string {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  }
</script>

<StagingBadge />

<main class="screen">
  <header class="topbar">
    <div class="brand">
      <span class="name">Quick Capture</span>
      <span class="status" aria-live="polite">{status}</span>
    </div>
    <div class="top-actions">
      <button
        class="icon-btn"
        type="button"
        onclick={() => (showSettings = true)}
        aria-label="Settings"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <title>Settings</title>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.2a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 4.6 15H4.5a2 2 0 1 1 0-4h.2a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 11 4.6V4.5a2 2 0 1 1 4 0v.2a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.6 1.6 0 0 0 21 11h.1a2 2 0 1 1 0 4h-.2a1.6 1.6 0 0 0-1.5.9Z" />
        </svg>
      </button>
      <button
        class="icon-btn"
        type="button"
        onclick={() => (showHistory = true)}
        aria-label="History and delivery status"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <title>History</title>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        {#if pending > 0}<span class="badge">{pending}</span>{/if}
      </button>
    </div>
  </header>

  {#if sharedFiles.length > 0}
    <div class="share-banner" role="status">
      <span>
        {sharedFiles.length === 1
          ? sharedFiles[0].file.name
          : `${sharedFiles.length} shared files`}
      </span>
      <button class="ghost small" type="button" onclick={saveSharedFiles}>Save to inbox</button>
      <button class="ghost small" type="button" onclick={discardShared}>Discard</button>
    </div>
  {/if}

  <div class="modes" role="group" aria-label="Capture mode">
    <button class="seg" type="button" aria-pressed={mode === 'note'} onclick={() => (mode = 'note')}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <title>Note</title>
        <path d="M4 6h16M4 12h16M4 18h10" />
      </svg>
      Note
    </button>
    <button class="seg" type="button" aria-pressed={mode === 'voice'} onclick={() => (mode = 'voice')}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <title>Voice</title>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
      Voice
    </button>
    <button class="seg" type="button" aria-pressed={mode === 'image'} onclick={() => (mode = 'image')}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <title>Image</title>
        <rect x="3" y="5" width="18" height="14" rx="3" />
        <circle cx="9" cy="11" r="2" />
        <path d="M3 17l5-4 4 3 3-2 6 5" />
      </svg>
      Image
    </button>
  </div>

  <section class="surface">
    {#if mode === 'voice'}
      <div class="pad">
        {#if recording}
          <button class="record recording" type="button" onclick={stopRecording} aria-label="Stop recording">
            <span class="rec-dot"></span>
          </button>
          <p class="pad-line big">{formatDuration(recordDuration)}</p>
          <p class="pad-line">Recording… tap to stop</p>
        {:else if recordedBlob}
          <p class="pad-line big">Voice memo · {formatDuration(recordDuration)}</p>
          {#if recordedUrl}
            <!-- svelte-ignore a11y_media_has_caption -->
            <!-- biome-ignore lint/a11y/useMediaCaption: user's own voice memo preview, no caption track exists -->
            <audio class="preview-audio" controls src={recordedUrl}></audio>
          {/if}
          <button class="ghost" type="button" onclick={() => { clearVoice(); startRecording(); }}>
            Re-record
          </button>
        {:else}
          <button class="record" type="button" onclick={startRecording} aria-label="Start recording">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <title>Record</title>
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>
          <p class="pad-line">Tap to record</p>
          {#if recordError}<p class="pad-line error">{recordError}</p>{/if}
        {/if}
      </div>
    {:else if mode === 'image'}
      <!--
        A <label> opening a visually-hidden (not display:none) input is the only
        approach that reliably triggers the native picker in every browser —
        Safari/iOS refuse a programmatic .click() on a hidden file input.
      -->
      <input
        id="capture-image-file"
        class="visually-hidden"
        type="file"
        accept="image/*"
        onchange={onFile}
      />
      <div class="pad">
        {#if imageUrl}
          <img class="preview-image" src={imageUrl} alt="Selected" />
          <label class="ghost" for="capture-image-file">Choose another</label>
        {:else}
          <label class="record" for="capture-image-file" aria-label="Choose a photo">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <title>Photo</title>
              <rect x="3" y="5" width="18" height="14" rx="3" />
              <circle cx="9" cy="11" r="2" />
              <path d="M3 17l5-4 4 3 3-2 6 5" />
            </svg>
          </label>
          <p class="pad-line">Take or choose a photo</p>
        {/if}
      </div>
    {/if}

    <div class:text-composer={mode === 'note'} class:attachment-composer={mode !== 'note'}>
      <textarea
        class:field={mode === 'note'}
        class:attachment-field={mode !== 'note'}
        bind:this={textField}
        bind:value={captureText}
        use:autofocus
        onkeydown={onNoteKey}
        onpaste={() => (foreignText = true)}
        oninput={(e) => {
          if (e instanceof InputEvent && e.inputType === 'insertFromDrop') foreignText = true;
        }}
        placeholder={mode === 'note' ? 'Jot it down…' : 'Add some text…'}
        aria-label="Capture text"
      ></textarea>
      <button class="paste" type="button" onclick={pasteFromClipboard}>Paste</button>
    </div>
    <div class="tag-offers">
      <TagSuggest
        inline
        input={textField ?? undefined}
        bind:value={captureText}
        known={knownTags}
        enabled={suggestingTags}
      />
    </div>

    <button class="send" type="button" onclick={send} disabled={!canSend}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <title>Send</title>
        <path d="M5 12h13M13 6l6 6-6 6" />
      </svg>
      Send to inbox
    </button>
  </section>
</main>

{#if showHistory}
  <div class="sheet" role="dialog" aria-label="History">
    <header class="sheet-head">
      <h2>History</h2>
      <div class="sheet-head-actions">
        <button class="ghost small" type="button" onclick={syncNow} disabled={syncing || !connectedAddress}>
          {syncing ? 'Syncing…' : 'Sync now'}
        </button>
        <button class="icon-btn" type="button" onclick={() => (showHistory = false)} aria-label="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><title>Close</title><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
    </header>
    {#if history.length === 0}
      <p class="empty">Nothing captured yet.</p>
    {:else}
      <ul class="rec-list">
        {#each history as rec (rec.id)}
          <li class="rec rec-{rec.status}">
            <span class="rec-mode">{rec.mode === 'note' ? 'Note' : rec.mode === 'voice' ? 'Voice' : rec.mode === 'file' ? 'File' : 'Image'}</span>
            <div class="rec-main">
              <p class="rec-preview">{rec.preview}</p>
              <p class="rec-meta">
                {recordTime(rec.createdAt)} · <span class="chip chip-{rec.status}">{STATUS_LABEL[rec.status]}</span>
                {#if rec.lastError}<span class="rec-err"> — {rec.lastError}</span>{/if}
              </p>
            </div>
            <button class="icon-btn tiny" type="button" onclick={() => remove(rec.id)} aria-label="Remove">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><title>Remove</title><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13" /></svg>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

{#if showSettings}
  <div class="sheet" role="dialog" aria-label="Settings">
    <header class="sheet-head">
      <h2>Settings</h2>
      <button class="icon-btn" type="button" onclick={() => (showSettings = false)} aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><title>Close</title><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </header>

    <section class="settings-block">
      <h3>remoteStorage</h3>
      {#if connectedAddress}
        <p class="connected">Connected as <strong>{connectedAddress}</strong></p>
        <button class="ghost" type="button" onclick={disconnect}>Disconnect</button>
      {:else}
        <form class="connect-form" onsubmit={(e) => { e.preventDefault(); void connect(); }}>
          <input bind:value={userAddress} type="text" placeholder="user@storage.example" aria-label="remoteStorage address" />
          <button class="ghost" type="submit" disabled={!userAddress.trim()}>Connect storage</button>
        </form>
      {/if}
    </section>

    <section class="settings-block">
      <h3>Theme</h3>
      <div class="swatches" role="group" aria-label="Accent colour">
        {#each ACCENTS as a (a)}
          <button
            class="swatch"
            class:active={accent === a}
            type="button"
            style="--sw: {ACCENT_SWATCHES[a]}"
            onclick={() => setAccent(a)}
            aria-label={ACCENT_LABELS[a]}
            aria-pressed={accent === a}
          ></button>
        {/each}
      </div>
      <div class="mode-toggle" role="group" aria-label="Light or dark">
        <button class="mode" class:active={themeMode === 'light'} type="button" onclick={() => setMode('light')}>Light</button>
        <button class="mode" class:active={themeMode === 'dark'} type="button" onclick={() => setMode('dark')}>Dark</button>
        <button class="mode" class:active={themeMode === 'system'} type="button" onclick={() => setMode('system')}>System</button>
      </div>
    </section>

    <section class="settings-block">
      <h3>Install</h3>
      {#if installPrompt}
        <button class="ghost" type="button" onclick={install}>Add to home screen</button>
      {:else if isIos}
        <p class="hint">Use Share, then Add to Home Screen.</p>
      {:else}
        <p class="hint">Use your browser's install option if available.</p>
      {/if}
    </section>
  </div>
{/if}

<style>
  .screen {
    height: var(--app-height, 100%);
    width: min(100%, 30rem);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    padding: max(1.5rem, env(safe-area-inset-top)) 1.25rem
      max(1.5rem, env(safe-area-inset-bottom));
    gap: 1.25rem;
  }

  .topbar {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
  }
  .brand {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .name {
    font-size: 1.05rem;
    font-weight: 800;
  }
  .status {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--ink-faint);
  }
  .top-actions {
    display: flex;
    gap: 0.5rem;
  }

  .icon-btn {
    position: relative;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 0.9rem;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink-soft);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .icon-btn svg {
    width: 1.4rem;
    height: 1.4rem;
  }
  .icon-btn.tiny {
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 0.7rem;
  }
  .icon-btn:focus-visible {
    outline: 3px solid var(--accent-text);
    outline-offset: 2px;
  }
  .badge {
    position: absolute;
    top: -0.4rem;
    right: -0.4rem;
    min-width: 1.25rem;
    height: 1.25rem;
    padding: 0 0.3rem;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    border: 2px solid var(--bg);
    font-size: 0.7rem;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .share-banner {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.6rem 0.9rem;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
  }
  .share-banner span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .modes {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 0.5rem;
    background: var(--seg);
    border: 1px solid var(--line);
    border-radius: 1.25rem;
    padding: 0.5rem;
  }
  .seg {
    min-height: 4.25rem;
    border-radius: 0.9rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    color: var(--ink-soft);
    font-size: 0.9rem;
    font-weight: 700;
  }
  .seg svg {
    width: 1.4rem;
    height: 1.4rem;
  }
  .seg:focus-visible {
    outline: 3px solid var(--accent-text);
    outline-offset: 2px;
  }
  .seg[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: 0 4px 12px var(--accent-shadow);
  }

  .surface {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .field {
    flex: 1;
    width: 100%;
    border: 2px solid var(--line);
    border-radius: 1.5rem;
    background: var(--surface);
    padding: 1.25rem;
    font-size: 1.3rem;
    font-weight: 500;
    line-height: 1.45;
    resize: none;
    min-height: 0;
  }
  .text-composer {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .text-composer .field {
    padding-bottom: 4.5rem;
  }
  .paste {
    position: absolute;
    right: 1rem;
    bottom: 1rem;
    min-height: 2.75rem;
    padding: 0 1rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--seg);
    color: var(--ink);
    font-weight: 750;
  }
  .paste:focus-visible {
    outline: 3px solid var(--accent-text);
    outline-offset: 2px;
  }
  .field::placeholder {
    color: var(--ink-faint);
  }
  .field:focus,
  .field:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 4px var(--accent-tint);
  }

  .pad {
    flex: 1;
    border: 2px solid var(--line);
    border-radius: 1.5rem;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    padding: 1.5rem;
    min-height: 0;
  }
  /* The shared suggestion row, in this app's colours. */
  .tag-offers {
    --border: var(--line);
    --text-muted: var(--ink-faint);
    color: var(--ink-soft);
  }
  .tag-offers :global(.suggest.inline) {
    padding-inline: 0;
    border-top: none;
  }
  .attachment-composer {
    position: relative;
    width: 100%;
    flex: none;
  }
  .attachment-field {
    display: block;
    width: 100%;
    min-height: 6.5rem;
    padding: 0.9rem 5.5rem 0.9rem 1rem;
    border: 1px solid var(--line);
    border-radius: 1rem;
    background: var(--bg);
    font-size: 1rem;
    line-height: 1.4;
    resize: none;
  }
  .attachment-field:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-tint);
  }
  .pad-line {
    color: var(--ink-soft);
    font-weight: 600;
  }
  .pad-line.big {
    font-size: 1.4rem;
    font-weight: 800;
    color: var(--ink);
  }
  .pad-line.error {
    color: var(--danger-text);
  }
  .record {
    width: 6rem;
    height: 6rem;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 8px 20px var(--accent-shadow);
    cursor: pointer;
  }
  .record svg {
    width: 2.4rem;
    height: 2.4rem;
  }
  .record:focus-visible {
    outline: 3px solid var(--accent-text);
    outline-offset: 3px;
  }
  .record.recording {
    background: #b3402f;
  }
  .rec-dot {
    width: 2rem;
    height: 2rem;
    border-radius: 0.4rem;
    background: var(--on-accent);
  }
  .preview-image {
    max-width: 100%;
    max-height: 60%;
    border-radius: 1rem;
    object-fit: contain;
  }
  .preview-audio {
    width: 100%;
  }

  .send {
    margin-top: 1.1rem;
    min-height: 4rem;
    border-radius: 1.25rem;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 1.25rem;
    font-weight: 800;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    box-shadow: 0 8px 20px var(--accent-shadow);
  }
  .send svg {
    width: 1.4rem;
    height: 1.4rem;
  }
  .send:active {
    background: var(--accent-deep);
  }
  .send:disabled {
    opacity: 0.45;
    box-shadow: none;
  }
  .send:focus-visible {
    outline: 3px solid var(--ink);
    outline-offset: 3px;
  }

  .ghost {
    min-height: 2.9rem;
    padding: 0 1.1rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .ghost.small {
    min-height: 2.4rem;
    font-size: 0.85rem;
  }
  .ghost:disabled {
    opacity: 0.5;
  }

  /* Sheets */
  .sheet {
    position: fixed;
    inset: 0;
    background: var(--bg);
    padding: max(1.5rem, env(safe-area-inset-top)) 1.25rem
      max(1.5rem, env(safe-area-inset-bottom));
    width: min(100%, 30rem);
    margin: 0 auto;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }
  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .sheet-head-actions {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .sheet h2 {
    font-size: 1.4rem;
  }
  .empty {
    color: var(--ink-faint);
    padding: 2rem 0;
    text-align: center;
  }

  .rec-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .rec {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 0.85rem;
    border: 1px solid var(--line);
    border-radius: 1rem;
    background: var(--surface);
  }
  .rec-mode {
    font-size: 0.7rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ink-faint);
    width: 3rem;
    flex: none;
  }
  .rec-main {
    flex: 1;
    min-width: 0;
  }
  .rec-preview {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rec-meta {
    font-size: 0.8rem;
    color: var(--ink-faint);
    margin-top: 2px;
  }
  .rec-err {
    color: var(--danger-text);
  }
  .chip {
    font-weight: 700;
  }
  .chip-synced {
    color: var(--accent-text);
  }
  .chip-failed {
    color: var(--danger-text);
  }

  .settings-block {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .settings-block h3 {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--ink-faint);
  }
  .connected {
    color: var(--ink-soft);
  }
  .connect-form {
    display: flex;
    gap: 0.5rem;
  }
  .connect-form input {
    flex: 1;
    min-height: 2.9rem;
    padding: 0 0.85rem;
    border-radius: 0.9rem;
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .connect-form input:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-tint);
  }
  .swatches {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 0.6rem;
  }
  .swatch {
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--sw);
    border: 2px solid var(--line);
  }
  .swatch.active {
    border-color: var(--ink);
    box-shadow: 0 0 0 3px var(--accent-tint);
  }
  .mode-toggle {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 0.5rem;
    background: var(--seg);
    border-radius: 0.9rem;
    padding: 0.35rem;
  }
  .mode {
    min-height: 2.6rem;
    border-radius: 0.6rem;
    color: var(--ink-soft);
    font-weight: 700;
  }
  .mode.active {
    background: var(--accent);
    color: var(--on-accent);
  }
  .hint {
    color: var(--ink-faint);
  }
</style>
