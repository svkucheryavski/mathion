import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import MarkdownEditor from '../components/editor/MarkdownEditor.svelte';
import type { AssetResponse } from '../lib/assets';
import type { AssetContext, AssetItem } from '../lib/assetContext';
import { ApiError } from '../lib/api';
import { uploadLimit, resetUploadLimit } from '../lib/uploadLimit.svelte';
import { settle } from './support/settle';

const mkAsset = (overrides: Partial<AssetResponse> = {}): AssetResponse => ({
  id: 1,
  version_id: 42,
  filename: 'histogram.png',
  file_size: 1024,
  mime_type: 'image/png',
  uploaded_at: '2026-05-17T12:00:00Z',
  uploaded_by: 3,
  is_referenced: false,
  ...overrides,
});

// T5a refactor: components take an AssetContext, not a versionId. Each test
// gets a fresh stub via the top-level beforeEach below; per-describe blocks
// mutate stubCtx.list/upload/remove via `.mockResolvedValue(...)` instead of
// the old `(stubCtx.list as ReturnType<typeof vi.fn>)` pattern. The wire layer
// (lib/assets.ts / lib/runAssets.ts) is tested separately; here the
// component is tested through its boundary.
function makeStubAssetContext(): AssetContext {
  return {
    kind: 'course',
    list: vi.fn<AssetContext['list']>().mockResolvedValue([]),
    upload: vi.fn<AssetContext['upload']>(),
    remove: vi.fn<AssetContext['remove']>().mockResolvedValue(undefined),
    imgSrc: (item: AssetItem) => `/assets/42/${item.filename}`,
    fileSrc: (filename: string) => `/assets/42/${filename}`,
    renderPreview: vi.fn<AssetContext['renderPreview']>().mockResolvedValue({ html: '<p>x</p>' }),
  };
}

let stubCtx: AssetContext;
let cleanup: (() => void) | null = null;

beforeEach(() => {
  stubCtx = makeStubAssetContext();
});

afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mountEditor(overrides: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const propsRef: any = $state({
    assetContext: stubCtx,
    value: '',
    readOnly: false,
    ...overrides,
  });
  const cmp = mount(MarkdownEditor, { target, props: propsRef });
  cleanup = () => unmount(cmp);
  return { cmp, target, propsRef };
}

describe('MarkdownEditor — sidebar mount', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('mounts AssetSidebar in Edit mode and unmounts it in Preview mode', async () => {
    const { target } = mountEditor();
    await settle();
    expect(target.querySelector('[data-testid="asset-sidebar"]')).toBeTruthy();
    const previewBtn = Array.from(target.querySelectorAll<HTMLElement>('button')).find(
      (b) => b.textContent === 'Preview',
    )!;
    previewBtn.click();
    flushSync();
    expect(target.querySelector('[data-testid="asset-sidebar"]')).toBeNull();
  });

  it('does NOT mount AssetSidebar in readOnly mode', async () => {
    const { target } = mountEditor({ readOnly: true });
    await settle();
    expect(target.querySelector('[data-testid="asset-sidebar"]')).toBeNull();
  });
});

describe('MarkdownEditor — click insert at cursor', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a.png', mime_type: 'image/png' }),
    ]);
  });

  it('clicking a sidebar row inserts the markdown reference at end-of-content when textarea not focused', async () => {
    const { target, propsRef } = mountEditor({ value: 'hello' });
    await settle();
    const row = target.querySelector<HTMLElement>('[data-testid="asset-row-1"]')!;
    const clickBtn = row.querySelector<HTMLElement>('.row-click')!;
    clickBtn.click();
    flushSync();
    expect(propsRef.value).toBe('hello\n![a](a.png)\n');
  });

  it('clicking a sidebar row inserts at the textarea cursor position when textarea has been focused', async () => {
    const { target, propsRef } = mountEditor({ value: 'hello world' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    ta.focus();
    ta.setSelectionRange(5, 5);
    ta.dispatchEvent(new Event('selectionchange', { bubbles: true }));
    ta.dispatchEvent(new Event('blur', { bubbles: true }));
    flushSync();
    const row = target.querySelector<HTMLElement>('[data-testid="asset-row-1"]')!;
    const clickBtn = row.querySelector<HTMLElement>('.row-click')!;
    clickBtn.click();
    flushSync();
    expect(propsRef.value).toBe('hello\n![a](a.png)\n world');
  });
});

