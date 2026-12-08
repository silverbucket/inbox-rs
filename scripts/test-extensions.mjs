// Real browser extension smoke tests. The HTTP receiver is a test fixture,
// not application server code. OAuth is seeded; no real account is accessed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { Builder, By, until } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { assertPngSize } from './screenshot-utils.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = join(root, 'dist/submissions/screenshots');
mkdirSync(screenshots, { recursive: true });
const uploads = [];
let rejectWrites = false;
// What the extension reads as the user's synced settings.
let userSettings = {};
const paragraph =
  'The ferry leaves at seven and nobody on the quay is in a hurry, which is the whole point of taking it instead of the bridge. ';
// A page with an article on it: long enough to keep, with a relative link
// and an image, so the saved copy can be checked for both.
const longRead = `<!doctype html><html><head><title>The slow way across</title><meta property="og:type" content="article"></head><body><nav><a href="/">Home</a></nav><article><h1>The slow way across</h1><p>${paragraph.repeat(3)}<a href="/archive">the archive</a></p><p><img src="/sample.png" alt="The ferry"></p><p>${paragraph.repeat(4)}</p><p>${paragraph.repeat(4)}</p></article><footer>Fictional Gazette</footer></body></html>`;
// A page with some text that does not read as an article: too short to be
// kept on its own, enough to keep when asked.
const shortRead = `<!doctype html><html><head><title>Sailing times</title></head><body><main><h1>Sailing times</h1><p>${paragraph.repeat(4)}</p></main></body></html>`;
// Another article, for a tab that moves on while the popup is open.
const movedTo = longRead
  .replaceAll('The slow way across', 'Somewhere else entirely')
  .replaceAll('ferry', 'tram');
