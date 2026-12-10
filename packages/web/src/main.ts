import { mount } from 'svelte';
import { installBackdropPressGuard } from './lib/backdrop-press';
import { installPreloadErrorReload } from './lib/preload-error';
import {
  type Accent,
  applyPalette,
  applyTheme,
  isAccent,
  isPalette,
  type Mode,
  type Palette,
} from './lib/theme';
import './styles/global.css';

// Keep App behind an awaited dynamic boundary. Besides making a missing app
// chunk reject this entry (so app-loader can try a previous release), this
// gives remoteStorage's restored connection a turn to settle before the UI's
// file-loading components subscribe and mount.
const { default: App } = await import('./App.svelte');

let mounted: Record<string, unknown> | undefined;

/**
 * Mount the application once. Called directly by `app-loader.js` only after
 * both stylesheets and the full boot module graph succeed within the active
 * deadline, preventing a timed-out release from mounting over its fallback.
 */
export function mountApp() {
  if (mounted) return mounted;

  // Recover if a lazy chunk is temporarily unavailable during publication or a
  // CDN inconsistency. Deploys retain old hashed assets, so this is a last line
  // of defence rather than the normal update path (see lib/preload-error.ts).
  installPreloadErrorReload();

  // A text selection dragged past the edge of a modal must not close it (see
  // lib/backdrop-press.ts).
  installBackdropPressGuard();

  // Apply the stored theme (accent + light/dark) before mount to avoid a flash.
  // Mode is reconciled with synced UserSettings once connected (see UserMenu);
  // accent is local-only, mirroring the quick-capture app.
  // localStorage can throw a SecurityError when storage is blocked (private mode,
  // blocked cookies, sandboxed iframe); fall back to defaults so mount proceeds.
  let storedAccent: string | null = null;
  let storedMode: string | null = null;
  let storedPalette: string | null = null;
  try {
    storedAccent = localStorage.getItem('inbox-rs:accent');
    storedMode = localStorage.getItem('inbox-rs:theme');
    storedPalette = localStorage.getItem('inbox-rs:palette');
  } catch {
    // storage unavailable — keep defaults below
  }
  const accent: Accent = isAccent(storedAccent) ? storedAccent : 'indigo';
  const mode: Mode =
    storedMode === 'light' || storedMode === 'dark' ? storedMode : 'system';
  const palette: Palette = isPalette(storedPalette) ? storedPalette : 'paper';
  applyTheme(accent, mode);
  applyPalette(palette);

  const target = document.getElementById('app');
  if (!target) throw new Error('Mount target #app not found');
  target.replaceChildren();

  mounted = mount(App, { target });
  return mounted;
}

const stageMount =
  typeof window !== 'undefined'
    ? (
        window as Window & {
          __INBOX_RS_STAGE_MOUNT__?: (url: string, fn: () => unknown) => void;
        }
      ).__INBOX_RS_STAGE_MOUNT__
    : undefined;

if (stageMount) {
  stageMount(import.meta.url, mountApp);
} else {
  mountApp();
}