describe('MarkdownEditor — cursorReady', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a.png', mime_type: 'image/png' }),
    ]);
  });

  it('cursorReady flips to true on textarea first focus and the banner disappears', async () => {
    const { target } = mountEditor();
    await settle();
    expect(target.querySelector('[data-testid="cursor-banner"]')).toBeTruthy();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    ta.focus();
    ta.dispatchEvent(new Event('focus', { bubbles: true }));
    flushSync();
    expect(target.querySelector('[data-testid="cursor-banner"]')).toBeNull();
  });

  it('cursorReady flips to true on first onInsert call even before textarea focus', async () => {
    const { target } = mountEditor({ value: 'hello' });
    await settle();
    expect(target.querySelector('[data-testid="cursor-banner"]')).toBeTruthy();
    const row = target.querySelector<HTMLElement>('[data-testid="asset-row-1"]')!;
    const clickBtn = row.querySelector<HTMLElement>('.row-click')!;
    clickBtn.click();
    flushSync();
    expect(target.querySelector('[data-testid="cursor-banner"]')).toBeNull();
  });
});

describe('MarkdownEditor — value prop bind:value', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('typing in the textarea updates parent value', async () => {
    const { target, propsRef } = mountEditor({ value: 'start' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    ta.value = 'changed';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(propsRef.value).toBe('changed');
  });
});

describe('MarkdownEditor — textarea drop', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  function makeDropEvent(files: File[], target: EventTarget, opts: { stopSpy?: () => void; preventSpy?: () => void } = {}) {
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files } });
    Object.defineProperty(ev, 'target', { value: target });
    if (opts.stopSpy) ev.stopPropagation = opts.stopSpy;
    if (opts.preventSpy) ev.preventDefault = opts.preventSpy;
    return ev;
  }

  it('drop on textarea uploads + inserts + bumps refreshKey', async () => {
    const uploadSpy = (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockResolvedValue(mkAsset({ filename: 'dropped.png', mime_type: 'image/png' }));
    const { target, propsRef } = mountEditor({ value: 'abc', refreshKey: 0 });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    ta.focus();
    ta.setSelectionRange(1, 1);
    ta.dispatchEvent(new Event('selectionchange', { bubbles: true }));
    flushSync();
    const stopSpy = vi.fn();
    const preventSpy = vi.fn();
    const file = new File(['x'], 'dropped.png', { type: 'image/png' });
    const ev = makeDropEvent([file], ta, { stopSpy, preventSpy });
    ta.dispatchEvent(ev);
    expect(preventSpy).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
    await settle();
    expect(uploadSpy).toHaveBeenCalledWith(file, expect.any(AbortSignal));
    expect(propsRef.value).toBe('a\n![dropped](dropped.png)\nbc');
    expect(propsRef.refreshKey).toBe(1);
  });

  it('§7.2: a drop whose upload resolves AFTER `disabled` flips true does NOT mutate value', async () => {
    // Regression for the readOnly→disabled fix (commit 6690c9e): the textarea now stays mounted
    // while the editor is disabled, so a late upload must be blocked by
    // insertAtCursor's `disabled` guard. The old readOnly path unmounted the textarea, so a late
    // insert no-op'd on `!textareaEl`; without the explicit guard this would bypass §7.2.
    let resolveUpload!: (a: AssetItem) => void;
    (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockReturnValue(new Promise<AssetItem>((r) => { resolveUpload = r; }));
    const { target, propsRef } = mountEditor({ value: 'abc', disabled: false });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'late.png', { type: 'image/png' });
    ta.dispatchEvent(makeDropEvent([file], ta));        // drop starts while unlocked → upload pending
    await settle();
    propsRef.disabled = true;                            // §7.2 lock engages mid-upload
    await settle();
    resolveUpload(mkAsset({ filename: 'late.png', mime_type: 'image/png' }));  // resolves while frozen
    await settle();
    expect(propsRef.value).toBe('abc');                 // insert blocked — markdown untouched
  });

  it('drop on textarea with no precise offset falls back to lastOffset (= end if never focused)', async () => {
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockResolvedValue(
      mkAsset({ filename: 'fb.png', mime_type: 'image/png' }),
    );
    const { target, propsRef } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'fb.png', { type: 'image/png' });
    const ev = makeDropEvent([file], ta);
    ta.dispatchEvent(ev);
    await settle();
    expect(propsRef.value).toBe('abc\n![fb](fb.png)\n');
  });

  it('textarea drop does not bubble to .edit-content (stopPropagation is effective)', async () => {
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockResolvedValue(
      mkAsset({ filename: 'bubble.png', mime_type: 'image/png' }),
    );
    const { target } = mountEditor({ value: 'x' });
    await settle();
    const wrapper = target.querySelector<HTMLElement>('.edit-content')!;
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const wrapperDropListener = vi.fn();
    wrapper.addEventListener('drop', wrapperDropListener);
    const file = new File(['x'], 'bubble.png', { type: 'image/png' });
    // Real Event with native stopPropagation (not a spy).
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ta.dispatchEvent(ev);
    expect(wrapperDropListener).not.toHaveBeenCalled();
    await settle();
    wrapper.removeEventListener('drop', wrapperDropListener);
  });
});

