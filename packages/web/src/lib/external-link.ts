/**
 * Links in an item's text that lead out of the app.
 *
 * The only link that moves the app itself is one to another item
 * (lib/item-links.ts) or another of the app's own `#/…` pages. Every other
 * link is followed as a real link, into a new tab that has no tie back to
 * the app's window. Both parts matter in the installed app, which decides
 * from them whether a page belongs in the browser: an address opened by
 * script (`window.open`) is treated as the app's own window and loads
 * inside the app, and a link followed in place replaces the app.
 */

// `example.com`, `www.example.com/page`: a host name written with no scheme.
const BARE_HOST = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The address a link's `href` opens outside the app, or null when it has
 * none: what is left is relative to the app (`#/todos`, `/page`, `notes`),
 * and would only load the app again.
 */
export function externalHref(href: string | null | undefined): string | null {
  const value = href?.trim();
  if (!value) return null;
  // Before the scheme test, which would read `example.com:8080` as one.
  if (BARE_HOST.test(value)) return `https://${value}`;
  if (SCHEME.test(value)) return value;
  if (value.startsWith('//')) return `https:${value}`;
  return null;
}

/**
 * Open an address in a new tab, cut off from the app's window, the way a
 * clicked link does. Call it from the click being handled, so the browser
 * knows the user asked for it.
 */
export function openOutsideApp(url: string): void {
  // Never added to the page, so the click reaches no other handler.
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.click();
}
