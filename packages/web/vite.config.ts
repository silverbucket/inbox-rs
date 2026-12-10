import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(
  readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'),
);

// Staging builds (STAGING_BUILD=1, set by the staging deploy paths) emit
// sourcemaps and flip __STAGING__ so the app can surface extra debugging
// help. Production builds leave both off — nothing here changes for them.
const isStaging = process.env.STAGING_BUILD === '1';

export default defineConfig(({ command }) => ({
  plugins: [
    svelte(),
    {
      name: 'mark-staged-boot-manifest',
      enforce: 'post',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          const asset = bundle['asset-manifest.json'];
          if (
            !asset ||
            asset.type !== 'asset' ||
            typeof asset.source !== 'string'
          ) {
            return;
          }
          const manifest = JSON.parse(asset.source) as Record<
            string,
            Record<string, unknown>
          >;
          for (const key of ['src/main.ts', 'src/capture/main.ts']) {
            if (manifest[key]) manifest[key].stagedMount = true;
          }
          asset.source = JSON.stringify(manifest, null, 2);
        },
      },
    },
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: false,
      includeAssets: [
        'manifest.webmanifest',
        'favicon-16.png',
        'favicon-32.png',
        'apple-touch-icon.png',
        'icon-192.png',
        'icon-512.png',
        'icon-192-maskable.png',
        'icon-512-maskable.png',
      ],
      // Custom worker (src/sw.ts) so it can receive POST share-target files.
      // clientsClaim, SKIP_WAITING, the navigation fallback/denylist, URL
      // param stripping, outdated-cache cleanup and the lazy-chunks runtime
      // route all live in src/sw.ts now; only precache-manifest options stay.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: {
        // app-loader.js registers /sw.js as a classic script.
        rollupFormat: 'iife',
        additionalManifestEntries: [
          { url: '/', revision: version },
          { url: '/capture/', revision: version },
        ],
        globPatterns: ['**/*.{js,css,html,json,png,svg,webmanifest,wasm}'],
        globIgnores: [
          'ml/**/*',
          // Boot manifest must stay network-only: app-loader fetches it with
          // cache: no-store (?t=…) to detect new releases. Precaching it would
          // let ignoreURLParametersMatching (src/sw.ts) serve a stale manifest.
          'asset-manifest.json',
          // Lazy-only heavyweights (~1.4 MB minified combined). They're
          // dynamic-imported and most sessions never execute them, yet
          // precaching forces every visitor to download them on install and
          // re-download on every release (content hashes change). Excluding
          // them cuts the precache from ~2.2 MB to ~0.85 MB; the runtime
          // CacheFirst route in src/sw.ts still makes them offline-available after
          // first use (hashed filenames are immutable, so CacheFirst is safe).
          'assets/transformers-*.js',
          'assets/MarkdownEditor-*.js',
          'assets/MarkdownEditor-*.css',
          // Calendar linking and CalDAV settings need the network anyway, so
          // their modals load on first use and are cached by sw.ts afterwards.
          'assets/LinkCalendarSheet-*.js',
          'assets/LinkCalendarSheet-*.css',
          'assets/CalendarSettingsModal-*.js',
          'assets/CalendarSettingsModal-*.css',
          // Extension/add-on download page is network-only and loads on demand.
          'assets/PluginsPage-*.js',
          'assets/PluginsPage-*.css',
        ],
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __STAGING__: JSON.stringify(isStaging),
    // Only a real `vite build` (the deploy workflows, and CI's build check)
    // stamps a date/time — `vite dev`/vitest never deploy anything, so a
    // stamp there would just be whenever the process happened to start, not
    // a release date. See review: github.com/silverbucket/inbox-rs/pull/225#discussion_r3904728312
    __BUILD_DATE__: JSON.stringify(
      command === 'build'
        ? `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : '',
    ),
  },
  server: {
    port: 5173,
  },
  resolve: {
    alias: {
      'onnxruntime-node': 'onnxruntime-web',
      sharp: 'onnxruntime-web',
    },
    // Under Vitest, resolve Svelte (and deps) to their browser builds so
    // components can be mounted with the client runtime (mount/flushSync).
    // Without this they compile for SSR and `lifecycle_function_unavailable`
    // is thrown. Scoped to test runs so dev/build resolution is unchanged.
    ...(process.env.VITEST ? { conditions: ['browser'] } : {}),
  },
  build: {
    manifest: 'asset-manifest.json',
    // Bump above Vite's default `modules` baseline so top-level `await` is
    // available. Used in `src/lib/rs.ts` to gate RS construction on a
    // corrupt-IndexedDB self-recovery probe. TLA shipped in Chrome 89 / Edge
    // 89 / Firefox 89 / Safari 15 — all 2021 baselines, well below our
    // supported floor.
    target: ['chrome89', 'edge89', 'firefox89', 'safari15'],
    // Emit full external sourcemaps for staging so runtime errors map back to
    // original TypeScript/Svelte. Off for production to keep source private.
    sourcemap: isStaging,
    rollupOptions: {
      input: {
        mainShell: path.resolve(__dirname, 'index.html'),
        captureShell: path.resolve(__dirname, 'capture/index.html'),
        main: path.resolve(__dirname, 'src/main.ts'),
        capture: path.resolve(__dirname, 'src/capture/main.ts'),
      },
    },
  },
  test: {
    css: true,
  },
}));