describe('MarkdownEditor — wrapper (.edit-content) drop', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('drop on wrapper uploads (no insert) and bumps refreshKey', async () => {
    const uploadSpy = (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockResolvedValue(mkAsset({ filename: 'wd.png', mime_type: 'image/png' }));
    const { target, propsRef } = mountEditor({ value: 'abc', refreshKey: 0 });
    await settle();
    const wrapper = target.querySelector<HTMLElement>('.edit-content')!;
    const file = new File(['x'], 'wd.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    Object.defineProperty(ev, 'target', { value: wrapper });
    const preventSpy = vi.fn();
    ev.preventDefault = preventSpy;
    wrapper.dispatchEvent(ev);
    expect(preventSpy).toHaveBeenCalled();
    await settle();
    expect(uploadSpy).toHaveBeenCalledWith(file, expect.any(AbortSignal));
    expect(propsRef.value).toBe('abc');
    expect(propsRef.refreshKey).toBe(1);
  });
});

describe('MarkdownEditor — re-entrancy guard', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('a second textarea drop while uploading is rejected (uploadAsset called once)', async () => {
    let resolveFirst: (a: AssetResponse) => void = () => {};
    const firstPromise = new Promise<AssetResponse>((r) => { resolveFirst = r; });
    const uploadSpy = (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce(mkAsset({ filename: 'second.png' }));
    const { target } = mountEditor({ value: '' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const f1 = new File(['x'], 'first.png', { type: 'image/png' });
    const f2 = new File(['y'], 'second.png', { type: 'image/png' });
    const ev1 = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev1, 'dataTransfer', { value: { files: [f1] } });
    ev1.preventDefault = vi.fn(); ev1.stopPropagation = vi.fn();
    ta.dispatchEvent(ev1);
    flushSync();
    const ev2 = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev2, 'dataTransfer', { value: { files: [f2] } });
    const ev2Prevent = vi.fn();
    const ev2Stop = vi.fn();
    ev2.preventDefault = ev2Prevent;
    ev2.stopPropagation = ev2Stop;
    ta.dispatchEvent(ev2);
    flushSync();
    expect(ev2Prevent).toHaveBeenCalled();
    expect(ev2Stop).toHaveBeenCalled();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    resolveFirst(mkAsset({ filename: 'first.png' }));
    await settle();
  });
});

describe('MarkdownEditor — multi-file batch with mid-error', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('batch halts on mid-loop error and writes uploadError with stoppedAt', async () => {
    (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(mkAsset({ filename: '1.png' }))
      .mockResolvedValueOnce(mkAsset({ filename: '2.png' }))
      .mockRejectedValueOnce(new ApiError(400, 'File size 999 exceeds max 100'))
      .mockResolvedValueOnce(mkAsset({ filename: '4.png' }));
    const { target } = mountEditor({ value: '' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const files = [1, 2, 3, 4].map(
      (n) => new File(['x'], `${n}.png`, { type: 'image/png' }),
    );
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    // Drain ~3 await chains: one per uploadOne invocation. Each iteration =
    // uploadOne's await + $bindable propagation + outer-loop continuation.
    for (let i = 0; i < 8; i++) {
      await settle();
    }
    const err = target.querySelector('[data-testid="upload-error"]');
    expect(err?.textContent).toContain('Upload stopped at file 3 of 4');
    expect(err?.textContent).toContain('File size 999 exceeds max 100');
  });
});

describe('MarkdownEditor — 409 duplicate upload rename hint', () => {
  it.each(['version', 'run'])('409 from uploadAsset in textarea drop surfaces the rename hint appended to the server detail (%s files)', async (kind) => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ApiError(409, `Asset 'foo.png' already exists in this ${kind}`),
    );
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'foo.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    const err = target.querySelector('[data-testid="upload-error"]');
    expect(err?.textContent).toContain(`Asset 'foo.png' already exists in this ${kind}`);
    expect(err?.textContent).toContain('Rename the file on disk and re-upload.');
  });

  it('thrown plain object with .detail is surfaced (full spec fallback chain)', async () => {
    // Codex round-2 finding: spec line 260 is `String(e?.detail ?? e?.message ?? e)`.
    // The first round of fix handled `Error.message` but not plain objects
    // with a `.detail` key, which would render as "[object Object]".
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce({
      detail: 'plain-object detail from non-Error throw',
    });
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'x.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    const err = target.querySelector('[data-testid="upload-error"]');
    expect(err?.textContent).toContain('plain-object detail from non-Error throw');
    expect(err?.textContent).not.toContain('[object Object]');
  });

  it('non-ApiError Error.message is surfaced in uploadError detail (not "Upload failed")', async () => {
    // Codex T5a finding: spec line 260 uses `String(e?.detail ?? e?.message ?? e)`
    // for the upload-error detail. A plain Error with a meaningful .message
    // should reach the UI, not get collapsed to a generic "Upload failed".
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('boom: assetContext exploded'),
    );
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'x.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    const err = target.querySelector('[data-testid="upload-error"]');
    expect(err?.textContent).toContain('boom: assetContext exploded');
    expect(err?.textContent).not.toContain('Upload failed');
  });

  it('a 409 that is not the duplicate name shows the sentence without the rename hint', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ApiError(409, 'Cannot change files in archived versions'),
    );
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    const err = target.querySelector('[data-testid="upload-error"]');
    expect(err?.textContent).toContain('Cannot change files in archived versions');
    expect(err?.textContent).not.toContain('Rename the file on disk and re-upload.');
  });

  it('non-409 errors do NOT append the rename hint', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ApiError(400, 'Extension not allowed'),
    );
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    // An allowed name: the browser now refuses a .exe before the server sees
    // it (review t4-r12), and this is the server's refusal.
    const file = new File(['x'], 'bad.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    const err = target.querySelector('[data-testid="upload-error"]');
    expect(err?.textContent).toContain('Extension not allowed');
    expect(err?.textContent).not.toContain('Rename the file on disk and re-upload.');
  });

  it("a proxy's 413 (no sentence) says the server's upload limit, never a blank banner (Settings D11a)", async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new ApiError(413, ''));
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'big.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent).toContain("This file is over the server's upload limit.");
  });
});

