import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import AssetSidebar from '../components/editor/AssetSidebar.svelte';
import { uploadLimit, resetUploadLimit } from '../lib/uploadLimit.svelte';
import type { AssetResponse } from '../lib/assets';
import type { AssetContext, AssetItem } from '../lib/assetContext';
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

// T5a refactor: sidebar takes an AssetContext + injected onUploadFile, not a
// versionId. Each test gets a fresh stub; per-describe blocks mutate
// stubCtx.list/remove via `.mockResolvedValue(...)`.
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

function mountSidebar(overrides: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props = {
    assetContext: stubCtx,
    onInsert: vi.fn(),
    onUploadFile: vi.fn<(file: File, batch?: { current: number; total: number }) => Promise<AssetItem | null>>(),
    refreshKey: 0,
    cursorReady: false,
    uploading: false,
    uploadProgress: null,
    uploadError: null,
    ...overrides,
  };
  const cmp = mount(AssetSidebar, { target, props });
  cleanup = () => unmount(cmp);
  return { cmp, target, props };
}

describe('AssetSidebar — list render', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a.png', mime_type: 'image/png' }),
      mkAsset({ id: 2, filename: 'b.pdf', mime_type: 'application/pdf', is_referenced: true }),
    ]);
  });

  it('renders rows for each asset returned by listAssets on mount', async () => {
    const { target } = mountSidebar();
    await settle();
    await settle();
    expect(target.querySelector('[data-testid="asset-row-1"]')).toBeTruthy();
    expect(target.querySelector('[data-testid="asset-row-2"]')).toBeTruthy();
  });

  it('renders [data-testid="loading-indicator"] before listAssets resolves', async () => {
    // Use a deferred promise to keep listAssets pending. The component's
    // onMount fires listAssets; the loading state is true until the promise
    // resolves.
    let resolveList: (assets: AssetResponse[]) => void = () => {};
    const pending = new Promise<AssetResponse[]>((r) => { resolveList = r; });
    (stubCtx.list as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending);
    const { target } = mountSidebar();
    flushSync();
    expect(target.querySelector('[data-testid="loading-indicator"]')).toBeTruthy();
    // Resolve the mock so afterEach cleanup doesn't hang on an unresolved fetch
    resolveList([]);
    await settle();
  });

  it('shows the "used" badge when is_referenced is true and hides it otherwise', async () => {
    const { target } = mountSidebar();
    await settle();
    const row1 = target.querySelector('[data-testid="asset-row-1"]')!;
    const row2 = target.querySelector('[data-testid="asset-row-2"]')!;
    expect(row1.querySelector('[data-testid="used-badge"]')).toBeNull();
    expect(row2.querySelector('[data-testid="used-badge"]')).toBeTruthy();
  });
});

describe('AssetSidebar — first-time banner', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('renders the canonical banner literal when cursorReady is false', async () => {
    const { target } = mountSidebar({ cursorReady: false });
    await settle();
    const banner = target.querySelector('[data-testid="cursor-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain(
      'Click in the editor to position the cursor, or new assets will be appended to the end.',
    );
  });

  it('hides the banner when cursorReady is true', async () => {
    const { target } = mountSidebar({ cursorReady: true });
    await settle();
    expect(target.querySelector('[data-testid="cursor-banner"]')).toBeNull();
  });
});

describe('AssetSidebar — click to insert', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a.png', mime_type: 'image/png' }),
    ]);
  });

  it('clicking a row calls onInsert with server filename and mime_type', async () => {
    const onInsert = vi.fn();
    const { target } = mountSidebar({ onInsert });
    await settle();
    const row = target.querySelector<HTMLElement>('[data-testid="asset-row-1"]')!;
    const clickBtn = row.querySelector<HTMLElement>('.row-click')!;
    clickBtn.click();
    // Sidebar now emits a formatted ref snippet (formatRef applies the
    // image-vs-link template + leading/trailing newlines).
    expect(onInsert).toHaveBeenCalledWith('\n![a](a.png)\n');
  });
});

describe('AssetSidebar — empty list', () => {
  it('renders the no-assets prompt when listAssets returns []', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const { target } = mountSidebar();
    await settle();
    expect(target.textContent).toContain('No assets yet');
  });
});

