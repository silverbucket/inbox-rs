// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autofocus, autofocusIf } from './actions';

describe('autofocus', () => {
  let frames: FrameRequestCallback[];
  let name: HTMLInputElement;
  let group: HTMLInputElement;
  let close: HTMLButtonElement;
  let outside: HTMLInputElement;

  /** Let the frame the action is waiting for arrive. */
  function frame() {
    for (const callback of frames.splice(0)) callback(0);
  }

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    document.body.innerHTML = `
      <input id="outside" />
      <div role="dialog">
        <button id="close" type="button">Close</button>
        <form>
          <input id="name" />
          <input id="group" />
        </form>
      </div>`;
    name = document.querySelector('#name') as HTMLInputElement;
    group = document.querySelector('#group') as HTMLInputElement;
    close = document.querySelector('#close') as HTMLButtonElement;
    outside = document.querySelector('#outside') as HTMLInputElement;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('focuses the field on the next frame', () => {
    autofocus(name);
    expect(document.activeElement).not.toBe(name);
    frame();
    expect(document.activeElement).toBe(name);
  });

  it('leaves the user in the next field when the frame arrives late (#427)', () => {
    autofocus(name);
    // Filled in and moved on from before the frame: no key or pointer
    // event needed, as when a value is pasted or set by autofill.
    name.focus();
    group.focus();
    frame();
    expect(document.activeElement).toBe(group);
  });

  it('leaves the user in a field they tapped before the frame', () => {
    autofocus(name);
    document.dispatchEvent(new Event('pointerdown'));
    group.focus();
    frame();
    expect(document.activeElement).toBe(group);
  });

  it('takes focus from a field behind the dialog', () => {
    outside.focus();
    autofocus(name);
    // Still typing in the page behind when the form opened.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    frame();
    expect(document.activeElement).toBe(name);
  });

  it('takes focus from a field something else focused first', () => {
    // A focus trap picks the first field of its dialog; no one typed or
    // tapped, so the field that asked for focus still gets it.
    autofocus(name);
    group.focus();
    frame();
    expect(document.activeElement).toBe(name);
  });

  it('takes focus from a button, whatever came before', () => {
    autofocus(name);
    name.focus();
    document.dispatchEvent(new Event('pointerdown'));
    close.focus();
    frame();
    expect(document.activeElement).toBe(name);
  });

  it('stops listening once the frame has come', () => {
    autofocus(name);
    frame();
    // Moving on afterwards is ordinary use; nothing pulls focus back.
    group.focus();
    frame();
    expect(document.activeElement).toBe(group);
  });

  it('autofocusIf focuses only when enabled, with the same care', () => {
    autofocusIf(name, false);
    frame();
    expect(document.activeElement).not.toBe(name);

    autofocusIf(name, true);
    name.focus();
    group.focus();
    frame();
    expect(document.activeElement).toBe(group);

    autofocusIf(name, true);
    frame();
    expect(document.activeElement).toBe(name);
  });
});