// The user's call (2026-11-13): a drop onto the text area is checked against
// the saved limit too, like the sidebar's (Settings D11b).
describe('MarkdownEditor — the upload limit on a drop', () => {
  afterEach(() => resetUploadLimit());

  function sized(name: string, mb: number): File {
    const f = new File(['x'], name, { type: 'image/png' });
    Object.defineProperty(f, 'size', { value: mb * 1024 * 1024 });
    return f;
  }
  function drop(on: HTMLElement, files: File[]): void {
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    // The real stopPropagation: a text-area drop must not reach the box's.
    Object.defineProperty(ev, 'dataTransfer', { value: { files } });
    on.dispatchEvent(ev);
  }
  async function settleDrop(): Promise<void> {
    await settle();
  }

  it('a file over the limit dropped on the text area is not uploaded, and says so', async () => {
    uploadLimit.mb = 50;
    const uploadSpy = stubCtx.upload as ReturnType<typeof vi.fn>;
    const { target, propsRef } = mountEditor({ value: 'abc' });
    await settleDrop();
    drop(target.querySelector<HTMLTextAreaElement>('textarea')!, [sized('big.png', 60)]);
    await settleDrop();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(propsRef.value).toBe('abc');
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent).toContain('big.png is over the 50 MB limit.');
  });

  it('one file over the limit in a drop of several on the editor uploads none', async () => {
    uploadLimit.mb = 50;
    const uploadSpy = stubCtx.upload as ReturnType<typeof vi.fn>;
    const { target } = mountEditor({ value: 'abc' });
    await settleDrop();
    drop(target.querySelector<HTMLElement>('.edit-content')!, [sized('small.png', 1), sized('big.png', 60)]);
    await settleDrop();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent)
      .toContain('Nothing was uploaded. big.png is over the 50 MB limit.');
  });

  it('a file of a type not allowed is not uploaded either, and every reason shows', async () => {
    uploadLimit.mb = 50;
    const uploadSpy = stubCtx.upload as ReturnType<typeof vi.fn>;
    const { target } = mountEditor({ value: 'abc' });
    await settleDrop();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    drop(ta, [sized('tool.exe', 1)]);
    await settleDrop();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent).toContain('tool.exe: extension not allowed.');
    drop(target.querySelector<HTMLElement>('.edit-content')!, [sized('a.png', 1), sized('big.png', 60), sized('tool.exe', 1)]);
    await settleDrop();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent)
      .toContain('Nothing was uploaded. big.png is over the 50 MB limit. tool.exe: extension not allowed.');
  });

  it('a drop over the limit while an upload runs flashes, like any drop then, with no error', async () => {
    uploadLimit.mb = 50;
    let finish: (a: AssetResponse) => void = () => {};
    const uploadSpy = (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise<AssetResponse>((r) => { finish = r; }));
    const { target } = mountEditor({ value: '' });
    await settleDrop();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    drop(ta, [sized('first.png', 1)]);
    flushSync();
    expect(target.querySelector('.edit-content')!.classList.contains('flash')).toBe(false);
    drop(ta, [sized('big.png', 60)]);
    flushSync();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(target.querySelector('.edit-content')!.classList.contains('flash')).toBe(true);
    expect(target.querySelector('[data-testid="upload-error"]')).toBeNull();
    finish(mkAsset({ filename: 'first.png' }));
    await settleDrop();
  });

  it('a file at the limit, or any file while the limit is unknown, uploads', async () => {
    const uploadSpy = (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockResolvedValue(mkAsset({ filename: 'ok.png', mime_type: 'image/png' }));
    const { target } = mountEditor({ value: '' });
    await settleDrop();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    drop(ta, [sized('huge.png', 500)]);
    await settleDrop();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    uploadLimit.mb = 50;
    drop(ta, [sized('ok.png', 50)]);
    await settleDrop();
    expect(uploadSpy).toHaveBeenCalledTimes(2);
    expect(target.querySelector('[data-testid="upload-error"]')).toBeNull();
  });
});