describe('AssetSidebar — refreshKey triggers re-fetch', () => {
  it('changing refreshKey re-invokes listAssets', async () => {
    const spy = (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const target = document.createElement('div');
    document.body.appendChild(target);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const propsRef: any = $state({
      assetContext: stubCtx,
      onInsert: vi.fn(),
      onUploadFile: vi.fn(),
      refreshKey: 0,
      cursorReady: false,
      uploading: false,
      uploadProgress: null,
      uploadError: null,
    });
    const cmp = mount(AssetSidebar, { target, props: propsRef });
    cleanup = () => unmount(cmp);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
    propsRef.refreshKey = 1;
    flushSync();
    await settle();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('changing assetContext refetches against the new context (covers same-page version swap)', async () => {
    // Codex T5a finding: the item editor derives its asset context from `vid`.
    // If the router swaps `versionId` without remounting (same-page navigation
    // between two items of different versions), the sidebar must refetch
    // against the new context — otherwise it shows the old version's assets.
    const ctxA = makeStubAssetContext();
    const ctxB = makeStubAssetContext();
    (ctxA.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a-only.png' }),
    ]);
    (ctxB.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 2, filename: 'b-only.png' }),
    ]);
    const target = document.createElement('div');
    document.body.appendChild(target);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const propsRef: any = $state({
      assetContext: ctxA,
      onInsert: vi.fn(),
      onUploadFile: vi.fn(),
      refreshKey: 0,
      cursorReady: false,
      uploading: false,
      uploadProgress: null,
      uploadError: null,
    });
    const cmp = mount(AssetSidebar, { target, props: propsRef });
    cleanup = () => unmount(cmp);
    await settle();
    expect((ctxA.list as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[data-testid="asset-row-1"]')).toBeTruthy();
    propsRef.assetContext = ctxB;
    flushSync();
    await settle();
    expect((ctxB.list as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[data-testid="asset-row-2"]')).toBeTruthy();
    expect(target.querySelector('[data-testid="asset-row-1"]')).toBeNull();
  });
});

describe('AssetSidebar — uploadProgress + uploadError rendering', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('renders "Uploading file N of M: <filename>" when uploadProgress is non-null', async () => {
    const { target } = mountSidebar({
      uploadProgress: { current: 2, total: 5, filename: 'foo.png' },
    });
    await settle();
    const row = target.querySelector('[data-testid="upload-progress"]');
    expect(row?.textContent).toContain('Uploading file 2 of 5');
    expect(row?.textContent).toContain('foo.png');
  });

  it('renders "Upload stopped at file N of M: <detail>" when uploadError has stoppedAt', async () => {
    const { target } = mountSidebar({
      uploadError: { detail: 'File size 10485761 exceeds max 10485760', stoppedAt: { n: 3, m: 5 } },
    });
    await settle();
    const err = target.querySelector('[data-testid="upload-error"]')!;
    expect(err.textContent).toContain('Upload stopped at file 3 of 5');
    expect(err.textContent).toContain('File size 10485761 exceeds max 10485760');
  });

  it('clicking the × dismiss button writes uploadError = null through $bindable', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const propsRef: any = $state({
      assetContext: stubCtx,
      onInsert: vi.fn(),
      onUploadFile: vi.fn(),
      refreshKey: 0,
      cursorReady: false,
      uploading: false,
      uploadProgress: null,
      uploadError: { detail: 'Boom', stoppedAt: undefined },
    });
    const target = document.createElement('div');
    document.body.appendChild(target);
    const cmp = mount(AssetSidebar, { target, props: propsRef });
    cleanup = () => unmount(cmp);
    await settle();
    const dismiss = target.querySelector<HTMLElement>('[data-testid="upload-error-dismiss"] button')!;
    dismiss.click();
    flushSync();
    expect(propsRef.uploadError).toBe(null);
  });
});

describe('AssetSidebar — drop on sidebar', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('drop on the drop zone calls stopPropagation synchronously and invokes onUploadFile', async () => {
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'dropped.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    const dropZone = target.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    const stopSpy = vi.fn();
    const preventSpy = vi.fn();
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [new File(['x'], 'dropped.png', { type: 'image/png' })] },
    });
    dropEvent.stopPropagation = stopSpy;
    dropEvent.preventDefault = preventSpy;
    dropZone.dispatchEvent(dropEvent);
    // stopPropagation must be called BEFORE the async upload — verify it
    // was already called immediately after dispatchEvent returned.
    expect(preventSpy).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
    await settle();
    expect(onUploadFile).toHaveBeenCalledWith(expect.any(File), { current: 1, total: 1 });
  });

  it('drop on the root <aside> outside the drop zone also uploads (root-level handler)', async () => {
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'rooted.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    const aside = target.querySelector<HTMLElement>('aside[data-testid="asset-sidebar"]')!;
    const stopSpy = vi.fn();
    const preventSpy = vi.fn();
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [new File(['x'], 'rooted.png', { type: 'image/png' })] },
    });
    dropEvent.stopPropagation = stopSpy;
    dropEvent.preventDefault = preventSpy;
    aside.dispatchEvent(dropEvent);
    expect(preventSpy).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
    await settle();
    expect(onUploadFile).toHaveBeenCalledWith(expect.any(File), { current: 1, total: 1 });
  });
});

describe('AssetSidebar — file picker', () => {
  it('selecting a file via the picker invokes onUploadFile', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'picked.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    const input = target.querySelector<HTMLInputElement>('[data-testid="file-picker"]')!;
    const file = new File(['x'], 'picked.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(onUploadFile).toHaveBeenCalledWith(file, { current: 1, total: 1 });
  });
});

