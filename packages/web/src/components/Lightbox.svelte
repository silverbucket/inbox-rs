<script lang="ts">
  import { portal } from '../lib/actions';
  import rs, { type RSWithModules } from '../lib/rs';
  import { getSharedUrl, saveSharedUrl, verifySharedUrl } from '../lib/shared-state';

  let { src, alt = '', onclose, filePath, mimeType, filename }: {
    src: string;
    alt?: string;
    onclose: () => void;
    filePath?: string;
    mimeType?: string;
    filename?: string;
  } = $props();

  /** Build a safe share filename from a short random id, preserving extension. */
  function safeShareName(ext: string): string {
    const uid = Math.random().toString(36).slice(2, 8);
    return uid + (ext.startsWith('.') ? ext : `.${ext}`);
  }

  function mimeToExt(mime: string): string {
    const map: Record<string, string> = {
      'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
      'image/webp': '.webp', 'image/avif': '.avif', 'image/svg+xml': '.svg',
    };
    return map[mime] || '.jpg';
  }

  function stableKey(): string {
    if (filePath) return filePath;
    try { const u = new URL(src); return u.origin + u.pathname; }
    catch { return src; }
  }

  const existingUrl = $derived(getSharedUrl(stableKey()));
  let shareState = $state<'idle' | 'sharing' | 'done' | 'error'>('idle');
  let publicUrl = $state('');
  let verified = $state(false);

  $effect(() => {
    if (existingUrl && shareState === 'idle' && !verified) {
      publicUrl = existingUrl;
      shareState = 'done';
      verified = true;
      verifySharedUrl(stableKey()).then((live) => {
        if (!live && shareState === 'done') {
          publicUrl = '';
          shareState = 'idle';
        }
      });
    }
  });
  let copied = $state(false);

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') onclose();
  }

  // ── Zoom ────────────────────────────────────────────────────────────────
  // The page itself no longer pinch-zooms (global.css), so the lightbox does
  // it for the image: pinch to scale around the fingers, drag to pan while
  // zoomed, double-tap to toggle. Pointer events cover touch, pen and mouse.
  const MAX_SCALE = 5;
  const DOUBLE_TAP_SCALE = 2.5;
  const DOUBLE_TAP_MS = 300;
  const TAP_SLOP = 10;

  let imgEl = $state<HTMLImageElement>();
  let scale = $state(1);
  let tx = $state(0);
  let ty = $state(0);
  /** True while fingers are down, so the transform tracks them unanimated. */
  let gesturing = $state(false);

  const pointers = new Map<number, { x: number; y: number }>();
  let lastMid: { x: number; y: number } | null = null;
  let lastDist = 0;
  let moved = false;
  let downAt = { x: 0, y: 0 };
  /** Set by a pan/pinch so the click that ends it doesn't close the lightbox. */
  let suppressClick = false;
  let lastTap: { t: number; x: number; y: number } | null = null;

  /** Keep the zoomed image covering the viewport rather than drifting off it. */
  function clampOffset(s: number, x: number, y: number): [number, number] {
    if (!imgEl) return [0, 0];
    const maxX = Math.max(0, (imgEl.offsetWidth * s - window.innerWidth) / 2);
    const maxY = Math.max(0, (imgEl.offsetHeight * s - window.innerHeight) / 2);
    return [Math.min(maxX, Math.max(-maxX, x)), Math.min(maxY, Math.max(-maxY, y))];
  }

  /**
   * Scale to `next`, keeping the image point that was under `from` under `to`
   * (the same point for a double-tap; the moving finger midpoint for a pinch).
   */
  function zoomTo(next: number, from: { x: number; y: number }, to = from) {
    if (!imgEl) return;
    const s = Math.min(MAX_SCALE, Math.max(1, next));
    const r = imgEl.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const k = s / scale;
    [tx, ty] = clampOffset(s, tx + (to.x - cx) - (from.x - cx) * k, ty + (to.y - cy) - (from.y - cy) * k);
    scale = s;
  }

  function midpoint() {
    const [a, b] = [...pointers.values()];
    return {
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      dist: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  function isControl(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest('.lightbox-toolbar, .lightbox-close');
  }

  function onPointerDown(e: PointerEvent) {
    if (isControl(e.target) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (pointers.size === 0) {
      moved = false;
      suppressClick = false;
      downAt = { x: e.clientX, y: e.clientY };
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const m = midpoint();
      lastMid = m.mid;
      lastDist = m.dist;
      moved = true;
      suppressClick = true;
    }
    gesturing = true;
  }

  function onPointerMove(e: PointerEvent) {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const point = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, point);

    if (pointers.size >= 2) {
      const m = midpoint();
      if (lastMid && lastDist > 0) zoomTo(scale * (m.dist / lastDist), lastMid, m.mid);
      lastMid = m.mid;
      lastDist = m.dist;
      return;
    }

    // Only a zoomed image pans, and only once the finger leaves the tap slop
    // (so a slightly wobbly double-tap still zooms back out).
    if (scale <= 1) return;
    if (!moved) {
      if (Math.hypot(point.x - downAt.x, point.y - downAt.y) < TAP_SLOP) return;
      // Capture so the drag survives leaving the image.
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      moved = true;
      suppressClick = true;
    }
    [tx, ty] = clampOffset(scale, tx + point.x - prev.x, ty + point.y - prev.y);
  }

  function onPointerUp(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    lastMid = null;
    lastDist = 0;
    if (pointers.size > 0) return;
    gesturing = false;

    // Double-tap (or double-click) on the image toggles zoom at that point.
    if (e.type === 'pointerup' && !moved && e.target === imgEl) {
      const now = performance.now();
      const point = { x: e.clientX, y: e.clientY };
      if (
        lastTap &&
        now - lastTap.t < DOUBLE_TAP_MS &&
        Math.hypot(point.x - lastTap.x, point.y - lastTap.y) < TAP_SLOP * 3
      ) {
        lastTap = null;
        zoomTo(scale > 1 ? 1 : DOUBLE_TAP_SCALE, point);
        return;
      }
      lastTap = { t: now, ...point };
    } else {
      lastTap = null;
    }
  }

  function onOverlayClick(e: MouseEvent) {
    e.stopPropagation();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    onclose();
  }

  async function fetchFileData(): Promise<{ data: ArrayBuffer; mime: string }> {
    const mime = mimeType || 'application/octet-stream';

    // Try fetching via the current src (works for blob URLs and RS URLs)
    try {
      const resp = await fetch(src);
      if (resp.ok) {
        return {
          data: await resp.arrayBuffer(),
          mime: mimeType || resp.headers.get('content-type') || mime
        };
      }
    } catch {
      // src fetch failed, try other methods
    }

    // Try canvas-based extraction (works when server sends CORS headers for images)
    try {
      const canvasResult = await extractViaCanvas(src);
      if (canvasResult) return canvasResult;
    } catch {
      // Canvas extraction failed
    }

    // Fallback: RS module direct file access
    if (filePath) {
      const file = await rs.inbox.getFile(filePath);
      if (file?.data) {
        return { data: file.data, mime: mimeType || file.mimeType || mime };
      }
    }

    throw new Error('Could not load file data');
  }

  function extractViaCanvas(url: string): Promise<{ data: ArrayBuffer; mime: string } | null> {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = async () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, 0, 0);
          const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
          if (blob) {
            resolve({ data: await blob.arrayBuffer(), mime: 'image/png' });
          } else {
            resolve(null);
          }
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function isExternalUrl(url: string): boolean {
    try {
      const u = new URL(url);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function buildRedirectPage(url: string): ArrayBuffer {
    // Validate protocol to prevent javascript: or other dangerous schemes
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error('Invalid protocol');
      }
    } catch {
      throw new Error('Invalid URL for redirect page');
    }

    const html = `<!DOCTYPE html>
<html><head>
<meta http-equiv="refresh" content="0;url=${url.replace(/"/g, '&quot;')}">
<style>body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:system-ui;background:#111;color:#ccc}a{color:#6cf}</style>
</head><body><a href="${url.replace(/"/g, '&quot;')}">View image</a></body></html>`;

    const encoded = new TextEncoder().encode(html);
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }

  async function share() {
    if (shareState === 'sharing') return;
    shareState = 'sharing';

    try {
      const shares = rs.shares;

      // PUT directly to remote because the shares module generates thumbnails
      // before the image has loaded, producing a 0×0 canvas error.
      const remote = rs.remote;
      if (!remote?.connected) throw new Error('Not connected to remote storage');

      let data: ArrayBuffer;
      let mime: string;
      let shareName: string;
      let isRedirect = false;

      const datePrefix = shares._formattedDate(new Date());

      try {
        const result = await fetchFileData();
        data = result.data;
        mime = result.mime;
        const ext = (filePath?.split('/').pop()?.match(/\.[^.]+$/)?.[0]) || mimeToExt(mime);
        shareName = `${datePrefix}-${safeShareName(ext)}`;
      } catch {
        // Image data couldn't be fetched (likely CORS-blocked external URL).
        // Save an HTML redirect page instead so the user still gets a shareable link.
        if (!isExternalUrl(src)) throw new Error('Could not load file data');
        data = buildRedirectPage(src);
        mime = 'text/html';
        shareName = `${datePrefix}-${safeShareName('.html')}`;
        isRedirect = true;
      }

      const filePutPath = `/public/shares/${shareName}`;
      await remote.put(filePutPath, data, mime);

      // Generate and upload thumbnail directly if it's an image
      if (!isRedirect && shares._isImage(mime)) {
        try {
          await generateThumbnail(data, mime, shareName, remote);
        } catch {
          // Thumbnail failure is non-critical
        }
      }

      const shareUrl = remote.href + filePutPath;
      publicUrl = shareUrl;
      shareState = 'done';
      saveSharedUrl(stableKey(), shareUrl);
    } catch (e) {
      console.error('Sharesome save failed:', e);
      shareState = 'error';
      setTimeout(() => { shareState = 'idle'; }, 2000);
    }
  }

  async function generateThumbnail(
    data: ArrayBuffer, mime: string, name: string, remote: RSWithModules['remote']
  ) {
    const blob = new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });

      const size = 200;
      const sw = img.width, sh = img.height;
      let sx = 0, sy = 0, cropW = sw, cropH = sh;
      if (sw > sh) { sx = (sw - sh) / 2; cropW = sh; }
      else if (sh > sw) { sy = (sh - sw) / 2; cropH = sw; }

      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2d context unavailable');
      ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, size, size);

      const thumbBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(b => b ? resolve(b) : reject(), 'image/png');
      });
      const thumbData = await thumbBlob.arrayBuffer();
      await remote.put(`/public/shares/thumbnails/${name}.png`, thumbData, 'image/png');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function copyUrl() {
    await navigator.clipboard.writeText(publicUrl);
    copied = true;
    setTimeout(() => { copied = false; }, 1500);
  }


