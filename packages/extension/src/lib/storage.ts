import {
  createConfigStore,
  type RSConfig,
  TAG_NAMES_STORAGE_KEY,
} from '@inbox-rs/rs-module/runtime';
import browser from 'webextension-polyfill';

export type { RSConfig };

const store = createConfigStore(browser.storage.local);

export async function getConfig(): Promise<RSConfig | null> {
  return store.get();
}

export async function saveConfig(config: RSConfig): Promise<void> {
  await store.save(config);
}

export async function clearConfig(): Promise<void> {
  await store.clear();
  // The tag names remembered for suggestions belong to that account.
  await browser.storage.local.remove(TAG_NAMES_STORAGE_KEY);
}