describe('AssetSidebar — delete UI', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a.png', is_referenced: false }),
      mkAsset({ id: 2, filename: 'b.pdf', is_referenced: true }),
    ]);
  });

  it('a referenced row shows `used` and a disabled trash with the in-use reason (R2)', async () => {
    const { target } = mountSidebar();
    await settle();
    const t1 = target.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!;
    const t2 = target.querySelector<HTMLButtonElement>('[data-testid="asset-row-2"] [data-testid="delete-trash"] button')!;
    expect(t1.disabled).toBe(false);
    expect(t1.title).toBe('Remove asset');
    expect(t2.disabled).toBe(true);
    expect(t2.title).toBe('Remove asset — still referenced in this version');
    // The reason is in the name too: a title alone is not read with a disabled button.
    expect(t2.getAttribute('aria-label')).toBe('Remove asset — still referenced in this version: b.pdf');
    expect(t1.getAttribute('aria-label')).toBe('Delete a.png');
    expect(target.querySelector('[data-testid="asset-row-2"] [data-testid="used-badge"]')!.textContent).toBe('used');
  });

  it('trash → confirm → deleteAsset called and list refreshes', async () => {
    const deleteSpy = (stubCtx.remove as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        mkAsset({ id: 1, filename: 'a.png', is_referenced: false }),
        mkAsset({ id: 2, filename: 'b.pdf', is_referenced: true }),
      ])
      .mockResolvedValueOnce([mkAsset({ id: 2, filename: 'b.pdf', is_referenced: true })]);
    const { target } = mountSidebar();
    await settle();
    const trash = target.querySelector<HTMLElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!;
    trash.click();
    flushSync();
    const confirm = target.querySelector<HTMLElement>('.inline-confirm button.confirm')!;
    confirm.click();
    await settle();
    expect(deleteSpy).toHaveBeenCalledWith(1);
    expect(target.querySelector('[data-testid="asset-row-1"]')).toBeNull();
    expect(target.querySelector('[data-testid="asset-row-2"]')).toBeTruthy();
  });

  it('404 on delete (race) surfaces inline error + refreshes the list', async () => {
    const { ApiError } = await import('../lib/api');
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockRejectedValue(new ApiError(404, 'Asset not found'));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        mkAsset({ id: 1, filename: 'a.png', is_referenced: false }),
        mkAsset({ id: 2, filename: 'b.pdf', is_referenced: true }),
      ])
      .mockResolvedValueOnce([mkAsset({ id: 2, filename: 'b.pdf', is_referenced: true })]);
    const { target } = mountSidebar();
    await settle();
    const trash = target.querySelector<HTMLElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!;
    trash.click();
    flushSync();
    const confirm = target.querySelector<HTMLElement>('.inline-confirm button.confirm')!;
    confirm.click();
    await settle();
    const err = target.querySelector('[data-testid="delete-error"]');
    expect(err?.textContent).toContain('Asset not found');
    expect(target.querySelector('[data-testid="asset-row-1"]')).toBeNull();
  });

  it('the question stays, busy, while the delete is in flight (re-entrancy guard, R54)', async () => {
    let resolveDelete!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise<void>((resolve) => { resolveDelete = () => resolve(); })
    );
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        mkAsset({ id: 1, filename: 'a.png', is_referenced: false }),
      ])
      .mockResolvedValueOnce([]);
    const { target } = mountSidebar();
    await settle();
    const trash = target.querySelector<HTMLElement>('[data-testid="delete-trash"] button')!;
    trash.click();
    flushSync();
    const confirm = target.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!;
    confirm.click();
    flushSync();
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    confirm.click();
    expect(stubCtx.remove).toHaveBeenCalledTimes(1);
    resolveDelete();
    await settle();
  });

  it('cross-row delete race: row1 completion does not clear row2 confirm pair', async () => {
    // Two deferred delete promises so we control ordering precisely.
    let resolveDelete1!: () => void;
    let resolveDelete2!: () => void;
    const deleteMock = (stubCtx.remove as ReturnType<typeof vi.fn>)
      .mockImplementationOnce(() => new Promise<void>((r) => { resolveDelete1 = () => r(); }))
      .mockImplementationOnce(() => new Promise<void>((r) => { resolveDelete2 = () => r(); }));

    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        mkAsset({ id: 1, filename: 'a.png', is_referenced: false }),
        mkAsset({ id: 2, filename: 'b.png', is_referenced: false }),
      ])
      // After row1 delete resolves, list still has row2.
      .mockResolvedValueOnce([mkAsset({ id: 2, filename: 'b.png', is_referenced: false })])
      // After row2 delete resolves, list is empty.
      .mockResolvedValueOnce([]);

    const { target } = mountSidebar();
    await settle();

    // Start delete on row 1.
    const trash1 = target.querySelector<HTMLElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!;
    trash1.click();
    flushSync();
    const confirm1 = target.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] .inline-confirm button.confirm')!;
    confirm1.click();
    flushSync();

    // While row 1 is in flight, move focus to row 2: click its trash.
    const trash2 = target.querySelector<HTMLElement>('[data-testid="asset-row-2"] [data-testid="delete-trash"] button')!;
    trash2.click();
    flushSync();

    // Row 2's confirm pair should now be visible.
    const confirm2 = target.querySelector<HTMLButtonElement>('[data-testid="asset-row-2"] .inline-confirm button.confirm')!;
    expect(confirm2).toBeTruthy();
    expect(confirm2.hasAttribute('aria-disabled')).toBe(false);

    // Confirm row 2 (now both deletes are in flight).
    confirm2.click();
    flushSync();
    expect(confirm2.getAttribute('aria-disabled')).toBe('true');

    // Row 1 resolves first. Its finally must NOT clear row 2's UI.
    resolveDelete1();
    await settle();

    // Row 2's confirm pair must still be present and STILL DISABLED (row 2 delete still in flight).
    const confirm2After = target.querySelector<HTMLButtonElement>('[data-testid="asset-row-2"] .inline-confirm button.confirm')!;
    expect(confirm2After).toBeTruthy();
    expect(confirm2After.getAttribute('aria-disabled')).toBe('true');

    // Now resolve row 2 to clean up.
    resolveDelete2();
    await settle();

    expect(deleteMock).toHaveBeenCalledTimes(2);
    expect(deleteMock).toHaveBeenNthCalledWith(1, 1);
    expect(deleteMock).toHaveBeenNthCalledWith(2, 2);
  });
});

// 409 rename-hint coverage moved to MarkdownEditor.svelte.test.ts (the new
// uploadOne helper now owns the rename-hint append). Sidebar receives the
// error string via $bindable uploadError; its rendering of that state is
// already covered by the "renders Upload stopped at file N of M" tests above.

describe('AssetSidebar — long filename truncation', () => {
  it('does not truncate filenames at or below the cap', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'short.pdf' }),
    ]);
    const { target } = mountSidebar();
    await settle();
    const name = target.querySelector('[data-testid="asset-row-1"] .name')!;
    expect(name.textContent).toBe('short.pdf');
    expect(name.getAttribute('title')).toBe('short.pdf');
  });

  it('truncates long filenames with middle ellipsis and preserves the extension', async () => {
    const full = 'Presentation 2 (corrected version of the lecture slides).pdf';
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: full }),
    ]);
    const { target } = mountSidebar();
    await settle();
    const name = target.querySelector('[data-testid="asset-row-1"] .name')!;
    // MAX=24, stem='Presentation 2 (corrected version of the lecture slides)',
    // ext='.pdf' (4). reserve=8. prefixLen=16.
    // result = stem.slice(0,16) + '...' + stem.slice(-1) + '.pdf'
    //        = 'Presentation 2 (' + '...' + ')' + '.pdf'
    //        = 'Presentation 2 (...).pdf'  (24 chars)
    expect(name.textContent).toBe('Presentation 2 (...).pdf');
    expect(name.getAttribute('title')).toBe(full);
  });

  it('falls back to end truncation for filenames without an extension', async () => {
    const full = 'this-is-a-name-without-any-extension';  // 36 chars, no dot
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: full }),
    ]);
    const { target } = mountSidebar();
    await settle();
    const name = target.querySelector('[data-testid="asset-row-1"] .name')!;
    // MAX=24, no dot → filename.slice(0, 21) + '...'.
    expect(name.textContent).toBe('this-is-a-name-withou...');
    expect(name.getAttribute('title')).toBe(full);
  });
});

