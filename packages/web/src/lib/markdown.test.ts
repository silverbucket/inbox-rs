// @vitest-environment jsdom
import DOMPurify from 'dompurify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMarkdownCache, langModules, renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  beforeEach(() => {
    clearMarkdownCache();
  });
  it('sanitizes raw html, inline handlers, and javascript urls', async () => {
    const html = await renderMarkdown(
      [
        '# Title',
        '<script>alert(1)</script>',
        '<img src="x" onerror="alert(1)">',
        '<a href="javascript:alert(1)">bad</a>',
        '**safe**',
      ].join('\n\n'),
    );

    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>safe</strong>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror=');
    expect(html).not.toContain('javascript:alert(1)');
  });

  it('strips external-resource and active html from markdown output', async () => {
    const html = await renderMarkdown(
      [
        '<img src="https://attacker.example/pixel.png" alt="pixel">',
        '<audio controls src="https://attacker.example/audio.mp3"></audio>',
        '<form><input value="spoof"></form>',
        '<p style="position:fixed;inset:0">overlay</p>',
        '[safe](https://example.com)',
      ].join('\n\n'),
    );

    expect(html).not.toContain('<img');
    expect(html).not.toContain('<audio');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('style=');
    expect(html).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">safe</a>',
    );
  });

  it('preserves highlighted code block classes for safe markdown output', async () => {
    const html = await renderMarkdown('```javascript\nconst value = 1;\n```');

    expect(html).toContain('<pre><code');
    expect(html).toContain('class="hljs language-javascript"');
    expect(html).toContain('hljs-keyword');
    expect(html).toContain('hljs-number');
  });

  it('fully escapes fallback code blocks for unknown languages', async () => {
    const html = await renderMarkdown(
      '```unknown\nconst s = "<tag> & \'quote\'";\n```',
    );

    expect(html).toContain('&lt;tag&gt;');
    expect(html).toContain('&amp;');
    expect(html).not.toContain('<tag>');
    expect(html).toContain("'quote'");
  });

  it('marks links to other items, and only those', async () => {
    const html = await renderMarkdown(
      '[Trip **plan**](#/item/abc-1) and [site](https://example.com/#/item/x)',
    );
    expect(html).toContain(
      '<a class="item-link" data-item-id="abc-1" href="#/item/abc-1">Trip <strong>plan</strong></a>',
    );
    expect(html).toContain(
      '<a href="https://example.com/#/item/x" target="_blank" rel="noopener noreferrer">site</a>',
    );
  });

  it('opens web links in a new tab, written out or bare', async () => {
    const html = await renderMarkdown(
      'https://example.com/a?b=1&c=2 and [mail](mailto:sam@example.com)',
    );
    expect(html).toContain(
      '<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">https://example.com/a?b=1&amp;c=2</a>',
    );
    expect(html).toContain(
      '<a href="mailto:sam@example.com" target="_blank" rel="noopener noreferrer">mail</a>',
    );
  });

  it('never lets a link load in place of the app, however it is written', async () => {
    const html = await renderMarkdown(
      [
        // Raw HTML, with and without its own ideas about where to open.
        '<a href="https://example.com/raw">raw</a>',
        '<a href="https://example.com/self" target="_self" rel="opener">self</a>',
        // No scheme: a host name is a web address, anything else is not a link.
        '[bare](example.com/page "A title")',
        '[relative](notes/today)',
        '[root](/settings)',
        // An empty address is the app's own, too.
        '[empty]()',
      ].join('\n\n'),
    );
    expect(html).toContain(
      '<a href="https://example.com/raw" target="_blank" rel="noopener noreferrer">raw</a>',
    );
    expect(html).toContain(
      '<a href="https://example.com/self" rel="noopener noreferrer" target="_blank">self</a>',
    );
    expect(html).toContain(
      '<a href="https://example.com/page" title="A title" target="_blank" rel="noopener noreferrer">bare</a>',
    );
    expect(html).toContain('<a>relative</a>');
    expect(html).toContain('<a>root</a>');
    expect(html).toContain('<a>empty</a>');
  });

  it("leaves the app's own pages to open in place", async () => {
    const html = await renderMarkdown(
      '[todos](#/todos) and <a href="#/item/abc-1" target="_blank">item</a>',
    );
    expect(html).toContain('<a href="#/todos">todos</a>');
    expect(html).toContain('<a href="#/item/abc-1">item</a>');
  });

  it('caches repeated renders and serves cache hits without re-sanitizing', async () => {
    const sanitizeSpy = vi.spyOn(DOMPurify, 'sanitize');
    try {
      const source = '# Cached heading\n\n**bold** text';
      const first = await renderMarkdown(source);
      const second = await renderMarkdown(source);

      expect(second).toBe(first);
      expect(sanitizeSpy).toHaveBeenCalledTimes(1);

      clearMarkdownCache();
      const third = await renderMarkdown(source);
      expect(third).toBe(first);
      expect(sanitizeSpy).toHaveBeenCalledTimes(2);
    } finally {
      sanitizeSpy.mockRestore();
    }
  });

  it('evicts the least-recently-used entry once the cache exceeds 150 items', async () => {
    const sanitizeSpy = vi.spyOn(DOMPurify, 'sanitize');
    try {
      for (let i = 0; i < 150; i++) {
        await renderMarkdown(`entry-${i}`);
      }
      expect(sanitizeSpy).toHaveBeenCalledTimes(150);

      // Touch entry-0 so entry-1 becomes the least-recently-used entry.
      await renderMarkdown('entry-0');
      expect(sanitizeSpy).toHaveBeenCalledTimes(150);

      // Insert 151st entry — should evict entry-1, keeping entry-0 warm.
      await renderMarkdown('entry-150');
      expect(sanitizeSpy).toHaveBeenCalledTimes(151);

      await renderMarkdown('entry-0');
      expect(sanitizeSpy).toHaveBeenCalledTimes(151);

      await renderMarkdown('entry-1');
      expect(sanitizeSpy).toHaveBeenCalledTimes(152);
    } finally {
      sanitizeSpy.mockRestore();
    }
  });

  it('does not cache output when a recognized fenced language fails to load', async () => {
    const originalLoader = langModules.dockerfile;
    const flakyLoader = vi
      .fn<typeof originalLoader>()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockImplementationOnce(() => originalLoader());
    langModules.dockerfile = flakyLoader;

    try {
      const source = '```dockerfile\nFROM node:20\n```';
      const first = await renderMarkdown(source);
      expect(first).toContain('<pre><code>FROM node:20');

      const second = await renderMarkdown(source);
      expect(second).toContain('class="hljs language-dockerfile"');
      expect(flakyLoader).toHaveBeenCalledTimes(2);
    } finally {
      langModules.dockerfile = originalLoader;
    }
  });
});