const server = createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'PUT, GET, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }
  if (req.method === 'PUT') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (rejectWrites) {
      res.writeHead(503).end();
      return;
    }
    assert.equal(req.headers.authorization, 'Bearer demonstration-token');
    uploads.push({
      path: req.url,
      type: req.headers['content-type'],
      body: Buffer.concat(chunks),
    });
    res.writeHead(201).end();
    return;
  }
  // The items already stored: the popup reads their tags to suggest them.
  if (req.url === '/storage/inbox/items/') {
    res.setHeader('Content-Type', 'application/ld+json');
    res.end(JSON.stringify({ items: { existing: { ETag: '"1"' } } }));
    return;
  }
  if (req.url === '/storage/inbox/items/existing') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'existing', tags: ['walks', 'ideas'] }));
    return;
  }
  if (req.url === '/storage/inbox/config/user') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(userSettings));
    return;
  }
  if (req.url.startsWith('/storage/inbox/items/')) {
    // An item as last uploaded, as a storage server would return it.
    const stored = uploads.findLast((upload) => upload.path === req.url);
    if (!stored) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(stored.body);
    return;
  }
  const pages = {
    '/long-read': longRead,
    '/short-read': shortRead,
    '/moved': movedTo,
  };
  if (pages[req.url]) {
    res.setHeader('Content-Type', 'text/html');
    res.end(pages[req.url]);
    return;
  }
  if (req.url === '/sample.png') {
    res.setHeader('Content-Type', 'image/png');
    res.end(readFileSync(join(root, 'packages/extension/icons/icon-128.png')));
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<!doctype html><title>Weekend reading</title><meta name="description" content="A demonstration page for Inbox RS"><h1>Weekend reading</h1><p>A place to collect interesting ideas.</p>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const config = {
  userAddress: 'demo@storage.example',
  token: 'demonstration-token',
  href: `${base}/storage`,
  storageApi: 'draft-dejong-remotestorage-22',
};

async function launch(target, binary, temporary) {
  if (target === 'chromium') {
    const extension = join(temporary, 'extension');
    execFileSync('unzip', ['-q', binary, '-d', extension]);
    const context = await chromium.launchPersistentContext(
      join(temporary, 'profile'),
      {
        channel: 'chromium',
        headless: true,
        viewport: { width: 1280, height: 800 },
        args: [
          `--disable-extensions-except=${extension}`,
          `--load-extension=${extension}`,
        ],
      },
    );
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent('serviceworker'));
    const origin = `chrome-extension://${new URL(worker.url()).host}`;
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    // The toolbar popup is a real popup over the active tab, which is the
    // only way the extension sees the page being saved. Playwright does not
    // list it as a page, so it is driven over the DevTools protocol.
    // `moveTo` sends the tab elsewhere once the popup is up, before Save.
    // `keepText` presses the saved screen's offer to keep the page's text.
    const saveFromToolbar = async (url, { moveTo, keepText } = {}) => {
      const tab = await context.newPage();
      try {
        await tab.goto(url);
        await tab.bringToFront();
        const session = await context.newCDPSession(tab);
        // The popup document may also be open in an ordinary tab: the real
        // popup is the one that was not there before.
        const existing = new Set(
          (await session.send('Target.getTargets')).targetInfos.map(
            (info) => info.targetId,
          ),
        );
        await worker.evaluate(() => chrome.action.openPopup());
        let target;
        for (let i = 0; i < 100 && !target; i++) {
          const { targetInfos } = await session.send('Target.getTargets');
          target = targetInfos.find(
            (info) =>
              !existing.has(info.targetId) &&
              info.type === 'page' &&
              info.url.includes('/src/popup/'),
          );
          if (!target) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert(target, 'The toolbar popup did not open');
        const { sessionId } = await session.send('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: false,
        });
        let nextId = 0;
        const pending = new Map();
        session.on('Target.receivedMessageFromTarget', ({ message }) => {
          const reply = JSON.parse(message);
          pending.get(reply.id)?.(reply);
          pending.delete(reply.id);
        });
        const send = (method, params) =>
          new Promise((resolve, reject) => {
            const id = ++nextId;
            pending.set(id, (reply) =>
              reply.error
                ? reject(new Error(JSON.stringify(reply.error)))
                : resolve(reply.result),
            );
            session
              .send('Target.sendMessageToTarget', {
                sessionId,
                message: JSON.stringify({ id, method, params }),
              })
              .catch(reject);
          });
        const popup = async (expression) => {
          const { result, exceptionDetails } = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
          });
          if (exceptionDetails)
            throw new Error(JSON.stringify(exceptionDetails));
          return result.value;
        };
        const until = async (expression) => {
          for (let i = 0; i < 150; i++) {
            if (await popup(expression)) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error(`Timed out waiting for: ${expression}`);
        };
        // The title arrives from the content script: wait for it, so the
        // save runs against a popup that has finished starting up.
        await until(
          `document.querySelector('input[placeholder="Title"]')?.value.length > 0`,
        );
        if (moveTo) await tab.goto(moveTo);
        await popup(`document.querySelector('button[type="submit"]').click()`);
        await until(`!!document.querySelector('.saved')`);
        const savedText = await popup(
          `document.querySelector('.saved').innerText`,
        );
        if (!keepText) return savedText;
        assert.match(savedText, /doesn’t read as an article/);
        await popup(`document.querySelector('.saved .btn-secondary').click()`);
        // Either the text was kept, or the popup says why not.
        await until(
          `!document.querySelector('.saved .btn-secondary') || !!document.querySelector('.saved .error')`,
        );
        return await popup(`document.querySelector('.saved').innerText`);
      } finally {
        await tab.close();
      }
    };
    return {
      saveFromToolbar,
      origin,
      goto: (url) => page.goto(url),
      evaluate: (fn, arg) => page.evaluate(fn, arg),
      fill: (css, text) => page.locator(css).fill(text),
      click: (css) => page.locator(css).click(),
      wait: (css) => page.locator(css).waitFor(),
      text: (css) => page.locator(css).innerText(),
      screenshot: (path) => page.screenshot({ path }),
      close: () => context.close(),
    };
  }
  const uuid = '2cf2eb4c-9d72-44eb-a0f1-134d998ac201';
  const options = new firefox.Options()
    .addArguments('-headless')
    .setPreference(
      'extensions.webextensions.uuids',
      JSON.stringify({ 'inbox-rs@silverbucket.net': uuid }),
    );
  if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY);
  const driver = await new Builder()
    .forBrowser('firefox')
    .setFirefoxOptions(options)
    .setFirefoxService(
      new firefox.ServiceBuilder().addArguments('--allow-system-access'),
    )
    .build();
  try {
    await driver.installAddon(binary, true);
    await driver.manage().window().setRect({ width: 1280, height: 900 });
    const viewport = await driver.executeScript(
      'return { width: innerWidth, height: innerHeight };',
    );
    const rect = await driver.manage().window().getRect();
    await driver
      .manage()
      .window()
      .setRect({
        width: rect.width + 1280 - viewport.width,
        height: rect.height + 800 - viewport.height,
      });
  } catch (error) {
    await driver.quit();
    throw error;
  }
  const element = (css) =>
    driver.wait(until.elementLocated(By.css(css)), 15000);
  return {
    origin: `moz-extension://${uuid}`,
    goto: async (url) => {
      await driver.setContext('chrome');
      try {
        await driver.executeScript(
          'gBrowser.selectedBrowser.loadURI(Services.io.newURI(arguments[0]), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });',
          url,
        );
      } finally {
        await driver.setContext('content');
      }
      await driver.wait(until.urlIs(url), 15000);
      await driver.wait(
        async () =>
          (await driver.executeScript('return document.readyState')) ===
          'complete',
        15000,
      );
    },
    evaluate: (fn, arg) =>
      driver.executeScript(`return (${fn.toString()})(arguments[0]);`, arg),
    fill: async (css, text) => {
      const el = await element(css);
      await el.clear();
      await el.sendKeys(text);
    },
    click: async (css) => (await element(css)).click(),
    wait: element,
    text: async (css) => (await element(css)).getText(),
    screenshot: async (path) =>
      writeFileSync(path, await driver.takeScreenshot(), 'base64'),
    close: () => driver.quit(),
  };
}

