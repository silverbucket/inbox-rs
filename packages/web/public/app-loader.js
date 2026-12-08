/**
 * Stable PWA bootloader.
 *
 * This file deliberately has a permanent URL and no application imports. It
 * must remain capable of rendering recovery UI even when a versioned bundle
 * is stale, missing, or temporarily unavailable during a deployment.
 */
(() => {
  const MANIFEST_URL = '/asset-manifest.json';
  const HISTORY_KEY = 'inbox-rs:boot-manifests';
  const MAX_HISTORY = 5;
  const isCapture = location.pathname.startsWith('/capture');
  const targetId = isCapture ? 'capture-app' : 'app';
  const entryKey = isCapture ? 'src/capture/main.ts' : 'src/main.ts';
  const devEntry = isCapture ? '/src/capture/main.ts' : '/src/main.ts';
  let reloadingForWorker = false;

  function target() {
    return document.getElementById(targetId);
  }

  function renderStatus(title, message, retry) {
    const root = target();
    if (!root) return;
    root.innerHTML = '';

    const main = document.createElement('main');
    main.setAttribute('data-app-loader', '');
    main.style.cssText =
      'min-height:100vh;box-sizing:border-box;display:grid;place-items:center;padding:24px;background:#f6efdc;color:#586e75;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';

    const card = document.createElement('section');
    card.style.cssText =
      'width:min(100%,420px);box-sizing:border-box;padding:32px;border:1px solid #d9d2ba;border-radius:20px;background:#fdf6e3;text-align:center;box-shadow:0 12px 36px rgba(88,74,32,.1)';

    const heading = document.createElement('h1');
    heading.textContent = title;
    heading.style.cssText = 'margin:0;font-size:28px;letter-spacing:-.03em';
    card.appendChild(heading);

    const body = document.createElement('p');
    body.textContent = message;
    body.style.cssText = 'margin:12px 0 0;color:#626b7a';
    card.appendChild(body);

    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Try again';
      button.style.cssText =
        'margin-top:20px;min-height:44px;padding:0 20px;border:0;border-radius:999px;background:#4f46e5;color:#fff;font:inherit;font-weight:700;cursor:pointer';
      button.addEventListener('click', retry);
      card.appendChild(button);
    }

    main.appendChild(card);
    root.appendChild(main);
  }

  function readHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function rememberManifest(manifest) {
    try {
      const serialized = JSON.stringify(manifest);
      const history = readHistory().filter(
        (candidate) => JSON.stringify(candidate) !== serialized,
      );
      localStorage.setItem(
        HISTORY_KEY,
        JSON.stringify([manifest, ...history].slice(0, MAX_HISTORY)),
      );
    } catch {
      // Storage can be unavailable in private or restricted browsing modes.
    }
  }

  async function fetchCurrentManifest() {
    const response = await fetch(`${MANIFEST_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Boot manifest request failed: ${response.status}`);
    }
    return response.json();
  }

  function entryFrom(manifest) {
    const entry = manifest?.[entryKey];
    if (!entry || typeof entry.file !== 'string') {
      throw new Error(`Boot manifest is missing ${entryKey}`);
    }
    return entry;
  }

  /**
   * The stylesheets an entry needs: those of every chunk it imports
   * statically, then its own. A component both shells use is built into a
   * shared chunk, and its styles go there with it, not into either entry's
   * stylesheet. The entry's own come last so its rules win a tie.
   */
  function stylesFor(manifest, entry) {
    const files = [];
    const seen = new Set();
    const visit = (chunk) => {
      if (!chunk || typeof chunk !== 'object' || seen.has(chunk)) return;
      seen.add(chunk);
      if (Array.isArray(chunk.imports)) {
        for (const key of chunk.imports) visit(manifest[key]);
      }
      if (Array.isArray(chunk.css)) {
        for (const file of chunk.css) {
          if (!files.includes(file)) files.push(file);
        }
      }
    };
    visit(entry);
    return files;
  }

  function assetUrl(file) {
    if (
      typeof file !== 'string' ||
      !/^assets\/[A-Za-z0-9._/-]+$/.test(file) ||
      file.split('/').some((segment) => segment === '.' || segment === '..')
    ) {
      throw new Error(`Boot manifest contains an invalid asset path: ${file}`);
    }
    const url = new URL(`/${file}`, location.origin);
    if (
      url.origin !== location.origin ||
      !url.pathname.startsWith('/assets/')
    ) {
      throw new Error(`Boot manifest asset is not same-origin: ${file}`);
    }
    return url.href;
  }

  function loadStyles(files) {
    const created = [];
    return Promise.all(
      (files || []).map(
        (file) =>
          new Promise((resolve, reject) => {
            const href = assetUrl(file);
            const existing = Array.from(
              document.querySelectorAll('link[rel="stylesheet"]'),
            ).find((link) => link.href === href);
            if (existing) {
              resolve(null);
              return;
            }
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            created.push(link);
            link.onload = () => resolve(link);
            link.onerror = () => {
              link.remove();
              reject(new Error(`Stylesheet failed to load: ${href}`));
            };
            document.head.appendChild(link);
          }),
      ),
    ).catch((error) => {
      for (const link of created) link.remove();
      throw error;
    });
  }

  async function loadManifest(manifest) {
    const entry = entryFrom(manifest);
    const entryUrl = assetUrl(entry.file);
    const styles = await loadStyles(stylesFor(manifest, entry));
    try {
      await import(entryUrl);
    } catch (error) {
      for (const link of styles) link?.remove();
      throw error;
    }
  }

  async function tryManifestCandidates(candidates, onSuccess) {
    const attempted = new Set();
    let lastError;
    for (const manifest of candidates) {
      const fingerprint = JSON.stringify(manifest);
      if (attempted.has(fingerprint)) continue;
      attempted.add(fingerprint);
      try {
        await loadManifest(manifest);
        rememberManifest(manifest);
        onSuccess?.(manifest);
        return true;
      } catch (error) {
        lastError = error;
        console.warn('App release failed to load; trying a fallback', error);
      }
    }
    if (lastError) throw lastError;
    return false;
  }

  async function loadCaptureApplication() {
    const history = readHistory();
    let manifestUnavailable = false;
    const networkPromise = fetchCurrentManifest().catch((error) => {
      manifestUnavailable = true;
      console.warn('Could not fetch the current app release', error);
      return null;
    });

    try {
      if (
        await tryManifestCandidates(history, (manifest) => {
          void networkPromise.then((current) => {
            if (
              current &&
              JSON.stringify(current) !== JSON.stringify(manifest)
            ) {
              rememberManifest(current);
            }
          });
        })
      ) {
        return;
      }
    } catch (error) {
      console.warn(
        'Cached capture release failed to load; checking network',
        error,
      );
    }

    const current = await networkPromise;
    if (current) {
      try {
        await tryManifestCandidates([current]);
        return;
      } catch (error) {
        console.warn('Current capture release failed to load', error);
      }
    }

    if (
      manifestUnavailable &&
      (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    ) {
      await import(devEntry);
      return;
    }
    throw new Error('No capture release is available');
  }

  async function loadMainApplication() {
    const candidates = [];
    let manifestUnavailable = false;
    try {
      candidates.push(await fetchCurrentManifest());
    } catch (error) {
      manifestUnavailable = true;
      console.warn('Could not fetch the current app release', error);
    }
    candidates.push(...readHistory());

    try {
      if (await tryManifestCandidates(candidates)) return;
      throw new Error('No application release is available');
    } catch (lastError) {
      if (
        manifestUnavailable &&
        (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
      ) {
        await import(devEntry);
        return;
      }
      throw lastError;
    }
  }

  async function loadApplication() {
    if (isCapture) {
      return loadCaptureApplication();
    }
    return loadMainApplication();
  }

  async function coordinateServiceWorkerUpdate() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = navigator.serviceWorker.controller !== null;
    const registration = await navigator.serviceWorker.register('/sw.js', {
      updateViaCache: 'none',
    });
    if (!registration) return;

    const activateWaitingWorker = () => {
      if (registration.waiting) {
        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // A first install claims this page without interrupting app startup.
      // Only an update to an already-controlled page requires a reload.
      if (!hadController || reloadingForWorker) return;
      reloadingForWorker = true;
      location.reload();
    });

    activateWaitingWorker();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') activateWaitingWorker();
      });
    });
    void registration.update();
  }

  renderStatus(
    isCapture ? 'Opening capture…' : 'Opening your inbox…',
    'Loading the latest available app release.',
  );

  void loadApplication()
    .then(() => {
      void coordinateServiceWorkerUpdate().catch((error) => {
        // A registration failure must never replace an already-running app.
        console.warn('Service worker update could not be completed', error);
      });
    })
    .catch((error) => {
      console.error('Inbox RS could not start', error);
      renderStatus(
        'Could not load the app',
        navigator.onLine
          ? 'The app update could not be completed. Try again to check for a repaired release.'
          : 'You appear to be offline and no previously working release is available on this device.',
        () => location.reload(),
      );
    });
})();