describe('MarkdownEditor — sidebar drop suppression', () => {
  it('drop on sidebar drop-zone does NOT bubble to <aside> (drop-zone stopPropagation works)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockResolvedValue(
      mkAsset({ filename: 'dz.png', mime_type: 'image/png' }),
    );
    const { target } = mountEditor({ value: 'x' });
    await settle();
    const aside = target.querySelector<HTMLElement>('[data-testid="asset-sidebar"]')!;
    const dropZone = target.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    // Listener on the aside — between drop-zone and wrapper. Only fires if
    // the drop-zone's stopPropagation is missing. (The aside's own
    // stopPropagation would catch the event before .edit-content, so a
    // wrapper-level listener can't distinguish drop-zone vs aside stops.)
    const asideDropListener = vi.fn();
    aside.addEventListener('drop', asideDropListener);
    const file = new File(['x'], 'dz.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    dropZone.dispatchEvent(ev);
    expect(asideDropListener).not.toHaveBeenCalled();
    await settle();
    aside.removeEventListener('drop', asideDropListener);
  });

  it('drop directly on <aside> (catch-all path) does NOT bubble to .edit-content wrapper (aside stopPropagation works)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockResolvedValue(
      mkAsset({ filename: 'as.png', mime_type: 'image/png' }),
    );
    const { target } = mountEditor({ value: 'x' });
    await settle();
    const wrapper = target.querySelector<HTMLElement>('.edit-content')!;
    const aside = target.querySelector<HTMLElement>('[data-testid="asset-sidebar"]')!;
    const wrapperDropListener = vi.fn();
    wrapper.addEventListener('drop', wrapperDropListener);
    const file = new File(['x'], 'as.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    aside.dispatchEvent(ev);
    expect(wrapperDropListener).not.toHaveBeenCalled();
    await settle();
    wrapper.removeEventListener('drop', wrapperDropListener);
  });
});

describe('MarkdownEditor — shared uploadProgress visible in sidebar', () => {
  it('uploadProgress written by textarea drop renders in AssetSidebar progress row', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    let resolveFirst: (a: AssetResponse) => void = () => {};
    const firstPending = new Promise<AssetResponse>((r) => { resolveFirst = r; });
    (stubCtx.upload as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(firstPending)
      .mockResolvedValueOnce(mkAsset({ filename: 'progress2.png' }));
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const files = [
      new File(['x'], 'progress.png', { type: 'image/png' }),
      new File(['y'], 'progress2.png', { type: 'image/png' }),
    ];
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    // Drain the synchronous part of runMarkdownEditorUpload, but the await
    // on uploadAsset for the first file is still pending.
    await settle();
    // Sidebar should now render the in-flight progress row with current=1, total=2.
    const progress = target.querySelector('[data-testid="upload-progress"]');
    expect(progress).toBeTruthy();
    expect(progress?.textContent).toContain('progress.png');
    expect(progress?.textContent).toContain('1');  // current
    expect(progress?.textContent).toContain('2');  // total
    // Cleanup: resolve first upload and drain.
    resolveFirst(mkAsset({ filename: 'progress.png' }));
    await settle();
  });
});