try {
  const targets = process.argv.slice(2);
  for (const target of targets.length ? targets : ['chromium', 'firefox']) {
    const temporary = mkdtempSync(join(tmpdir(), 'inbox-rs-browser-'));
    let browser;
    try {
      const output = join(root, 'dist/submissions', target);
      const name = readdirSync(output).find(
        (name) => !name.includes('-source') && /\.(zip|xpi)$/.test(name),
      );
      browser = await launch(target, join(output, name), temporary);
      const optionsUrl = `${browser.origin}/src/options/index.html`;
      const popupUrl = `${browser.origin}/src/popup/index.html`;
      await browser.goto(popupUrl);
      assert.match(
        await browser.text('.not-connected'),
        /Connect your remoteStorage/,
      );
      await browser.goto(optionsUrl);
      await browser.fill('#address', 'demo@storage.example');
      await browser.screenshot(join(screenshots, `${target}-setup.png`));
      assertPngSize(join(screenshots, `${target}-setup.png`));
      await browser.evaluate(async (config) => {
        await chrome.storage.local.set({ 'inbox-rs-config': config });
      }, config);
      // Verify content-script injection and messaging in the installed build.
      const metadata = await browser.evaluate(async (url) => {
        const tab = await chrome.tabs.create({ url, active: false });
        try {
          for (let i = 0; i < 100; i++) {
            try {
              const result = await chrome.tabs.sendMessage(tab.id, {
                type: 'get-metadata',
              });
              if (result?.title) return result;
            } catch {}
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error('Content script did not respond');
        } finally {
          await chrome.tabs.remove(tab.id);
        }
      }, `${base}/article`);
      assert.equal(metadata.title, 'Weekend reading');
      // The same content script hands the popup the page to find the
      // article in, with the base its relative links resolve against.
      const pageHtml = await browser.evaluate(async (url) => {
        const tab = await chrome.tabs.create({ url, active: false });
        try {
          for (let i = 0; i < 100; i++) {
            try {
              const result = await chrome.tabs.sendMessage(tab.id, {
                type: 'get-page-html',
              });
              if (result?.html) return result;
            } catch {}
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error('Content script did not return the page');
        } finally {
          await chrome.tabs.remove(tab.id);
        }
      }, `${base}/long-read`);
      assert.match(pageHtml.html, /The ferry leaves at seven/);
      assert.equal(pageHtml.baseUrl, `${base}/long-read`);
      // And says which page it is, so the popup can tell a tab that moved.
      assert.equal(pageHtml.url, `${base}/long-read`);
      await browser.goto(popupUrl);
      await browser.fill('input[placeholder="Title"]', 'Weekend reading');
      await browser.fill('input[placeholder="URL"]', `${base}/article`);
      await browser.fill('textarea', 'Read this over the weekend.');
      await browser.screenshot(join(screenshots, `${target}-save-page.png`));
      assertPngSize(join(screenshots, `${target}-save-page.png`));
      await browser.click('button[type="submit"]');
      await browser.wait('.saved');
      const bookmark = JSON.parse(uploads.at(-1).body);
      assert.equal(bookmark.type, 'bookmark');
      assert.equal(bookmark.url, `${base}/article`);
      assert.equal(bookmark.title, 'Weekend reading');
      assert.match(bookmark.body, /Read this over the weekend/);
      assert.doesNotMatch(bookmark.description ?? '', /Read this/);
      // The popup closes itself two seconds after a save, and here it is
      // open as an ordinary tab: move that tab on before the timer fires,
      // or the page the rest of this run drives goes away.
      await browser.goto('about:blank');
      if (browser.saveFromToolbar) {
        // Saving an article page from the toolbar keeps its text as a file
        // of its own, uploaded before the bookmark that points at it.
        const before = uploads.length;
        const savedText = await browser.saveFromToolbar(`${base}/long-read`);
        assert.match(savedText, /Saved to inbox/);
        assert.match(savedText, /Article text saved \(\d+ words\)/);
        const [file, item] = uploads.slice(before);
        assert.equal(uploads.length, before + 2);
        assert.match(
          file.path,
          /^\/storage\/inbox\/files\/[\w-]+\.article\.md$/,
        );
        assert.equal(file.type, 'text/markdown; charset=utf-8');
        const markdown = file.body.toString('utf8');
        assert.match(markdown, /The ferry leaves at seven/);
        assert(markdown.includes(`[the archive](${base}/archive)`));
        assert.doesNotMatch(markdown, /!\[|sample\.png|Fictional Gazette|Home/);
        const saved = JSON.parse(item.body);
        assert.equal(saved.type, 'bookmark');
        assert.equal(saved.url, `${base}/long-read`);
        assert.equal(saved.title, 'The slow way across');
        assert.equal(`/storage/inbox/${saved.articlePath}`, file.path);
        assert(saved.articleWords > 200);
        assert.equal(saved.body, undefined);

        // A page that does not read as an article saves as a plain
        // bookmark, marked as looked at, and the popup offers its text.
        const beforeShort = uploads.length;
        const declined = await browser.saveFromToolbar(`${base}/short-read`);
        assert.match(declined, /doesn’t read as an article/);
        assert.match(declined, /Keep its text anyway/);
        assert.equal(uploads.length, beforeShort + 1);
        const plain = JSON.parse(uploads.at(-1).body);
        assert.equal(plain.articlePath, undefined);
        assert.equal(plain.articleChecked, plain.createdAt);

        // Taking the offer uploads the text, then the bookmark again with
        // the pointer and without the "looked at" mark.
        const beforeKept = uploads.length;
        const kept = await browser.saveFromToolbar(`${base}/short-read`, {
          keepText: true,
        });
        assert.match(kept, /Page text saved \(\d+ words\)/);
        const [first, keptFile, second] = uploads.slice(beforeKept);
        assert.equal(uploads.length, beforeKept + 3);
        assert.equal(JSON.parse(first.body).articlePath, undefined);
        assert.match(keptFile.path, /\.article\.md$/);
        assert.match(keptFile.body.toString('utf8'), /nobody on the quay/);
        const keptItem = JSON.parse(second.body);
        assert.equal(second.path, first.path);
        assert.equal(`/storage/inbox/${keptItem.articlePath}`, keptFile.path);
        assert(keptItem.articleWords >= 50 && keptItem.articleWords < 200);
        assert.equal(keptItem.articleChecked, undefined);
        assert.equal(keptItem.id, JSON.parse(first.body).id);

        // A page with next to no text has none to keep, and the popup
        // says so instead of uploading anything.
        const beforeEmpty = uploads.length;
        const empty = await browser.saveFromToolbar(`${base}/article`, {
          keepText: true,
        });
        assert.match(empty, /This page has no text to keep/);
        assert.equal(uploads.length, beforeEmpty + 1);

        // The tab moves to another article while the popup is open. What
        // is saved is the address the popup opened on, so the new page's
        // text must not be attached to it; nothing is claimed about the
        // saved address either, so the web app can still fetch it.
        const beforeMoved = uploads.length;
        const moved = await browser.saveFromToolbar(`${base}/long-read`, {
          moveTo: `${base}/moved`,
        });
        assert.doesNotMatch(moved, /text saved|read as an article/);
        assert.equal(uploads.length, beforeMoved + 1);
        const movedItem = JSON.parse(uploads.at(-1).body);
        assert.equal(movedItem.url, `${base}/long-read`);
        assert.equal(movedItem.articlePath, undefined);
        assert.equal(movedItem.articleChecked, undefined);

        // With the setting off, the article page saves as a plain bookmark.
        userSettings = { saveArticleText: false };
        const beforeOff = uploads.length;
        const offText = await browser.saveFromToolbar(`${base}/long-read`);
        assert.doesNotMatch(offText, /Article text saved/);
        assert.equal(uploads.length, beforeOff + 1);
        assert.equal(JSON.parse(uploads.at(-1).body).articlePath, undefined);
        userSettings = {};
      }
      await browser.goto(popupUrl);
      await browser.click('.tabs button:nth-child(2)');
      await browser.fill(
        'input[placeholder="Title (optional)"]',
        'An idea to revisit',
      );
      await browser.fill('textarea', 'Make time for a short walk after lunch.');
      // Tags: one typed, one picked from the tags already in storage.
      await browser.fill('input[aria-label="Tags"]', 'Health wa');
      await browser.wait('.offers button');
      assert.equal(await browser.text('.offers button'), '#walks');
      await browser.click('.offers button');
      await browser.screenshot(join(screenshots, `${target}-quick-note.png`));
      assertPngSize(join(screenshots, `${target}-quick-note.png`));
      rejectWrites = true;
      await browser.click('button[type="submit"]');
      await browser.wait('[role="alert"]');
      assert.match(await browser.text('[role="alert"]'), /503|fail/i);
      rejectWrites = false;
      await browser.click('button[type="submit"]');
      await browser.wait('.saved');
      const note = JSON.parse(uploads.at(-1).body);
      assert.equal(note.type, 'note');
      assert.equal(note.body, 'Make time for a short walk after lunch.');
      assert.deepEqual(note.tags, ['health', 'walks']);
      await browser.goto(optionsUrl);
      const result = await browser.evaluate(
        async (base) =>
          chrome.runtime.sendMessage({
            type: 'download-and-store-image',
            url: `${base}/sample.png`,
            filePath: 'files/demo.png',
          }),
        base,
      );
      assert.equal(result.ok, true);
      assert.equal(uploads.at(-1).type, 'image/png');
      assert(
        uploads
          .at(-1)
          .body.equals(
            readFileSync(join(root, 'packages/extension/icons/icon-128.png')),
          ),
      );
      await browser.click('.btn-disconnect');
      await browser.click('.confirm-disconnect .btn-disconnect');
      await browser.goto(popupUrl);
      await browser.wait('.not-connected');
      console.log(
        `${target}: installed; metadata, page html${browser.saveFromToolbar ? ', article copy from the toolbar' : ''}, bookmark, note with typed and suggested tags, failed-save retry, image upload and disconnect passed`,
      );
    } finally {
      rejectWrites = false;
      userSettings = {};
      if (browser) await browser.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
