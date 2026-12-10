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
  const MANIFEST_TIMEOUT_MS = 10000;
  const BACKGROUND_MANIFEST_TIMEOUT_MS = 8000;
  const CACHED_FALLBACK_TIMEOUT_MS = 3000;
  const isCapture = location.pathname.startsWith('/capture');
  const LIE_FI_TIMEOUT_MS = isCapture ? 500 : 1500;
  const targetId = isCapture ? 'capture-app' : 'app';
  const entryKey = isCapture ? 'src/capture/main.ts' : 'src/main.ts';
  const devEntry = isCapture ? '/src/capture/main.ts' : '/src/main.ts';
  let reloadingForWorker = false;

  // Keep entry modules from mounting during evaluation so app-loader can
  // enforce the deadline across the entire boot graph (styles + entry + App)
  // and mount only the winning release once (keyed by module URL).
  const stagedMounts = new Map();
  window.__INBOX_RS_STAGE_MOUNT__ = (url, fn) => {
    stagedMounts.set(url, fn);
  };

  function target() {
    return document.getElementById(targetId);
  }

  function isDarkMode() {
    let stored = null;
    try {
      stored = localStorage.getItem('inbox-rs:theme');
    } catch {
      // Storage can be unavailable in private or restricted browsing modes.
    }
    if (stored === 'dark') return true;
    if (stored === 'light') return false;
    return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  }

  function isLocalDev() {
    return (
      location.hostname === 'localhost' || location.hostname === '127.0.0.1'
    );
  }

  function isSlowOrOffline() {
    if (!navigator.onLine) return true;
    const effectiveType = navigator.connection?.effectiveType;
    return effectiveType === 'slow-2g' || effectiveType === '2g';
  }

  function renderStatus(title, message, retry) {
    const root = target();
    if (!root) return;
    root.innerHTML = '';

    const dark = isDarkMode();
    const bg = dark ? '#1b1917' : '#f6efdc';
    const text = dark ? '#e6e1d8' : '#586e75';
    const cardBorder = dark ? '#3a3531' : '#d9d2ba';
    const cardBg = dark ? '#262320' : '#fdf6e3';
    const cardShadow = dark
      ? '0 12px 36px rgba(0,0,0,.35)'
      : '0 12px 36px rgba(88,74,32,.1)';
    const bodyText = dark ? '#9b9489' : '#626b7a';

    const main = document.createElement('main');
    main.setAttribute('data-app-loader', '');
    main.style.cssText = `min-height:100vh;box-sizing:border-box;display:grid;place-items:center;padding:24px;background:${bg};color:${text};font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;

    const card = document.createElement('section');
    card.style.cssText = `width:min(100%,420px);box-sizing:border-box;padding:32px;border:1px solid ${cardBorder};border-radius:20px;background:${cardBg};text-align:center;box-shadow:${cardShadow}`;

    const heading = document.createElement('h1');
    heading.textContent = title;
    heading.style.cssText = 'margin:0;font-size:28px;letter-spacing:-.03em';
    card.appendChild(heading);

    const body = document.createElement('p');
    body.textContent = message;
    body.style.cssText = `margin:12px 0 0;color:${bodyText}`;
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

  async function fetchCurrentManifest(timeoutMs = MANIFEST_TIMEOUT_MS) {
    const controller =
      typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
    try {
      const response = await fetch(`${MANIFEST_URL}?t=${Date.now()}`, {
        cache: 'no-store',
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response.ok) {
        throw new Error(`Boot manifest request failed: ${response.status}`);
      }
      return await response.json();
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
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

  function withDeadline(promise, timeoutMs, label) {
    if (!Number.isFinite(timeoutMs)) return promise;
    let timer = null;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
        Math.max(0, timeoutMs),
      );
    });
    // Suppress unhandled rejection if the underlying load settles after timeout.
    promise.catch(() => {});
    return Promise.race([promise, timeout]).finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  function loadStyles(hrefs, created) {
    if (!hrefs.length) return Promise.resolve([]);
    return Promise.all(
      hrefs.map(
        (href) =>
          new Promise((resolve, reject) => {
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
    );
  }

  function loadManifest(manifest, timeoutMs = Number.POSITIVE_INFINITY) {
    const entry = entryFrom(manifest);
    const entryUrl = assetUrl(entry.file);
    const styleHrefs = stylesFor(manifest, entry).map(assetUrl);
    const createdStyles = [];
    const cleanupStyles = () => {
      for (const link of createdStyles) {
        link.onload = null;
        link.onerror = null;
        link.remove();
      }
    };

    if (entry.stagedMount === true) {
      // Staged entries register their mount callback instead of mounting on
      // evaluation, so it is safe to load styles and the full boot module
      // graph in parallel under a deadline and mount only if this attempt wins.
      const loadAll = Promise.all([
        loadStyles(styleHrefs, createdStyles),
        import(entryUrl),
      ]);
      return withDeadline(loadAll, timeoutMs, 'App release load').then(
        () => {
          stagedMounts.get(entryUrl)?.();
        },
        (error) => {
          cleanupStyles();
          throw error;
        },
      );
    }

    // Legacy entries mount during module evaluation: never start an import
    // that could outlive a timeout and overwrite a fallback UI. Load styles
    // first (under any deadline), then import once to completion.
    return withDeadline(
      loadStyles(styleHrefs, createdStyles),
      timeoutMs,
      'App stylesheet load',
    )
      .then(() => import(entryUrl))
      .then(
        () => {
          stagedMounts.get(entryUrl)?.();
        },
        (error) => {
          cleanupStyles();
          throw error;
        },
      );
  }

  function shellFingerprint(manifest) {
    try {
      const entry = entryFrom(manifest);
      return JSON.stringify([entry.file, stylesFor(manifest, entry)]);
    } catch {
      return JSON.stringify(manifest);
    }
  }

  async function tryManifestCandidates(
    candidates,
    firstTimeoutMs = Number.POSITIVE_INFINITY,
    restTimeoutMs = Number.POSITIVE_INFINITY,
  ) {
    const attempted = new Set();
    let lastError;
    let isFirst = true;
    for (const manifest of candidates) {
      const fingerprint = shellFingerprint(manifest);
      if (attempted.has(fingerprint)) continue;
      attempted.add(fingerprint);
      const timeoutMs = isFirst ? firstTimeoutMs : restTimeoutMs;
      isFirst = false;
      try {
        await loadManifest(manifest, timeoutMs);
        rememberManifest(manifest);
        return true;
      } catch (error) {
        lastError = error;
        console.warn('App release failed to load; trying a fallback', error);
      }
    }
    if (lastError) throw lastError;
    return false;
  }

  async function bootFromHistoryThenNetwork(
    history,
    getNetworkManifest,
    historyTimeoutMs = Number.POSITIVE_INFINITY,
  ) {
    let historyError;
    try {
      if (
        await tryManifestCandidates(history, historyTimeoutMs, historyTimeoutMs)
      ) {
        return true;
      }
    } catch (error) {
      historyError = error;
      console.warn(
        'Cached app release failed to load; checking network',
        error,
      );
    }

    const current = await getNetworkManifest();
    if (current && (await tryManifestCandidates([current]))) {
      return true;
    }

    if (historyError) throw historyError;
    return false;
  }

  async function loadApplication() {
    const history = readHistory();
    let manifestUnavailable = false;
    const fetchManifest = (timeoutMs) =>
      fetchCurrentManifest(timeoutMs).catch((error) => {
        manifestUnavailable = true;
        console.warn('Could not fetch the current app release', error);
        return null;
      });

    try {
      if (history.length > 0 && isSlowOrOffline()) {
        if (
          await bootFromHistoryThenNetwork(history, () =>
            fetchManifest(BACKGROUND_MANIFEST_TIMEOUT_MS),
          )
        ) {
          return;
        }
        throw new Error('No application release is available');
      }

      const networkPromise = fetchManifest(MANIFEST_TIMEOUT_MS);

      if (history.length > 0) {
        const deadlineAt = Date.now() + LIE_FI_TIMEOUT_MS;
        const RACE_TIMEOUT = Symbol('lie-fi-timeout');
        let lieFiTimer = null;
        const raceResult = await Promise.race([
          networkPromise,
          new Promise((resolve) => {
            lieFiTimer = setTimeout(
              () => resolve(RACE_TIMEOUT),
              LIE_FI_TIMEOUT_MS,
            );
          }),
        ]);
        if (lieFiTimer !== null) clearTimeout(lieFiTimer);

        if (raceResult === RACE_TIMEOUT) {
          if (
            await bootFromHistoryThenNetwork(
              history,
              () => networkPromise,
              CACHED_FALLBACK_TIMEOUT_MS,
            )
          ) {
            return;
          }
          throw new Error('No application release is available');
        }

        if (raceResult) {
          const currentFp = shellFingerprint(raceResult);
          const distinctHistory = history.filter(
            (candidate) => shellFingerprint(candidate) !== currentFp,
          );
          if (distinctHistory.length === 0) {
            if (await tryManifestCandidates([raceResult])) return;
          } else {
            const remainingMs = Math.max(100, deadlineAt - Date.now());
            try {
              await loadManifest(raceResult, remainingMs);
              rememberManifest(raceResult);
              return;
            } catch (error) {
              console.warn(
                'Current app release did not finish in time; trying cached fallback',
                error,
              );
            }
            try {
              if (await tryManifestCandidates(distinctHistory)) return;
            } catch (fallbackError) {
              console.warn(
                'Cached app releases failed; waiting for current release',
                fallbackError,
              );
            }
            if (await tryManifestCandidates([raceResult])) return;
          }
        } else if (await tryManifestCandidates(history)) {
          return;
        }
        throw new Error('No application release is available');
      }

      const current = await networkPromise;
      if (current && (await tryManifestCandidates([current]))) return;
      throw new Error('No application release is available');
    } catch (lastError) {
      if (manifestUnavailable && isLocalDev()) {
        const devUrl = new URL(devEntry, location.origin).href;
        await import(devUrl);
        stagedMounts.get(devUrl)?.();
        return;
      }
      throw lastError;
    }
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