describe('AssetSidebar — Slice-5b restyle', () => {
  beforeEach(() => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
  });

  it('the cursor hint is the D11 hint paragraph', async () => {
    const { target } = mountSidebar({ cursorReady: false });
    await settle();
    const hint = target.querySelector('[data-testid="cursor-banner"]')!;
    expect(hint.tagName).toBe('P');
    expect(hint.classList.contains('hint')).toBe(true);
  });

  it('opening the inline confirm focuses Cancel; Escape cancels it, is default-prevented and refocuses the trash', async () => {
    const { target } = mountSidebar();
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="delete-trash"] button')!.click();
    await settle();
    const cancel = target.querySelector<HTMLButtonElement>('.inline-confirm button.cancel')!;
    expect(document.activeElement).toBe(cancel);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    cancel.dispatchEvent(ev);
    await settle();
    expect(ev.defaultPrevented).toBe(true);
    expect(target.querySelector('.inline-confirm button.confirm')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="delete-trash"] button'));
  });

  it('renders no emoji or text glyph controls', async () => {
    const { target } = mountSidebar({ uploadError: { detail: 'Boom' } });
    await settle();
    expect(target.textContent).not.toMatch(/[\u{1F5D1}×]/u);
    expect(target.querySelector('[data-testid="delete-trash"] button svg')).not.toBeNull();
    expect(target.querySelector('[data-testid="upload-error-dismiss"] button svg')).not.toBeNull();
  });
});

// ---- Slice-5b T2 review (lane-2 I2): closing the confirm through Confirm
// never drops focus to <body>.
describe('AssetSidebar — focus after a confirmed delete (R7)', () => {
  const confirmRow = async (target: HTMLElement, id: number) => {
    target.querySelector<HTMLButtonElement>(`[data-testid="asset-row-${id}"] [data-testid="delete-trash"] button`)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
  };

  it('a failed delete gives focus back to the same row\'s trash', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    const { target } = mountSidebar();
    await settle();
    await confirmRow(target, 1);
    expect(target.querySelector('[data-testid="delete-error"]')).not.toBeNull();
    expect(document.activeElement).toBe(
      target.querySelector('[data-testid="asset-row-1"] [data-testid="delete-trash"] button'));
  });

  it('a successful delete moves focus to the next row\'s trash', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' })])
      .mockResolvedValue([mkAsset({ id: 2, filename: 'b.png' })]);
    const { target } = mountSidebar();
    await settle();
    await confirmRow(target, 1);
    expect(document.activeElement).toBe(
      target.querySelector('[data-testid="asset-row-2"] [data-testid="delete-trash"] button'));
  });

  it('deleting the last asset moves focus to the drop zone', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' })])
      .mockResolvedValue([]);
    const { target } = mountSidebar();
    await settle();
    await confirmRow(target, 1);
    expect(document.activeElement).toBe(target.querySelector('[data-testid="drop-zone"]'));
  });
});

