// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { externalHref, openOutsideApp } from './external-link';

describe('externalHref', () => {
  it('keeps an address that names its scheme', () => {
    expect(externalHref('https://example.com/a?b=1')).toBe(
      'https://example.com/a?b=1',
    );
    expect(externalHref('HTTP://example.com')).toBe('HTTP://example.com');
    expect(externalHref('mailto:sam@example.com')).toBe(
      'mailto:sam@example.com',
    );
  });

  it('reads a bare host name as a web address', () => {
    expect(externalHref('example.com')).toBe('https://example.com');
    expect(externalHref('www.example.com/page?x=1')).toBe(
      'https://www.example.com/page?x=1',
    );
    expect(externalHref('example.com:8080/x')).toBe(
      'https://example.com:8080/x',
    );
    expect(externalHref('//example.com/x')).toBe('https://example.com/x');
  });

  it('has nothing for an address inside the app', () => {
    for (const href of ['#/todos', '#/item/abc', '/page', 'notes', '?q=1']) {
      expect(externalHref(href), href).toBeNull();
    }
    expect(externalHref('')).toBeNull();
    expect(externalHref(null)).toBeNull();
  });
});

describe('openOutsideApp', () => {
  it('follows a real link into a new tab, and never calls window.open', () => {
    const followed: HTMLAnchorElement[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        followed.push(this);
      });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    openOutsideApp('https://example.com/a?b=1');

    expect(open).not.toHaveBeenCalled();
    expect(followed).toHaveLength(1);
    expect(followed[0].href).toBe('https://example.com/a?b=1');
    expect(followed[0].target).toBe('_blank');
    expect(followed[0].rel).toBe('noopener noreferrer');
    // Off the page: the click cannot close a dialog or reach another handler.
    expect(followed[0].isConnected).toBe(false);
    click.mockRestore();
    open.mockRestore();
  });
});