describe('MarkdownEditor — Edit→Preview mid-upload race', () => {
  it('switching to Preview while upload is in flight does not crash; refreshKey still bumps on success', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    let resolveUpload: (a: AssetResponse) => void = () => {};
    const pending = new Promise<AssetResponse>((r) => { resolveUpload = r; });
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending);
    const { target, propsRef } = mountEditor({ value: 'abc', refreshKey: 0 });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const file = new File(['x'], 'race.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    ev.preventDefault = vi.fn(); ev.stopPropagation = vi.fn();
    ta.dispatchEvent(ev);
    await settle();
    // Switch to Preview while the upload is pending. This unmounts the
    // textarea (and the sidebar) — textareaEl becomes null. The next
    // resolve must not crash on insertAtCursor.
    const previewBtn = Array.from(target.querySelectorAll<HTMLElement>('button')).find(
      (b) => b.textContent === 'Preview',
    )!;
    previewBtn.click();
    flushSync();
    // Resolve the upload. Inside onEachSuccess, insertAtCursor is called
    // with textareaEl null — the guard returns silently, refreshKey++ still
    // executes on the line after onEachSuccess.
    resolveUpload(mkAsset({ filename: 'race.png' }));
    await settle();
    // Should not have crashed (we got here), and refreshKey was bumped.
    expect(propsRef.refreshKey).toBe(1);
  });
});

describe('MarkdownEditor — window-level file-drop navigation guard', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('window-level file drop has preventDefault called while editor is mounted', async () => {
    mountEditor();
    await settle();
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['Files'], files: [] } });
    const preventSpy = vi.fn();
    ev.preventDefault = preventSpy;
    window.dispatchEvent(ev);
    expect(preventSpy).toHaveBeenCalled();
  });

  it('window-level dragover with files has preventDefault called while editor is mounted', async () => {
    mountEditor();
    await settle();
    const ev = new Event('dragover', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['Files'], files: [] } });
    const preventSpy = vi.fn();
    ev.preventDefault = preventSpy;
    window.dispatchEvent(ev);
    expect(preventSpy).toHaveBeenCalled();
  });

  it('non-file drags pass through (no preventDefault) — guard does not block URL or text drags', async () => {
    mountEditor();
    await settle();
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['text/uri-list'], files: [] } });
    const preventSpy = vi.fn();
    ev.preventDefault = preventSpy;
    window.dispatchEvent(ev);
    expect(preventSpy).not.toHaveBeenCalled();
  });

  it('guard is removed when editor unmounts (no leak across pages)', async () => {
    const { cmp } = mountEditor();
    await settle();
    unmount(cmp);
    cleanup = null; // prevent afterEach from unmounting again
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['Files'], files: [] } });
    const preventSpy = vi.fn();
    ev.preventDefault = preventSpy;
    window.dispatchEvent(ev);
    expect(preventSpy).not.toHaveBeenCalled();
  });
});

describe('MarkdownEditor — plain (Slice-5b D6)', () => {
  it('shows the source as text with no tabs, no sidebar and no /render call', async () => {
    const { target } = mountEditor({ value: '# Title\n$x^2$', plain: true });
    await settle();
    expect(target.querySelector('[data-testid="markdown-plain"]')!.textContent).toBe('# Title\n$x^2$');
    expect(target.querySelector('.tabs')).toBeNull();
    expect(target.querySelector('[data-testid="asset-sidebar"]')).toBeNull();
    expect(target.querySelector('textarea')).toBeNull();
    expect(stubCtx.renderPreview).not.toHaveBeenCalled();
  });

  it('wins over readOnly: still no /render call', async () => {
    mountEditor({ value: 'x', plain: true, readOnly: true });
    await settle();
    expect(stubCtx.renderPreview).not.toHaveBeenCalled();
  });
});