describe('AssetSidebar — the delete question (Polish 1)', () => {

  // The sidebar inside a modal panel, as MarkdownEditor mounts it in the item
  // and mini-project modals; `disabled` flips through the $state props.
  function mountInPanel() {
    const panel = document.createElement('section');
    panel.className = 'modal-panel';
    panel.tabIndex = -1;
    document.body.appendChild(panel);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const props: any = $state({
      assetContext: stubCtx,
      onInsert: vi.fn(),
      onUploadFile: vi.fn(),
      disabled: false,
      uploading: false,
      refreshKey: 0,
    });
    const cmp = mount(AssetSidebar, { target: panel, props });
    cleanup = () => unmount(cmp);
    return { panel, props };
  }

  it('the question is a row named "Delete <file>?" with Delete and Cancel; Cancel focuses the trash', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="delete-trash"] button')!.click();
    flushSync();
    const g = panel.querySelector('.inline-confirm') as HTMLElement;
    expect(g.getAttribute('aria-label')).toBe('Delete a.png?');
    expect(g.querySelector('button.confirm')?.textContent?.trim()).toBe('Delete');
    expect(document.activeElement).toBe(g.querySelector('button.cancel'));
    (g.querySelector('button.cancel') as HTMLButtonElement).click();
    await settle();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(panel.querySelector('[data-testid="delete-trash"] button'));
  });

  it('turning disabled while the question is idle closes it, deletes nothing, and focus goes to the panel', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="delete-trash"] button')!.click();
    flushSync();
    props.disabled = true;
    await settle();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(stubCtx.remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(panel);
  });

  it('turning disabled while the delete runs keeps the busy question; once it settles focus goes to the panel, never <body>', async () => {
    let resolve!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { resolve = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' })])
      .mockResolvedValue([]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="delete-trash"] button')!.click();
    flushSync();
    (panel.querySelector('.inline-confirm button.confirm') as HTMLButtonElement).click();
    flushSync();
    props.disabled = true;
    await settle();
    const busy = panel.querySelector('.inline-confirm button.confirm') as HTMLButtonElement;
    expect(busy.getAttribute('aria-busy')).toBe('true');
    resolve();
    await settle();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(panel);
  });

  it('two questions (one busy): turning disabled closes the idle one that has focus; focus goes to the panel, never <body> (review)', async () => {
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>(() => {}));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' }),
    ]);
    const { panel, props } = mountInPanel();
    await settle();
    const trashOf = (id: number) => panel.querySelector<HTMLButtonElement>(`[data-testid="asset-row-${id}"] [data-testid="delete-trash"] button`)!;
    trashOf(1).click();
    flushSync();
    (panel.querySelector('[data-testid="asset-row-1"] .inline-confirm button.confirm') as HTMLButtonElement).click();
    flushSync();
    trashOf(2).click();
    await settle();
    expect(document.activeElement).toBe(panel.querySelector('[data-testid="asset-row-2"] .inline-confirm button.cancel'));
    props.disabled = true;
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-2"] .inline-confirm')).toBeNull();
    expect(panel.querySelector('[data-testid="asset-row-1"] .inline-confirm button.confirm')?.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(panel);
  });

  it('another row\'s delete reload removes the row of an idle question: it closes, deletes nothing, focus lands on a live trash, never <body> (whole-branch review)', async () => {
    let resolve!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { resolve = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' }), mkAsset({ id: 3, filename: 'c.png' }),
      ])
      // Row 2 went in another tab meanwhile.
      .mockResolvedValue([mkAsset({ id: 3, filename: 'c.png' })]);
    const { panel } = mountInPanel();
    await settle();
    const trashOf = (id: number) => panel.querySelector<HTMLButtonElement>(`[data-testid="asset-row-${id}"] [data-testid="delete-trash"] button`)!;
    trashOf(1).click();
    flushSync();
    (panel.querySelector('[data-testid="asset-row-1"] .inline-confirm button.confirm') as HTMLButtonElement).click();
    flushSync();
    trashOf(2).click();
    await settle();
    expect(document.activeElement).toBe(panel.querySelector('[data-testid="asset-row-2"] .inline-confirm button.cancel'));
    resolve();
    await settle();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(stubCtx.remove).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trashOf(3));
  });

  it('a refresh that removes the row of an idle question closes it; focus lands on a live trash, never <body> (whole-branch review)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' })])
      .mockResolvedValue([mkAsset({ id: 2, filename: 'b.png' })]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    expect(document.activeElement).toBe(panel.querySelector('.inline-confirm button.cancel'));
    props.refreshKey = 1;
    await settle();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(stubCtx.remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      panel.querySelector('[data-testid="asset-row-2"] [data-testid="delete-trash"] button'));
  });

  // F11: the error line takes the rows' place, the focused question with them.
  it('a failed list reload moves focus to the drop zone, else the panel', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' })])
      .mockRejectedValue(new Error('down'));
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    expect(document.activeElement).toBe(panel.querySelector('.inline-confirm button.cancel'));
    props.refreshKey = 1;
    await settle();
    expect(panel.querySelector('.error-inline')!.textContent).toBe('Could not load assets.');
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(panel.querySelector('[data-testid="drop-zone"]'));
  });

  it('Escape on a row with an open question cancels it (call 7)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    await settle();
    const insert = panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] .row-click')!;
    insert.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    insert.dispatchEvent(ev);
    await settle();
    expect(ev.defaultPrevented).toBe(true);          // the enclosing modal stays open
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(panel.querySelector('[data-testid="asset-row-1"] [data-testid="delete-trash"] button'));
  });

  it('an IME Escape on the row neither cancels the question nor is swallowed (call 7)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    await settle();
    const insert = panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] .row-click')!;
    insert.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true });
    insert.dispatchEvent(ev);
    await settle();
    expect(ev.defaultPrevented).toBe(false);
    expect(panel.querySelector('.inline-confirm')).not.toBeNull();
  });

  it('Escape on a row without a question is left to the modal', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' })]);
    const { panel } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-2"] [data-testid="delete-trash"] button')!.click();
    await settle();
    const insert = panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] .row-click')!;
    insert.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    insert.dispatchEvent(ev);
    await settle();
    expect(ev.defaultPrevented).toBe(false);
    expect(panel.querySelector('[data-testid="asset-row-2"] .inline-confirm')).not.toBeNull();
  });

  it('Escape on a busy question is held: the question stays and the modal stays open', async () => {
    let releaseDel!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { releaseDel = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' })]);
    const { panel } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    await settle();
    panel.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    // P60: another row's question opens while row 1's stays busy.
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-2"] [data-testid="delete-trash"] button')!.click();
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-2"] .inline-confirm')).not.toBeNull();
    for (const sel of ['.inline-confirm button.cancel', '.row-click']) {
      const el = panel.querySelector<HTMLButtonElement>(`[data-testid="asset-row-1"] ${sel}`)!;
      el.focus();
      const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      await settle();
      expect(ev.defaultPrevented).toBe(true);
      expect(panel.querySelector('[data-testid="asset-row-1"] .inline-confirm')).not.toBeNull();
      expect(document.activeElement).toBe(el);
    }
    releaseDel();
    await settle();
  });

  it('a busy question remounted after a failed reload does not take focus', async () => {
    let releaseDel!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { releaseDel = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' })])
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    await settle();
    panel.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    props.refreshKey = 1;                    // fails: the rows go, the busy question waits
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-1"]')).toBeNull();
    const text = document.createElement('textarea');
    panel.append(text);
    text.focus();
    props.refreshKey = 2;                    // the row and its busy question come back
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-1"] .inline-confirm')).not.toBeNull();
    expect(document.activeElement).toBe(text);
    releaseDel();
    await settle();
    text.remove();
  });

  it('a failed reload closes an idle question; a later good reload neither re-opens it nor takes focus (review r1)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' })])
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    props.refreshKey = 1;
    await settle();
    // The author goes back to the editor.
    const text = document.createElement('textarea');
    panel.append(text);
    text.focus();
    props.refreshKey = 2;
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-1"]')).not.toBeNull();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(text);
    text.remove();
  });

  it('a reload that keeps the row of an idle question leaves focus where the author moved it (R57, whole-branch review)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' })]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-2"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    const zone = panel.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    zone.focus();
    props.refreshKey = 1;
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-2"] .inline-confirm')).not.toBeNull();
    expect(document.activeElement).toBe(zone);
  });

  it('a deleted row leaves the list at once, before the reload returns (whole-branch review)', async () => {
    let releaseList!: (l: AssetItem[]) => void;
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([mkAsset({ id: 1, filename: 'a.png' }), mkAsset({ id: 2, filename: 'b.png' })])
      .mockReturnValue(new Promise<AssetItem[]>((r) => { releaseList = r; }));
    const { panel } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    (panel.querySelector('.inline-confirm button.confirm') as HTMLButtonElement).click();
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-1"]')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    releaseList([mkAsset({ id: 2, filename: 'b.png' })]);
    await settle();
    expect(document.activeElement).toBe(
      panel.querySelector('[data-testid="asset-row-2"] [data-testid="delete-trash"] button'));
  });

  it('a new asset context drops the old rows and their question until its list arrives (whole-branch review)', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const { panel, props } = mountInPanel();
    await settle();
    panel.querySelector<HTMLButtonElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    const ctxB = makeStubAssetContext();
    (ctxB.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<AssetItem[]>(() => {}));
    props.assetContext = ctxB;
    await settle();
    expect(panel.querySelector('[data-testid="asset-row-1"]')).toBeNull();
    expect(panel.querySelector('.inline-confirm')).toBeNull();
    expect(panel.querySelector('[data-testid="loading-indicator"]')).not.toBeNull();
    expect(stubCtx.remove).not.toHaveBeenCalled();
  });

  it('the drop zone is aria-disabled with its reason while the sidebar is disabled or uploading', async () => {
    const { panel, props } = mountInPanel();
    await settle();
    const zone = panel.querySelector('[data-testid="drop-zone"]') as HTMLElement;
    expect(zone.hasAttribute('aria-disabled')).toBe(false);
    expect(zone.hasAttribute('title')).toBe(false);
    props.disabled = true;
    flushSync();
    expect(zone.getAttribute('aria-disabled')).toBe('true');
    expect(zone.getAttribute('title')).toBe('Wait for the request to finish');
    props.uploading = true;
    flushSync();
    expect(zone.getAttribute('title')).toBe('Wait for the upload to finish');
  });
});

