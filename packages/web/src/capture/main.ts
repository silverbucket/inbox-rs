import { mount } from 'svelte';
import App from './App.svelte';
import './styles.css';

let mounted = false;

/** Mount Quick Capture once after the winning release's assets are ready. */
export function mountApp() {
  if (mounted) return;
  const target = document.getElementById('capture-app');
  if (!target) throw new Error('Mount target #capture-app not found');

  target.replaceChildren();
  mount(App, { target });
  mounted = true;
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