</script>

<!-- Rotating the phone changes how far a zoomed image may sit off-centre. -->
<svelte:window
  onkeydown={handleKeydown}
  onresize={() => { [tx, ty] = clampOffset(scale, tx, ty); }}
/>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="lightbox-overlay"
  use:portal
  onclick={onOverlayClick}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerUp}
>
  <img
    bind:this={imgEl}
    class="lightbox-img"
    class:gesturing
    class:zoomed={scale > 1}
    style:transform="translate({tx}px, {ty}px) scale({scale})"
    draggable="false"
    {src}
    alt={alt}
    onclick={(e) => e.stopPropagation()}
  />
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="lightbox-toolbar" onclick={(e) => e.stopPropagation()}>
    {#if shareState === 'done'}
      <span class="saved-indicator">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        Sharesome
      </span>
      <button type="button" class="toolbar-btn" onclick={copyUrl}>
        {copied ? 'Copied!' : 'Copy link'}
      </button>
    {:else}
      <span class="save-label">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
        Save to
      </span>
      <button type="button" class="toolbar-btn" onclick={share} disabled={shareState === 'sharing'}>
        {#if shareState === 'sharing'}
          Saving...
        {:else if shareState === 'error'}
          Failed
        {:else}
          Sharesome
        {/if}
      </button>
    {/if}
  </div>
  <button type="button" class="lightbox-close" onclick={(e) => { e.stopPropagation(); onclose(); }} aria-label="Close">&times;</button>
</div>

<style>
  .lightbox-overlay {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: rgba(0, 0, 0, 0.85);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2rem;
    cursor: zoom-out;
    overscroll-behavior: contain;
    /* The lightbox handles pinch, pan and double-tap itself. */
    touch-action: none;
  }

  .lightbox-img {
    max-width: 90vw;
    max-height: 90vh;
    object-fit: contain;
    border-radius: 8px;
    cursor: default;
    transition: transform 0.2s ease;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  .lightbox-img.zoomed {
    cursor: grab;
  }

  .lightbox-img.gesturing {
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .lightbox-img {
      transition: none;
    }
  }

  .lightbox-toolbar {
    position: fixed;
    z-index: 1;
    bottom: 1.5rem;
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .toolbar-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    background: rgba(255, 255, 255, 0.15);
    backdrop-filter: blur(8px);
    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 6px;
    color: white;
    font-size: 0.85rem;
    padding: 0.4rem 0.75rem;
    cursor: pointer;
    transition: background 0.15s;
  }

  .toolbar-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.25);
  }

  .toolbar-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .save-label {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.85rem;
    color: rgba(255, 255, 255, 0.7);
  }

  .saved-indicator {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.85rem;
    color: #4ade80;
  }

  .lightbox-close {
    position: fixed;
    z-index: 1;
    top: 1rem;
    right: 1.5rem;
    background: none;
    border: none;
    color: white;
    font-size: 2rem;
    cursor: pointer;
    opacity: 0.7;
    line-height: 1;
  }

  .lightbox-close:hover {
    opacity: 1;
  }
</style>