describe('AssetSidebar — the saved upload limit (Settings D11b)', () => {
  afterEach(() => resetUploadLimit());
  async function drop(target: HTMLElement, file: File) {
    const dropZone = target.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    dropZone.dispatchEvent(ev);
    await settle();
  }
  const sized = (mb: number) => {
    const f = new File(['x'], 'big.png', { type: 'image/png' });
    Object.defineProperty(f, 'size', { value: mb * 1024 * 1024 });
    return f;
  };

  it('a file over the saved limit is refused with that number', async () => {
    uploadLimit.mb = 50;
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'big.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    await drop(target, sized(51));
    expect(onUploadFile).not.toHaveBeenCalled();
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent?.trim()).toBe('big.png is over the 50 MB limit.');
    expect(target.textContent).not.toContain('Cannot upload');
  });

  // The user's call (2026-11-12): the shared sentence, so several refused
  // files read as sentences, one after another.
  it('two refused files: nothing was uploaded, then one sentence each', async () => {
    uploadLimit.mb = 50;
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'big.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    const dropZone = target.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [sized(51), new File(['x'], 'tool.exe')] } });
    dropZone.dispatchEvent(ev);
    await settle();
    expect(onUploadFile).not.toHaveBeenCalled();
    expect(target.textContent).toContain('Nothing was uploaded. big.png is over the 50 MB limit. tool.exe: extension not allowed.');
  });

  // Review t4-r1: one bad file stops the whole drop, so say so.
  it('a drop of two files with one refused says nothing was uploaded', async () => {
    uploadLimit.mb = 50;
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'big.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    const dropZone = target.querySelector<HTMLElement>('[data-testid="drop-zone"]')!;
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [sized(51), new File(['x'], 'ok.png')] } });
    dropZone.dispatchEvent(ev);
    await settle();
    expect(onUploadFile).not.toHaveBeenCalled();
    expect(target.querySelector('[data-testid="upload-error"]')?.textContent?.trim())
      .toBe('Nothing was uploaded. big.png is over the 50 MB limit.');
  });

  it('while the limit is unknown nothing is checked; the server decides', async () => {
    uploadLimit.mb = null;
    const onUploadFile = vi.fn().mockResolvedValue(mkAsset({ filename: 'big.png' }));
    const { target } = mountSidebar({ onUploadFile });
    await settle();
    await drop(target, sized(60));
    expect(onUploadFile).toHaveBeenCalled();
  });
});

