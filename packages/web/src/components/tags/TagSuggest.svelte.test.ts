// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Harness from './TagSuggest.harness.svelte';

const known = [
  { tag: 'garden', count: 5 },
  { tag: 'games', count: 2 },
  { tag: 'buy', count: 1 },
];

describe('TagSuggest', () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
  });
  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
  });

  function render(props: { enabled?: boolean; inline?: boolean } = {}) {
    component = mount(Harness, { target: host, props: { known, ...props } });
    flushSync();
    const field = host.querySelector('textarea') as HTMLTextAreaElement;
    field.focus();
    return field;
  }

  function type(field: HTMLTextAreaElement, text: string) {
    field.value = text;
    field.setSelectionRange(text.length, text.length);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }

  const offered = () =>
    Array.from(host.querySelectorAll('[role="option"]')).map(
      (li) => li.querySelector('span')?.textContent,
    );

  it('offers the tags handed to it that start with the #word being typed', () => {
    const field = render();
    type(field, 'Order compost');
    expect(offered()).toEqual([]);
    type(field, 'Order compost #ga');
    expect(offered()).toEqual(['#garden', '#games']);
    type(field, 'Order compost #b');
    expect(offered()).toEqual(['#buy']);
  });

  it('works on a textarea, as a row in the flow of the page', () => {
    const field = render();
    type(field, '#ga');
    const list = host.querySelector('[role="listbox"]') as HTMLElement;
    expect(list.classList.contains('inline')).toBe(true);
    // Not pinned to coordinates, and no keyboard hint a phone has no use for.
    expect(list.getAttribute('style')).toBeNull();
    expect(host.querySelector('.hint')).toBeNull();
  });

  it('puts a tapped tag in the text and gives the caret back', async () => {
    const field = render();
    type(field, 'Order compost #ga');
    (host.querySelector('[role="option"]') as HTMLElement).click();
    await tick();
    flushSync();
    expect(field.value).toBe('Order compost #garden ');
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(field.value.length);
    expect(offered()).toEqual([]);
  });

  it('offers nothing while the text would not be read for tags', () => {
    const field = render({ enabled: false });
    type(field, 'Loving the new #ga');
    expect(offered()).toEqual([]);
  });

  it('hangs a list under the field, with the Tab hint, when not inline', () => {
    const field = render({ inline: false });
    type(field, '#ga');
    const list = host.querySelector('[role="listbox"]') as HTMLElement;
    expect(list.classList.contains('inline')).toBe(false);
    expect(list.getAttribute('style')).toContain('top:');
    expect(host.querySelector('.hint')?.textContent).toBe('Tab to complete');
  });
});