describe('MarkdownEditor — ariaLabel (Slice-5b R10)', () => {
  it('names the textarea', () => {
    const { target } = mountEditor({ ariaLabel: 'Content' });
    flushSync();
    expect(target.querySelector('textarea')!.getAttribute('aria-label')).toBe('Content');
  });
});

describe('MarkdownEditor — frozen (Slice-5b D10)', () => {
  it('makes the textarea readonly without blurring it', async () => {
    const { target, propsRef } = mountEditor({ value: 'abc' });
    flushSync();
    const ta = target.querySelector('textarea')!;
    ta.focus();
    propsRef.frozen = true;
    flushSync();
    expect(ta.hasAttribute('readonly')).toBe(true);
    expect(ta.disabled).toBe(false);
    expect(document.activeElement).toBe(ta);
  });

  it('blocks a textarea drop: no upload, no insert', async () => {
    const { target } = mountEditor({ value: 'abc', frozen: true });
    flushSync();
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    target.querySelector('textarea')!.dispatchEvent(ev);
    await settle();
    expect(stubCtx.upload).not.toHaveBeenCalled();
  });

  it('disables sidebar inserts and the drop zone', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1 })]);
    const { target } = mountEditor({ value: '', frozen: true });
    await settle();
    expect(target.querySelector<HTMLButtonElement>('.row-click')!.disabled).toBe(true);
    expect(target.querySelector('[data-testid="drop-zone"]')!.classList.contains('disabled')).toBe(true);
  });

  it('keeps the tabs usable', async () => {
    const { target } = mountEditor({ value: 'abc', frozen: true });
    flushSync();
    const preview = target.querySelector<HTMLButtonElement>('button[data-action="preview"]')!;
    expect(preview.disabled).toBe(false);
    preview.click();
    await settle();
    expect(stubCtx.renderPreview).toHaveBeenCalledWith('abc');
  });
});

describe('MarkdownEditor — noAssets (5d D11)', () => {
  it('noAssets: no sidebar, no upload on drop, and a window file drop never navigates', async () => {
    const { target } = mountEditor({ value: 'x', noAssets: true });
    await settle();
    expect(target.querySelector('[data-testid="asset-sidebar"]')).toBeNull();
    expect(target.querySelector('textarea')).not.toBeNull();
    const file = new File(['a'], 'a.png', { type: 'image/png' });
    const drop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    target.querySelector('textarea')!.dispatchEvent(drop);
    await settle();
    expect(stubCtx.upload).not.toHaveBeenCalled();
    const winDrop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(winDrop, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    window.dispatchEvent(winDrop);
    expect(winDrop.defaultPrevented).toBe(true);
  });
});

describe('MarkdownEditor — preview variant (Polish 2 D51)', () => {
  it.each([
    [undefined, 'pv-page', false],
    ['page', 'pv-page', false],
    ['prompt', 'pv-prompt', true],
    ['explanation', 'pv-explanation', true],
  ])('variant %s: the preview is prose with %s (compact: %s); external links open in a new tab, page links stay', async (variant, cls, compact) => {
    (stubCtx.renderPreview as ReturnType<typeof vi.fn>).mockResolvedValue({ html: `<p><a href="https://example.org/p">x</a> <a href="${location.origin}/courses/x">y</a></p>` });
    const { target } = mountEditor(variant === undefined ? { readOnly: true } : { readOnly: true, variant });
    await vi.waitFor(() => expect(target.querySelector('.preview a')).not.toBeNull());
    const preview = target.querySelector('.preview')!;
    expect(preview.classList.contains('prose')).toBe(true);
    expect(preview.classList.contains(cls)).toBe(true);
    expect(preview.classList.contains('compact')).toBe(compact);
    expect(preview.querySelector('a[href="https://example.org/p"]')!.getAttribute('target')).toBe('_blank');
    // D58: inside the editor a Mathion page link stays in the tab, where DirtyGuard covers unsaved work.
    expect(preview.querySelector(`a[href="${location.origin}/courses/x"]`)!.hasAttribute('target')).toBe(false);
  });
});

describe('MarkdownEditor — a named card when there is no field to name', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('plain: the card is a group named by ariaLabel', () => {
    const { target } = mountEditor({ plain: true, value: 'x', ariaLabel: 'Content' });
    flushSync();
    const card = target.querySelector('.md-card')!;
    expect(card.getAttribute('role')).toBe('group');
    expect(card.getAttribute('aria-label')).toBe('Content');
  });

  it('read-only: the card is a group named by ariaLabel', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ html: '<p>x</p>' }), { status: 200, headers: { 'content-type': 'application/json' } })));
    try {
      const { target } = mountEditor({ readOnly: true, value: 'x', ariaLabel: 'Content' });
      await settle();
      const card = target.querySelector('.md-card')!;
      expect(card.getAttribute('role')).toBe('group');
      expect(card.getAttribute('aria-label')).toBe('Content');
    } finally { vi.unstubAllGlobals(); }
  });

  it('editing: the textarea carries the name, the card has no role', async () => {
    const { target } = mountEditor({ value: 'x', ariaLabel: 'Content' });
    await settle();
    const card = target.querySelector('.md-card')!;
    expect(card.hasAttribute('role')).toBe(false);
    expect(card.hasAttribute('aria-label')).toBe(false);
    expect(target.querySelector('textarea')?.getAttribute('aria-label')).toBe('Content');
  });
});