describe('AssetSidebar — search', () => {
  const tsOf = (i: number) => `2026-05-01T00:00:${String(i).padStart(2, '0')}Z`;
  // ids 1..n, upload time rising with id.
  const pics = (n: number, skip: number[] = []) =>
    Array.from({ length: n }, (_, k) => k + 1).filter((i) => !skip.includes(i))
      .map((i) => mkAsset({ id: i, filename: `pic-${i}.png`, uploaded_at: tsOf(i) }));
  const rowIds = (t: HTMLElement) =>
    [...t.querySelectorAll('[data-testid^="asset-row-"]')].map((r) => Number(r.getAttribute('data-testid')!.slice('asset-row-'.length)));
  const search = (t: HTMLElement) => t.querySelector<HTMLInputElement>('[data-testid="asset-search"]')!;
  const type = (t: HTMLElement, v: string) => {
    const s = search(t);
    s.value = v;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };
  const escape = (t: HTMLElement) => {
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    search(t).dispatchEvent(e);
    flushSync();
    return e;
  };
  const trashOf = (t: HTMLElement, id: number) =>
    t.querySelector<HTMLButtonElement>(`[data-testid="asset-row-${id}"] [data-testid="delete-trash"] button`);
  function mountReactive() {
    const target = document.createElement('div');
    document.body.appendChild(target);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const props: any = $state({
      assetContext: stubCtx,
      onInsert: vi.fn(),
      onUploadFile: vi.fn(),
      refreshKey: 0,
      cursorReady: false,
      uploading: false,
      uploadProgress: null,
      uploadError: null,
    });
    const cmp = mount(AssetSidebar, { target, props });
    cleanup = () => unmount(cmp);
    return { target, props };
  }

  it('search field has placeholder and aria-label "Find an asset" and no <label>', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(3));
    const { target } = mountSidebar();
    await settle();
    const s = search(target);
    expect(s.type).toBe('text');
    expect(s.placeholder).toBe('Find an asset');
    expect(s.getAttribute('aria-label')).toBe('Find an asset');
    expect(target.querySelector('label')).toBeNull();
  });

  it('empty search shows the 6 newest and "4 more, type to find them"', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    expect(rowIds(target)).toEqual([10, 9, 8, 7, 6, 5]);
    expect(target.querySelector('[data-testid="asset-more"]')?.textContent?.trim()).toBe('4 more, type to find them');
  });

  it('typing filters all assets, case-insensitive', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    type(target, 'PIC-1');
    expect(rowIds(target)).toEqual([10, 1]);
    expect(target.querySelector('[data-testid="asset-more"]')).toBeNull();
  });

  it('no match shows "No assets match"', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    type(target, 'zebra');
    expect(rowIds(target)).toEqual([]);
    expect(target.querySelector('[data-testid="asset-no-match"]')?.textContent?.trim()).toBe('No assets match');
  });

  it('Escape in a non-empty search clears it and is default-prevented', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    type(target, 'pic-1');
    const e = escape(target);
    expect(e.defaultPrevented).toBe(true);
    expect(search(target).value).toBe('');
    expect(rowIds(target)).toHaveLength(6);
  });

  it('Escape in an empty search is not default-prevented', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    expect(escape(target).defaultPrevented).toBe(false);
  });

  it('a reload bringing a new asset clears the search', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    type(target, 'pic-1');
    props.refreshKey = 1;
    flushSync();
    await settle();
    expect(search(target).value).toBe('');
    expect(rowIds(target)[0]).toBe(11);
  });

  it('a reload without a new asset keeps the search', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target, props } = mountReactive();
    await settle();
    type(target, 'pic-1');
    props.refreshKey = 1;
    flushSync();
    await settle();
    expect(search(target).value).toBe('pic-1');
    expect(rowIds(target)).toEqual([10, 1]);
  });

  it('an idle delete question on a row the search hides closes', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    expect(target.querySelector('.inline-confirm')).not.toBeNull();
    type(target, 'pic-1');
    expect(target.querySelector('.inline-confirm')).toBeNull();
    type(target, '');
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(trashOf(target, 5)).not.toBeNull();
  });

  it('while searching, the room of the "more" line stays', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    type(target, 'pic-1');
    expect(target.querySelector('[data-testid="asset-more"]')).toBeNull();
    expect(target.querySelector('[data-testid="asset-more-room"]')).not.toBeNull();
  });

  it('the match status is one live region that stays in place', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    const status = target.querySelector('[data-testid="asset-no-match"]');
    expect(status?.getAttribute('role')).toBe('status');
    expect(status?.textContent?.trim()).toBe('');
    type(target, 'zebra');
    expect(target.querySelector('[data-testid="asset-no-match"]')).toBe(status);
    expect(status?.textContent?.trim()).toBe('No assets match');
  });

  it('a question with focus whose row an upload pushes past the cap closes, focus to the row now there', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    expect(target.querySelector('.inline-confirm')?.contains(document.activeElement)).toBe(true);
    props.refreshKey = 1;
    flushSync();
    await settle();
    await settle();
    expect(rowIds(target)).toEqual([11, 10, 9, 8, 7, 6]);
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(trashOf(target, 6));
  });

  it('a delete that settles while typing in the search keeps focus there, and its error still shows', async () => {
    const { ApiError } = await import('../lib/api');
    let fail!: (e: unknown) => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(10));
    const { target } = mountSidebar();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    search(target).focus();
    type(target, 'pic-1');
    expect(rowIds(target)).toEqual([10, 1]);
    fail(new ApiError(500, 'Server error'));
    await settle();
    await settle();
    expect(target.querySelector('[data-testid="delete-error"]')).not.toBeNull();
    expect(document.activeElement).toBe(search(target));
  });

  it('deleting the last shown row moves focus to the trash now at that position', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(10, [5]));
    const { target } = mountSidebar();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    await settle();
    expect(rowIds(target)).toEqual([10, 9, 8, 7, 6, 4]);
    expect(document.activeElement).toBe(trashOf(target, 4));
  });

  const insertOf = (t: HTMLElement, id: number) =>
    t.querySelector<HTMLButtonElement>(`[data-testid="asset-row-${id}"] button.row-click`);

  it('an insert button with focus whose row an upload pushes past the cap gives focus to the insert button now there', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    insertOf(target, 5)!.focus();
    props.refreshKey = 1;
    flushSync();
    await settle();
    await settle();
    expect(rowIds(target)).toEqual([11, 10, 9, 8, 7, 6]);
    expect(document.activeElement).toBe(insertOf(target, 6));
  });

  it('a trash button with focus whose row an upload pushes past the cap gives focus to the trash now there', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    trashOf(target, 5)!.focus();
    props.refreshKey = 1;
    flushSync();
    await settle();
    await settle();
    expect(document.activeElement).toBe(trashOf(target, 6));
  });

  it('a search result with focus that a new asset hides (the search clears) gives focus to the insert button now at its place', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    type(target, 'pic-1');
    insertOf(target, 1)!.focus();
    props.refreshKey = 1;
    flushSync();
    await settle();
    await settle();
    expect(search(target).value).toBe('');
    expect(rowIds(target)[1]).toBe(10);
    expect(document.activeElement).toBe(insertOf(target, 10));
  });

  it('a reload that keeps the focused row keeps focus on it', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    insertOf(target, 8)!.focus();
    props.refreshKey = 1;
    flushSync();
    await settle();
    await settle();
    expect(document.activeElement).toBe(insertOf(target, 8));
  });

  it('the insert button is named by the full file name, not the shortened one', async () => {
    const long = (w: string, id: number) =>
      mkAsset({ id, filename: `abcdefghijklmnop-${w}-x.png`, file_size: 2048, uploaded_at: tsOf(id) });
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([long('alpha', 1), long('beta', 2)]);
    const { target } = mountSidebar();
    await settle();
    expect(insertOf(target, 1)!.textContent).toContain('...');
    expect(insertOf(target, 1)!.getAttribute('aria-label')).toBe('Insert abcdefghijklmnop-alpha-x.png, 2.0 kB');
    expect(insertOf(target, 2)!.getAttribute('aria-label')).toBe('Insert abcdefghijklmnop-beta-x.png, 2.0 kB');
  });

  const reloadWith = async (props: { refreshKey: number }) => {
    props.refreshKey += 1;
    flushSync();
    await settle();
    await settle();
  };

  it('the only search match with focus, hidden as the search clears, gives focus to the new first row', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(9)).mockResolvedValue(pics(10));
    const { target, props } = mountReactive();
    await settle();
    type(target, 'pic-1');
    expect(rowIds(target)).toEqual([1]);
    insertOf(target, 1)!.focus();
    await reloadWith(props);
    expect(rowIds(target)).toEqual([10, 9, 8, 7, 6, 5]);
    expect(document.activeElement).toBe(insertOf(target, 10));
  });

  it('a focused search match past the new rows gives focus to the last row', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(20)).mockResolvedValue(pics(21));
    const { target, props } = mountReactive();
    await settle();
    type(target, 'pic-1');
    expect(rowIds(target).at(-1)).toBe(1);
    insertOf(target, 1)!.focus();
    await reloadWith(props);
    expect(rowIds(target)).toEqual([21, 20, 19, 18, 17, 16]);
    expect(document.activeElement).toBe(insertOf(target, 16));
  });

  it('two new assets in one reload: focus goes to the insert button now at its place', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(12));
    const { target, props } = mountReactive();
    await settle();
    insertOf(target, 5)!.focus();
    await reloadWith(props);
    expect(rowIds(target)).toEqual([12, 11, 10, 9, 8, 7]);
    expect(document.activeElement).toBe(insertOf(target, 7));
  });

  it('a held trash whose new row is referenced gives focus to that row\'s insert button', async () => {
    const next = pics(11).map((a) => (a.id === 6 ? { ...a, is_referenced: true } : a));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(next);
    const { target, props } = mountReactive();
    await settle();
    trashOf(target, 5)!.focus();
    await reloadWith(props);
    expect(rowIds(target)).toEqual([11, 10, 9, 8, 7, 6]);
    expect(trashOf(target, 6)!.disabled).toBe(true);
    expect(document.activeElement).toBe(insertOf(target, 6));
  });

  it('an idle question with focus pushed past the cap moves focus once, by the question\'s own rule', async () => {
    const next = pics(11).map((a) => (a.id === 6 ? { ...a, is_referenced: true } : a));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(next);
    const { target, props } = mountReactive();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    const moves: Element[] = [];
    target.addEventListener('focusin', (e) => moves.push(e.target as Element));
    await reloadWith(props);
    expect(moves).toEqual([trashOf(target, 7)]);
  });

  it('a reload that empties the list while the search has focus gives focus to the drop zone', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue([]);
    const { target, props } = mountReactive();
    await settle();
    search(target).focus();
    await reloadWith(props);
    expect(target.querySelector('[data-testid="asset-search"]')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="drop-zone"]'));
  });

  it('a new asset context with focus on a row gives focus to the drop zone', async () => {
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue(pics(3));
    const { target, props } = mountReactive();
    await settle();
    insertOf(target, 2)!.focus();
    const ctxB = makeStubAssetContext();
    (ctxB.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<AssetItem[]>(() => {}));
    props.assetContext = ctxB;
    flushSync();
    await settle();
    expect(rowIds(target)).toEqual([]);
    expect(document.activeElement).toBe(target.querySelector('[data-testid="drop-zone"]'));
  });

  it('focus in a busy question pushed past the cap, while another row asks, goes to the row now there', async () => {
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(11));
    const { target, props } = mountReactive();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!.click();
    await settle();
    trashOf(target, 7)!.click();
    await settle();
    const busy = target.querySelector<HTMLButtonElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!;
    busy.focus();
    expect(document.activeElement).toBe(busy);
    await reloadWith(props);
    expect(rowIds(target)).toEqual([11, 10, 9, 8, 7, 6]);
    expect(document.activeElement).toBe(trashOf(target, 6));
  });

  it('a busy delete pushed past the cap, then settling, keeps focus where the reload put it', async () => {
    let done!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { done = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(pics(10)).mockResolvedValueOnce(pics(11)).mockResolvedValue(pics(11, [5]));
    const { target, props } = mountReactive();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!.click();
    await settle();
    await reloadWith(props);
    expect(document.activeElement).toBe(trashOf(target, 6));
    done();
    await settle();
    await settle();
    await settle();
    expect(rowIds(target)).toEqual([11, 10, 9, 8, 7, 6]);
    expect(document.activeElement).toBe(trashOf(target, 6));
  });

  it('a busy delete with focus that settles while another row asks moves focus to the trash now at its place', async () => {
    let done!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { done = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(pics(10)).mockReturnValue(new Promise<AssetItem[]>(() => {}));
    const { target } = mountReactive();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!.click();
    await settle();
    trashOf(target, 7)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!.focus();
    done();
    await settle();
    await settle();
    expect(rowIds(target)).toEqual([10, 9, 8, 7, 6, 4]);
    expect(target.querySelector('[data-testid="asset-row-7"] .inline-confirm')).not.toBeNull();
    expect(document.activeElement).toBe(trashOf(target, 4));
  });

  it('a delete clicked by mouse in Safari (focus off the button) still lands on the trash now at its place', async () => {
    let done!: () => void;
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { done = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce(pics(10)).mockResolvedValue(pics(10, [5]));
    const { target } = mountReactive();
    await settle();
    trashOf(target, 5)!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!.click();
    (document.activeElement as HTMLElement).blur();       // Safari does not focus a clicked button
    expect(document.activeElement).toBe(document.body);
    done();
    await settle();
    await settle();
    await settle();
    expect(rowIds(target)).toEqual([10, 9, 8, 7, 6, 4]);
    expect(document.activeElement).toBe(trashOf(target, 4));
  });

  it('the last of two deletes settling while the search has focus gives focus to the drop zone', async () => {
    const finish: Record<number, () => void> = {};
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockImplementation((id: number) => new Promise<void>((r) => { finish[id] = r; }));
    (stubCtx.list as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(pics(2)).mockResolvedValueOnce(pics(2, [2])).mockResolvedValue([]);
    const { target } = mountReactive();
    await settle();
    for (const id of [1, 2]) {
      trashOf(target, id)!.click();
      await settle();
      target.querySelector<HTMLButtonElement>(`[data-testid="asset-row-${id}"] .inline-confirm button.confirm`)!.click();
      await settle();
    }
    search(target).focus();
    finish[2]();
    await settle();
    await settle();
    expect(document.activeElement).toBe(search(target));
    finish[1]();
    await settle();
    await settle();
    expect(target.querySelector('[data-testid="asset-search"]')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="drop-zone"]'));
  });
});

describe('AssetSidebar — a disabled version', () => {
  it('a failed delete calls onRefused with the error', async () => {
    const { ApiError } = await import('../lib/api');
    const refusal = new ApiError(403, 'Run version is disabled');
    (stubCtx.remove as ReturnType<typeof vi.fn>).mockRejectedValue(refusal);
    (stubCtx.list as ReturnType<typeof vi.fn>).mockResolvedValue([mkAsset({ id: 1, filename: 'a.png' })]);
    const onRefused = vi.fn();
    const { target } = mountSidebar({ onRefused });
    await settle();
    target.querySelector<HTMLElement>('[data-testid="asset-row-1"] [data-testid="delete-trash"] button')!.click();
    flushSync();
    target.querySelector<HTMLElement>('.inline-confirm button.confirm')!.click();
    await settle();
    expect(onRefused).toHaveBeenCalledWith(refusal);
  });
});
