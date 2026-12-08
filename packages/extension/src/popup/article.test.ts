// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { countWords, extractArticle } from './article';

const URL_ = 'https://example.com/blog/a-post';
const SENTENCE =
  'The quick brown fox jumps over the lazy dog while the band plays on and nobody in the square seems to mind at all. ';
/** A paragraph of about 70 words. */
const para = (extra = '') => `<p>${SENTENCE.repeat(3)}${extra}</p>`;

function page(body: string, head = ''): string {
  return `<!doctype html><html><head><title>A post</title>${head}</head><body><nav><a href="/">Home</a> <a href="/about">About</a></nav>${body}<footer>Copyright</footer></body></html>`;
}

const ARTICLE_HEAD = '<meta property="og:type" content="article">';

describe('extractArticle', () => {
  it('returns the text of a page that declares itself an article', () => {
    const article = extractArticle(
      page(
        `<article><h1>A post</h1>${para()}${para()}${para()}${para()}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.title).toBe('A post');
    expect(article?.words).toBeGreaterThan(250);
    expect(article?.markdown).toContain('The quick brown fox');
    expect(article?.markdown).not.toContain('Copyright');
    expect(article?.markdown).not.toContain('About');
  });

  it('accepts a long essay that declares nothing about itself', () => {
    const article = extractArticle(
      page(`<div>${para().repeat(6)}</div>`),
      URL_,
    );
    expect(article?.words).toBeGreaterThan(350);
  });

  it('makes links absolute and drops links that are not web or mail', () => {
    const article = extractArticle(
      page(
        `<article>${para('<a href="/rel/path">relative</a> <a href="next">sibling</a> <a href="javascript:alert(1)">script</a> <a href="mailto:a@example.com">mail</a>')}${para().repeat(3)}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.markdown).toContain(
      '[relative](https://example.com/rel/path)',
    );
    expect(article?.markdown).toContain(
      '[sibling](https://example.com/blog/next)',
    );
    expect(article?.markdown).toContain('[mail](mailto:a@example.com)');
    expect(article?.markdown).toContain('script');
    expect(article?.markdown).not.toContain('javascript:');
  });

  it("resolves links against the page's own base, not the popup's", () => {
    const article = extractArticle(
      page(
        `<article>${para('<a href="deep">deep</a>')}${para().repeat(3)}</article>`,
        `${ARTICLE_HEAD}<base href="https://elsewhere.example/ignored/">`,
      ),
      'https://cdn.example.com/base/',
    );
    expect(article?.markdown).toContain(
      '[deep](https://cdn.example.com/base/deep)',
    );
  });

  it('keeps a link whose URL has parentheses intact', () => {
    const article = extractArticle(
      page(
        `<article>${para('<a href="https://en.wikipedia.org/wiki/Readability_(service)">wiki</a>')}${para().repeat(3)}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.markdown).toContain(
      '[wiki](https://en.wikipedia.org/wiki/Readability_%28service%29)',
    );
  });

  it('leaves images out, with the links that only wrapped them', () => {
    const article = extractArticle(
      page(
        `<article>${para()}<figure><a href="/big.png"><img src="/small.png" alt="A chart"></a><figcaption>The caption stays.</figcaption></figure>${para('<img src="/inline.png" alt="inline">')}${para().repeat(2)}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.markdown).not.toMatch(/!\[|\.png/);
    expect(article?.markdown).toContain('The caption stays.');
  });

  it('writes tables as markdown tables', () => {
    const article = extractArticle(
      page(
        `<article>${para().repeat(2)}<table><thead><tr><th>Name</th><th>Score</th></tr></thead><tbody><tr><td>Ada | Grace</td><td>10</td></tr><tr><td><a href="/linus">Linus</a></td><td>9</td></tr></tbody></table>${para().repeat(2)}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.markdown).toContain(
      '| Name | Score |\n| --- | --- |\n| Ada \\| Grace | 10 |\n| [Linus](https://example.com/linus) | 9 |',
    );
  });

  it('keeps code blocks fenced, with their language', () => {
    const article = extractArticle(
      page(
        `<article>${para().repeat(2)}<pre><code class="language-js">const a = 1;\n\n\nconst b = 2;</code></pre>${para().repeat(2)}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.markdown).toContain(
      // Blank lines inside the block are part of the code.
      '```js\nconst a = 1;\n\n\nconst b = 2;\n```',
    );
  });

  it('ignores text that is not content: styles, templates, scripts', () => {
    const article = extractArticle(
      page(
        `<article>${para()}<template><style>.button{color:red}</style><p>shadow text</p></template><style>.x{display:none}</style><script>var tracking = 1;</script><noscript><p>enable scripts</p></noscript>${para().repeat(3)}</article>`,
        ARTICLE_HEAD,
      ),
      URL_,
    );
    expect(article?.markdown).not.toMatch(
      /color:red|display:none|tracking|shadow text|enable scripts/,
    );
  });

  it('turns down a page marked as a site front, however much text it has', () => {
    const teasers = Array.from(
      { length: 8 },
      (_, i) =>
        `<article><h2><a href="/story-${i}">Story ${i}</a></h2>${para()}</article>`,
    ).join('');
    expect(
      extractArticle(
        page(
          `<main>${teasers}</main>`,
          '<meta property="og:type" content="website"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","name":"Front"}]}</script>',
        ),
        URL_,
      ),
    ).toBeNull();
  });

  it('reads the article type from JSON-LD, nested or listed', () => {
    const article = extractArticle(
      page(
        `<main>${para().repeat(4)}</main>`,
        '<meta property="og:type" content="website"><script type="application/ld+json">[{"@type":"WebPage"},{"@type":["NewsArticle","Thing"]}]</script>',
      ),
      URL_,
    );
    expect(article?.words).toBeGreaterThan(250);
  });

  it('turns down a list of links', () => {
    const links = Array.from(
      { length: 60 },
      (_, i) =>
        `<p><a href="/item-${i}">A fairly long headline for item number ${i} in the list</a> by someone</p>`,
    ).join('');
    expect(extractArticle(page(`<main>${links}</main>`), URL_)).toBeNull();
  });

  it('turns down a page of headlines', () => {
    const headlines = Array.from(
      { length: 90 },
      (_, i) => `<p>Short headline number ${i}</p>`,
    ).join('');
    expect(extractArticle(page(`<main>${headlines}</main>`), URL_)).toBeNull();
  });

  it('turns down a short page, even one marked as an article', () => {
    expect(
      extractArticle(
        page(`<article><h1>Teaser</h1>${para()}</article>`, ARTICLE_HEAD),
        URL_,
      ),
    ).toBeNull();
  });

  it('returns the text of a page that is not an article when asked for any text', () => {
    // One paragraph: too short to pass for an article, long enough to keep.
    const teaser = page(`<article><h1>Teaser</h1>${para()}</article>`);
    expect(extractArticle(teaser, URL_)).toBeNull();
    const text = extractArticle(teaser, URL_, true);
    expect(text?.words).toBeGreaterThanOrEqual(50);
    expect(text?.words).toBeLessThan(200);
    expect(text?.markdown).toContain(SENTENCE.trim().slice(0, 40));

    // A page marked as a site front is kept too: the person asked.
    const front = page(
      `<main>${para().repeat(6)}</main>`,
      '<meta property="og:type" content="website"><script type="application/ld+json">{"@type":"CollectionPage"}</script>',
    );
    expect(extractArticle(front, URL_)).toBeNull();
    expect(extractArticle(front, URL_, true)?.words).toBeGreaterThan(200);
  });

  it('keeps nothing of a page with next to no text, even when asked', () => {
    const stub = page(
      '<main><p>Please enable JavaScript to continue.</p></main>',
    );
    expect(extractArticle(stub, URL_, true)).toBeNull();
    expect(extractArticle(page('<div id="app"></div>'), URL_, true)).toBeNull();
  });

  it('turns down a page with nothing to read', () => {
    expect(extractArticle(page('<div id="app"></div>'), URL_)).toBeNull();
  });

  it('turns down pages that are not on the web', () => {
    const html = page(`<article>${para().repeat(4)}</article>`, ARTICLE_HEAD);
    expect(extractArticle(html, 'file:///home/me/page.html')).toBeNull();
    expect(extractArticle(html, 'not a url')).toBeNull();
  });
});

describe('countWords', () => {
  it('counts words separated by spaces', () => {
    expect(countWords('  one two\nthree — four.  ')).toBe(4);
  });

  it('counts words in text written without spaces', () => {
    expect(
      countWords('これは日本語の文章です。読みやすさを確かめます。'),
    ).toBeGreaterThan(5);
  });
});