describe('MarkdownEditor math preview (math plan T7)', () => {
  it('preview keeps the error span and its reason title', async () => {
    vi.mocked(stubCtx.renderPreview).mockResolvedValue({ html: '<p><span class="math-error" title="unknown command `\\foo`">$\\foo$</span></p>' });
    const { target } = mountEditor({ readOnly: true });
    await vi.waitFor(() => expect(target.querySelector('.preview .math-error')?.getAttribute('title')).toBe('unknown command `\\foo`'));
  });
});

describe('MarkdownEditor — a disabled version', () => {
  it('readOnly with fallbackHtml shows that HTML when the render fails', async () => {
    (stubCtx.renderPreview as ReturnType<typeof vi.fn>).mockRejectedValue(new ApiError(422, 'Unknown asset'));
    const { target } = mountEditor({ readOnly: true, value: 'x', fallbackHtml: '<p>Saved copy</p>' });
    await settle();
    const pv = target.querySelector('.preview')!;
    expect(pv.textContent).toBe('Saved copy');
    expect(pv.classList.contains('err')).toBe(false);
  });

  it('a failed upload calls onRefused with the error', async () => {
    const refusal = new ApiError(403, 'Run version is disabled');
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(refusal);
    const onRefused = vi.fn();
    const { target } = mountEditor({ value: 'abc', onRefused });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    ta.dispatchEvent(ev);
    await settle();
    expect(onRefused).toHaveBeenCalledWith(refusal);
  });

  it('an upload refused after the editor closed still reaches onRefused', async () => {
    const refusal = new ApiError(403, 'Run version is disabled');
    let reject!: (e: unknown) => void;
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((_r, j) => { reject = j; }));
    const onRefused = vi.fn();
    const { target } = mountEditor({ value: 'abc', onRefused });
    await settle();
    const ta = target.querySelector<HTMLTextAreaElement>('textarea')!;
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    ta.dispatchEvent(ev);
    await settle();
    cleanup?.();
    cleanup = null;
    reject(refusal);
    await settle();
    expect(onRefused).toHaveBeenCalledWith(refusal);
  });

  it('a sidebar batch stops when the editor closes between files', async () => {
    (stubCtx.upload as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mkAsset({ id: 7, filename: 'a.png' }) });
    let listed!: (v: AssetResponse[]) => void;
    const { target } = mountEditor({ value: 'abc' });
    await settle();
    (stubCtx.list as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise((r) => { listed = r; }));
    const zone = target.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [
      new File(['x'], 'a.png', { type: 'image/png' }), new File(['y'], 'b.png', { type: 'image/png' })] } });
    zone.dispatchEvent(ev);
    await settle();
    expect(stubCtx.upload).toHaveBeenCalledTimes(1);
    cleanup?.();
    cleanup = null;
    listed([]);
    await settle();
    expect(stubCtx.upload).toHaveBeenCalledTimes(1);
  });

  it('a read-only card asked to take focus does, so a keyboard can scroll it', async () => {
    const { target } = mountEditor({ readOnly: true, value: 'x', ariaLabel: 'Assignment', scrollFocus: true });
    await settle();
    const card = target.querySelector<HTMLElement>('.md-card')!;
    expect(card.getAttribute('tabindex')).toBe('0');
    expect(card.getAttribute('aria-label')).toBe('Assignment');
  });

  it('a read-only card is no Tab stop unless asked (the course editor)', async () => {
    const { target } = mountEditor({ readOnly: true, value: 'x', ariaLabel: 'Content' });
    await settle();
    expect(target.querySelector('.md-card')!.hasAttribute('tabindex')).toBe(false);
  });
});
