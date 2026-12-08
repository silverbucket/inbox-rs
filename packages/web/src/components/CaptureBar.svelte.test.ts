// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CaptureBar from './CaptureBar.svelte';

describe('CaptureBar', () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;
  let oncapture: ReturnType<typeof vi.fn>;
  let onopeneditor: ReturnType<typeof vi.fn>;
  let onfile: ReturnType<typeof vi.fn>;
  let onfilecapture: ReturnType<typeof vi.fn>;
  let onextrafiles: ReturnType<typeof vi.fn>;
  let onrecord: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    oncapture = vi.fn();
    onopeneditor = vi.fn();
    onfile = vi.fn();
    onfilecapture = vi.fn();
    onextrafiles = vi.fn();
    onrecord = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
  });
  afterEach(() => {
    if (component) unmount(component);
    host.remove();
  });

  function render(
    extra: {
      onopentodo?: (title: string, tags: string[]) => Promise<boolean>;
      pasted?: boolean;
      value?: string;
    } = {},
  ) {
    component = mount(CaptureBar, {
      target: host,
      props: {
        oncapture,
        onopeneditor,
        onfile,
        onfilecapture,
        onextrafiles,
        onrecord,
        ...extra,
      },
    });
    flushSync();
  }

  function type(value: string) {
    const input = host.querySelector('.text-input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }

  function key(init: KeyboardEventInit) {
    const input = host.querySelector('.text-input') as HTMLInputElement;
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }),
    );
    flushSync();
  }

  /** Text arriving by paste: the paste event, then the browser's insert. */
  function pasteText(value: string) {
    const input = host.querySelector('.text-input') as HTMLInputElement;
    const e = new Event('paste', { bubbles: true }) as ClipboardEvent;
    Object.defineProperty(e, 'clipboardData', { value: { files: [] } });
    input.dispatchEvent(e);
    type(value);
  }

  function typeAndKey(value: string, init: KeyboardEventInit) {
    type(value);
    key(init);
  }

  /** Build a DataTransfer-like stub carrying files — jsdom has no real one. */
  function fileTransfer(files: File[]) {
    return { types: ['Files'], files } as unknown as DataTransfer;
  }

  function dropFiles(files: File[]) {
    const bar = host.querySelector('.bar') as HTMLElement;
    const e = new Event('drop', { bubbles: true }) as DragEvent;
    Object.defineProperty(e, 'dataTransfer', { value: fileTransfer(files) });
    bar.dispatchEvent(e);
    flushSync();
  }

  it('emits oncapture with the raw text on plain Enter', () => {
    render();
    typeAndKey('remember the milk', {});
    expect(oncapture).toHaveBeenCalledWith('remember the milk', {
      readTags: true,
    });
    expect(onopeneditor).not.toHaveBeenCalled();
  });

  it('says which tags a typed note will get, and asks for them to be read', () => {
    render();
    const input = host.querySelector('.text-input') as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focus'));
    type('buy seeds #garden');
    expect(host.querySelector('.hint')?.textContent).toContain(
      'tagged #garden',
    );
    key({});
    expect(oncapture).toHaveBeenCalledWith('buy seeds #garden', {
      readTags: true,
    });
  });

  it('leaves the #words of pasted text alone', () => {
    render();
    const input = host.querySelector('.text-input') as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focus'));
    const e = new Event('paste', { bubbles: true }) as ClipboardEvent;
    Object.defineProperty(e, 'clipboardData', { value: { files: [] } });
    input.dispatchEvent(e);
    type('Loving the new #svelte release');
    expect(host.querySelector('.hint')?.textContent).not.toContain('tagged');
    key({});
    expect(oncapture).toHaveBeenCalledWith('Loving the new #svelte release', {
      readTags: false,
    });

    // Emptying the bar starts over: the next note is typed.
    typeAndKey('water the #garden', {});
    expect(oncapture).toHaveBeenLastCalledWith('water the #garden', {
      readTags: true,
    });
  });

  it('sends a typed note to the editor with its tags taken out', () => {
    render();
    typeAndKey('plan the beds #garden', { ctrlKey: true });
    expect(onopeneditor).toHaveBeenCalledWith('plan the beds', ['garden']);
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Command', { metaKey: true }],
  ] satisfies [
    string,
    KeyboardEventInit,
  ][])('emits onopeneditor on %s-Enter with the text', (_modifier, keys) => {
    render();
    typeAndKey('a longer thought', keys);
    expect(onopeneditor).toHaveBeenCalledWith('a longer thought', []);
    expect(oncapture).not.toHaveBeenCalled();
  });

  it('leaves modified Shift-Enter for the global todo shortcut', () => {
    render();
    typeAndKey('a todo draft', { metaKey: true, shiftKey: true });
    expect(oncapture).not.toHaveBeenCalled();
    expect(onopeneditor).not.toHaveBeenCalled();
  });

  it('opens the todo editor with typed text on modified Shift-Enter when onopentodo is given', async () => {
    const onopentodo = vi.fn().mockResolvedValue(true);
    render({ onopentodo });
    const input = host.querySelector('.text-input') as HTMLInputElement;
    type('  buy milk  ');
    const e = new KeyboardEvent('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(e);
    await Promise.resolve();
    flushSync();
    expect(onopentodo).toHaveBeenCalledWith('buy milk', []);
    // Claimed, so the global handler doesn't open a second, empty todo editor.
    expect(e.defaultPrevented).toBe(true);
    expect(input.value).toBe('');
    expect(oncapture).not.toHaveBeenCalled();
  });

  it('sends a typed todo to the editor with its tags taken out', () => {
    const onopentodo = vi.fn().mockResolvedValue(true);
    render({ onopentodo });
    typeAndKey('water the beds #garden', { ctrlKey: true, shiftKey: true });
    expect(onopentodo).toHaveBeenCalledWith('water the beds', ['garden']);
  });

  it('sends a pasted todo to the editor as it reads', () => {
    const onopentodo = vi.fn().mockResolvedValue(true);
    render({ onopentodo });
    pasteText('Loving the new #svelte release');
    key({ ctrlKey: true, shiftKey: true });
    expect(onopentodo).toHaveBeenCalledWith(
      'Loving the new #svelte release',
      [],
    );
  });

  it('still knows a draft was pasted after the bar is mounted again', () => {
    // The Inbox keeps the draft across a page change, and with it whether
    // it was pasted.
    render({ value: 'Loving the new #svelte release', pasted: true });
    key({});
    expect(oncapture).toHaveBeenCalledWith('Loving the new #svelte release', {
      readTags: false,
    });
  });

  it('keeps the draft when the todo editor cannot open', async () => {
    render({ onopentodo: vi.fn().mockResolvedValue(false) });
    typeAndKey('buy milk', { ctrlKey: true, shiftKey: true });
    await Promise.resolve();
    flushSync();
    expect((host.querySelector('.text-input') as HTMLInputElement).value).toBe(
      'buy milk',
    );
  });

  it('ignores Enter while the todo editor is loading', async () => {
    let finish!: (opened: boolean) => void;
    const onopentodo = vi.fn(
      () => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    render({ onopentodo });
    typeAndKey('buy milk', { ctrlKey: true, shiftKey: true });
    key({});
    key({ ctrlKey: true, shiftKey: true });
    expect(oncapture).not.toHaveBeenCalled();
    expect(onopentodo).toHaveBeenCalledTimes(1);
    finish(false);
    await Promise.resolve();
    flushSync();
    expect((host.querySelector('.text-input') as HTMLInputElement).value).toBe(
      'buy milk',
    );
  });

  it('leaves modified Shift-Enter on an empty bar for the global shortcut', () => {
    const onopentodo = vi.fn();
    render({ onopentodo });
    typeAndKey('   ', { metaKey: true, shiftKey: true });
    expect(onopentodo).not.toHaveBeenCalled();
  });

  it('hints the Add-as-todo shortcut only while focused with text', () => {
    render({ onopentodo: vi.fn() });
    const input = host.querySelector('.text-input') as HTMLInputElement;
    const hint = () => host.querySelector('.hint')?.textContent ?? '';
    input.dispatchEvent(new FocusEvent('focus'));
    flushSync();
    expect(hint()).not.toContain('Add as todo');
    type('buy milk');
    expect(hint()).toMatch(/(⌘|Ctrl)⇧↵ Add as todo/);
  });

  it('omits the Add-as-todo hint without onopentodo', () => {
    render();
    const input = host.querySelector('.text-input') as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focus'));
    type('buy milk');
    expect(host.querySelector('.hint')?.textContent).not.toContain(
      'Add as todo',
    );
  });

  it('preserves Alt-modified Shift-Enter as an editor shortcut', () => {
    render();
    typeAndKey('a longer thought', {
      metaKey: true,
      altKey: true,
      shiftKey: true,
    });
    expect(onopeneditor).toHaveBeenCalledWith('a longer thought', []);
    expect(oncapture).not.toHaveBeenCalled();
  });

  it('ignores Enter on empty input', () => {
    render();
    typeAndKey('   ', {});
    expect(oncapture).not.toHaveBeenCalled();
  });

  it('the mic button records a voice memo', () => {
    render();
    (host.querySelector('.mic') as HTMLButtonElement).click();
    flushSync();
    expect(onrecord).toHaveBeenCalledOnce();
  });

  it('emits onfile with the chosen file when one is picked', () => {
    render();
    const fileInput = host.querySelector('.file-input') as HTMLInputElement;
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    // jsdom file inputs are read-only; define the FileList for the test.
    Object.defineProperty(fileInput, 'files', {
      value: [file],
      configurable: true,
    });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(onfile).toHaveBeenCalledWith(file);
  });

  it('stages a dropped file as a chip without capturing it yet', () => {
    render();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    dropFiles([file]);
    const chip = host.querySelector('.chip-name');
    expect(chip?.textContent).toBe('photo.png');
    // Nothing stored until the user confirms.
    expect(onfilecapture).not.toHaveBeenCalled();
  });

  it('focuses the input after a drop so Enter/Escape and captions work', () => {
    render();
    dropFiles([new File(['x'], 'photo.png', { type: 'image/png' })]);
    expect(document.activeElement).toBe(host.querySelector('.text-input'));
  });

  it('Enter confirms a staged file with the typed caption', () => {
    render();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    dropFiles([file]);
    typeAndKey('a nice sunset', {});
    expect(onfilecapture).toHaveBeenCalledWith(file, 'a nice sunset', []);
    // The chip and text clear after confirming.
    expect(host.querySelector('.chip')).toBeNull();
    expect((host.querySelector('.text-input') as HTMLInputElement).value).toBe(
      '',
    );
    // A staged file must not also fire a text capture.
    expect(oncapture).not.toHaveBeenCalled();
  });

  it("reads the #words typed in a staged file's caption as its tags", () => {
    render();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    dropFiles([file]);
    type('the new bed #garden #Spring');
    // Said before Enter, as for a note.
    expect(host.querySelector('.hint')?.textContent).toContain(
      'Save image, tagged #garden #spring',
    );
    key({});
    expect(onfilecapture).toHaveBeenCalledWith(file, 'the new bed', [
      'garden',
      'spring',
    ]);
  });

  it('takes a caption of nothing but tags as tags: the file has its own name', () => {
    render();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    dropFiles([file]);
    typeAndKey('#garden', {});
    expect(onfilecapture).toHaveBeenCalledWith(file, '', ['garden']);
  });

  it('leaves the #words of a pasted caption alone', () => {
    render();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    dropFiles([file]);
    pasteText('seen at #chelsea today');
    expect(host.querySelector('.hint')?.textContent).not.toContain('tagged');
    key({});
    expect(onfilecapture).toHaveBeenCalledWith(
      file,
      'seen at #chelsea today',
      [],
    );
  });

  it('Escape discards a staged file without capturing', () => {
    render();
    dropFiles([new File(['x'], 'photo.png', { type: 'image/png' })]);
    key({ key: 'Escape' });
    expect(host.querySelector('.chip')).toBeNull();
    expect(onfilecapture).not.toHaveBeenCalled();
  });

  it('the chip ✕ button discards the staged file', () => {
    render();
    dropFiles([new File(['x'], 'photo.png', { type: 'image/png' })]);
    (host.querySelector('.chip-remove') as HTMLButtonElement).click();
    flushSync();
    expect(host.querySelector('.chip')).toBeNull();
    expect(onfilecapture).not.toHaveBeenCalled();
  });

  it('reports extra files when several are dropped, staging only the first', () => {
    render();
    dropFiles([
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['b'], 'b.png', { type: 'image/png' }),
      new File(['c'], 'c.png', { type: 'image/png' }),
    ]);
    expect((host.querySelector('.chip-name') as HTMLElement).textContent).toBe(
      'a.png',
    );
    expect(onextrafiles).toHaveBeenCalledWith(2);
  });

  it('pasting an image stages it; a staged file takes precedence over text', () => {
    render();
    type('existing text');
    const input = host.querySelector('.text-input') as HTMLInputElement;
    const file = new File(['x'], 'clip.png', { type: 'image/png' });
    const e = new Event('paste', { bubbles: true }) as ClipboardEvent;
    Object.defineProperty(e, 'clipboardData', { value: { files: [file] } });
    input.dispatchEvent(e);
    flushSync();
    expect(host.querySelector('.chip-name')?.textContent).toBe('clip.png');
    // Enter now confirms the image, using the pre-existing text as the caption.
    key({});
    expect(onfilecapture).toHaveBeenCalledWith(file, 'existing text', []);
    expect(oncapture).not.toHaveBeenCalled();
  });

  it('ignores a paste with no image (leaves text capture intact)', () => {
    render();
    const input = host.querySelector('.text-input') as HTMLInputElement;
    const e = new Event('paste', { bubbles: true }) as ClipboardEvent;
    Object.defineProperty(e, 'clipboardData', { value: { files: [] } });
    input.dispatchEvent(e);
    flushSync();
    expect(host.querySelector('.chip')).toBeNull();
    typeAndKey('just text', {});
    expect(oncapture).toHaveBeenCalledWith('just text', { readTags: false });
  });
});
