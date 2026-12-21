import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

vi.mock('../lib/runAssets', async () => {
  const actual = await vi.importActual<typeof import('../lib/runAssets')>('../lib/runAssets');
  return {
    ...actual,
    uploadRunAsset: vi.fn(),
    replaceRunAsset: vi.fn(),
    deleteRunAsset: vi.fn(),
  };
});

import RunAssetsTab from '../components/runs/RunAssetsTab.svelte';
import { uploadRunAsset, replaceRunAsset, deleteRunAsset } from '../lib/runAssets';
import { ApiError, REQUEST_ERROR_MESSAGE } from '../lib/api';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import { uploadLimit, resetUploadLimit } from '../lib/uploadLimit.svelte';
import type { BlockResponse, Course, MiniProjectResponse, RunAssetResponse } from '../lib/types';
import { settle } from './support/settle';
import { NOT_MAIN } from './support/notMain';

// jsdom doesn't ship DataTransfer/DragEvent constructors with a writable
// `files` property, so build a minimal shape via Object.defineProperty —
// mirrors AssetSidebar.run-mode.svelte.test.ts:14-19.
function makeDropEvent(files: File[]): DragEvent {
  const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
  Object.defineProperty(ev, 'dataTransfer', { value: { files } });
  return ev;
}

function pickReplaceFile(file: File): void {
  const input = document.querySelector('input[type="file"][data-role="replace"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

const baseCourse: Course = {
  id: 1,
  slug: 'c',
  name: 'C',
  description: '',
  is_admin: true, is_main_admin: true,
};

function baseProps(overrides: Partial<{
  runId: number;
  assets: RunAssetResponse[];
  miniProjects: MiniProjectResponse[] | null;
  course: Course;
  versionIsDisabled: boolean;
  onEditMiniProject: (mp: MiniProjectResponse) => void;
  blocks: BlockResponse[];
}> = {}) {
  return {
    runId: 1,
    assets: [] as RunAssetResponse[],
    miniProjects: [] as MiniProjectResponse[] | null,
    course: baseCourse,
    versionIsDisabled: false,
    onRefetchAssets: vi.fn().mockResolvedValue(undefined),
    onRefetchMiniProjects: vi.fn().mockResolvedValue(undefined),
    onEditMiniProject: vi.fn(),
    onRefetchCourse: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function mkAsset(id: number, filename: string, referenced_by: number[] = []): RunAssetResponse {
  return {
    id, run_id: 1, filename, file_size: 100, mime_type: 'application/pdf',
    uploaded_at: '2026-05-20T12:00:00Z', uploaded_by: 7,
    uploaded_by_email: 'a@b.com', is_referenced: referenced_by.length > 0, referenced_by,
  };
}

function mkMp(id: number, title: string, assignment_md: string): MiniProjectResponse {
  return {
    id, run_id: 1, block_id: 1, title,
    assignment_md, assignment_html: '',
    soft_deadline: null, hard_deadline: null, resubmission_deadline: null,
    is_published: false, first_submitted_at: null,
    created_at: '2026-05-20T12:00:00Z', updated_at: '2026-05-20T12:00:00Z',
  };
}

function findButton(root: HTMLElement, label: RegExp): HTMLButtonElement | null {
  for (const b of root.querySelectorAll('button')) {
    if (label.test(b.textContent?.trim() ?? '')) return b as HTMLButtonElement;
  }
  return null;
}

function findAllButtons(root: HTMLElement, label: RegExp): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll('button')).filter((b) =>
    label.test(b.textContent?.trim() ?? ''),
  ) as HTMLButtonElement[];
}

function replaceBtn(): HTMLButtonElement | null {
  return target.querySelector('button[data-action="replace"]');
}

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null;

beforeEach(() => {
  clearToasts();
  target = document.createElement('div');
  document.body.appendChild(target);
  component = null;
  uploadLimit.mb = 20; // the saved limit (Settings D11b); tests of other values set their own
});

afterEach(() => {
  if (component) unmount(component);
  document.body.removeChild(target);
  vi.restoreAllMocks();
  resetUploadLimit();
});

describe('RunAssetsTab — skeleton', () => {
  it('renders empty-state CTA when assets is empty', () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    expect(target.textContent).toMatch(/No assets yet/i);
  });
});

describe('RunAssetsTab — table rendering', () => {
  it('renders one row per asset with filename / size / uploaded_by columns', () => {
    const assets: RunAssetResponse[] = [
      {
        id: 1, run_id: 1, filename: 'doc.pdf', file_size: 1234,
        mime_type: 'application/pdf',
        uploaded_at: '2026-05-20T12:00:00Z', uploaded_by: 7,
        uploaded_by_email: 'admin@example.com', is_referenced: false, referenced_by: [],
      },
      {
        id: 2, run_id: 1, filename: 'fig.png', file_size: 180_000,
        mime_type: 'image/png',
        uploaded_at: '2026-05-21T13:00:00Z', uploaded_by: null,
        uploaded_by_email: null, is_referenced: true, referenced_by: [5],
      },
    ];
    component = mount(RunAssetsTab, { target, props: baseProps({ assets }) });
    flushSync();

    // Filenames present
    const links = Array.from(target.querySelectorAll('a'));
    const linkTexts = links.map((a) => a.textContent?.trim());
    expect(linkTexts).toContain('doc.pdf');
    expect(linkTexts).toContain('fig.png');

    // formatFileSize (1024-based): 1234 -> "1.2 kB", 180000 -> "175.8 kB"
    expect(target.textContent).toContain('1.2 kB');
    expect(target.textContent).toContain('175.8 kB');

    // uploaded_by_email populated for doc.pdf
    expect(target.textContent).toContain('admin@example.com');

    // fig.png row has em-dash for null uploaded_by_email (find the row by
    // its filename link, then assert the row contains an em-dash cell).
    const figRow = links.find((a) => a.textContent?.trim() === 'fig.png')?.closest('tr');
    expect(figRow).toBeTruthy();
    expect(figRow!.textContent).toMatch(/—/);
  });

  it('filename links to the GET serve URL in a new tab, with encodeURIComponent', () => {
    const assets: RunAssetResponse[] = [
      {
        id: 1, run_id: 1, filename: 'has space.pdf', file_size: 100,
        mime_type: 'application/pdf',
        uploaded_at: '2026-05-20T12:00:00Z', uploaded_by: 7,
        uploaded_by_email: 'a@b.com', is_referenced: false, referenced_by: [],
      },
    ];
    component = mount(RunAssetsTab, { target, props: baseProps({ assets }) });
    flushSync();

    const link = Array.from(target.querySelectorAll('a')).find(
      (a) => a.textContent?.trim() === 'has space.pdf',
    );
    expect(link).toBeTruthy();
    expect(link!.getAttribute('href')).toBe('/api/runs/1/assets/has%20space.pdf');
    expect(link!.getAttribute('target')).toBe('_blank');
    expect(link!.getAttribute('rel')).toContain('noopener');
  });
});

describe('RunAssetsTab — filter pills', () => {
  const fixtureAssets = [
    mkAsset(1, 'orphan-a.pdf'),
    mkAsset(2, 'orphan-b.pdf'),
    mkAsset(3, 'referenced.pdf', [10]),
  ];
  const fixtureMps = [mkMp(10, 'MP1', 'See ![ref](referenced.pdf).')];

  it('counts orphan vs referenced from referenced_by', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: fixtureAssets, miniProjects: fixtureMps }),
    });
    flushSync();
    expect(findButton(target, /All \(3\)/)).toBeTruthy();
    expect(findButton(target, /Orphan \(2\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(1\)/)).toBeTruthy();
  });

  it('clicking Orphan narrows the table; aria-pressed updates', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: fixtureAssets, miniProjects: fixtureMps }),
    });
    flushSync();
    const orphanPill = findButton(target, /Orphan/)!;
    expect(orphanPill.getAttribute('aria-pressed')).toBe('false');

    orphanPill.click();
    flushSync();
    expect(orphanPill.getAttribute('aria-pressed')).toBe('true');

    // Only orphan rows visible
    const links = Array.from(target.querySelectorAll('a')).map((a) =>
      a.textContent?.trim(),
    );
    expect(links).toContain('orphan-a.pdf');
    expect(links).toContain('orphan-b.pdf');
    expect(links).not.toContain('referenced.pdf');
  });

  it('miniProjects === null → all assets show as orphan; filter counts treat MPs as empty', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: fixtureAssets, miniProjects: null }),
    });
    flushSync();
    expect(findButton(target, /Orphan \(3\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(0\)/)).toBeTruthy();
  });
});

describe('RunAssetsTab — sort', () => {
  const sortAssets = [
    mkAsset(1, 'banana.pdf'),
    mkAsset(2, 'apple.pdf'),
    mkAsset(3, 'cherry.pdf'),
  ];

  function rowFilenames(): string[] {
    const rows = Array.from(target.querySelectorAll('tbody tr'));
    return rows.flatMap((r) => {
      const a = r.querySelector('a');
      return a ? [a.textContent!.trim()] : [];
    });
  }

  it('default sort is filename ascending', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: sortAssets }),
    });
    flushSync();
    expect(rowFilenames()).toEqual(['apple.pdf', 'banana.pdf', 'cherry.pdf']);

    const ths = Array.from(target.querySelectorAll('th'));
    const filenameTh = ths.find((th) => th.textContent?.includes('Filename'))!;
    expect(filenameTh.getAttribute('aria-sort')).toBe('ascending');
  });

  it('clicking Filename header cycles asc → desc → none', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: sortAssets }),
    });
    flushSync();

    const filenameBtn = findButton(target, /^Filename$/)!;

    filenameBtn.click();
    flushSync();
    const ths1 = Array.from(target.querySelectorAll('th'));
    expect(ths1.find((th) => th.textContent?.includes('Filename'))!.getAttribute('aria-sort')).toBe(
      'descending',
    );
    expect(rowFilenames()).toEqual(['cherry.pdf', 'banana.pdf', 'apple.pdf']);

    filenameBtn.click();
    flushSync();
    const ths2 = Array.from(target.querySelectorAll('th'));
    expect(ths2.find((th) => th.textContent?.includes('Filename'))!.getAttribute('aria-sort')).toBe(
      'none',
    );
    // 'none' preserves insertion order from `assets`
    expect(rowFilenames()).toEqual(['banana.pdf', 'apple.pdf', 'cherry.pdf']);

    filenameBtn.click();
    flushSync();
    const ths3 = Array.from(target.querySelectorAll('th'));
    expect(ths3.find((th) => th.textContent?.includes('Filename'))!.getAttribute('aria-sort')).toBe(
      'ascending',
    );
  });

  it('sort persists across filter changes', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: [mkAsset(1, 'banana.pdf'), mkAsset(2, 'apple.pdf', [10]), mkAsset(3, 'cherry.pdf')],
        miniProjects: [mkMp(10, 'MP1', '![](apple.pdf)')],
      }),
    });
    flushSync();

    // Switch to descending
    const filenameBtn = findButton(target, /^Filename$/)!;
    filenameBtn.click();
    flushSync();
    expect(rowFilenames()).toEqual(['cherry.pdf', 'banana.pdf', 'apple.pdf']);

    // Apply Orphan filter — sort should stay descending
    findButton(target, /Orphan/)!.click();
    flushSync();
    expect(rowFilenames()).toEqual(['cherry.pdf', 'banana.pdf']);
  });

  it('Size column sort: clicking cycles asc -> desc -> none', () => {
    const assetsBySize = [
      { ...mkAsset(1, 'medium.pdf'), file_size: 5000 },
      { ...mkAsset(2, 'small.pdf'), file_size: 100 },
      { ...mkAsset(3, 'large.pdf'), file_size: 50_000 },
    ];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: assetsBySize }),
    });
    flushSync();

    const sizeBtn = findButton(target, /^Size$/)!;
    const sizeTh = () =>
      Array.from(target.querySelectorAll('th')).find((th) =>
        th.textContent?.includes('Size'),
      )!;

    sizeBtn.click();
    flushSync();
    expect(rowFilenames()).toEqual(['small.pdf', 'medium.pdf', 'large.pdf']);
    expect(sizeTh().getAttribute('aria-sort')).toBe('ascending');

    sizeBtn.click();
    flushSync();
    expect(rowFilenames()).toEqual(['large.pdf', 'medium.pdf', 'small.pdf']);
    expect(sizeTh().getAttribute('aria-sort')).toBe('descending');

    sizeBtn.click();
    flushSync();
    // 'none' preserves the original insertion order from `assets`
    expect(rowFilenames()).toEqual(['medium.pdf', 'small.pdf', 'large.pdf']);
    expect(sizeTh().getAttribute('aria-sort')).toBe('none');
  });

  it('Uploaded column sort by uploaded_at', () => {
    const assetsByDate = [
      { ...mkAsset(1, 'middle.pdf'), uploaded_at: '2026-05-15T12:00:00Z' },
      { ...mkAsset(2, 'old.pdf'), uploaded_at: '2026-05-01T12:00:00Z' },
      { ...mkAsset(3, 'new.pdf'), uploaded_at: '2026-05-25T12:00:00Z' },
    ];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: assetsByDate }),
    });
    flushSync();

    findButton(target, /^Uploaded$/)!.click();
    flushSync();
    expect(rowFilenames()).toEqual(['old.pdf', 'middle.pdf', 'new.pdf']);

    const ths = Array.from(target.querySelectorAll('th'));
    expect(
      ths.find((th) => th.textContent?.includes('Uploaded'))!.getAttribute('aria-sort'),
    ).toBe('ascending');
  });

  it('switching sort field resets to ascending; previous field aria-sort becomes none', () => {
    // Use unequal sizes so we can verify row-order, not only aria-sort.
    const mixedAssets = [
      { ...mkAsset(1, 'banana.pdf'), file_size: 5000 },
      { ...mkAsset(2, 'apple.pdf'), file_size: 100 },
      { ...mkAsset(3, 'cherry.pdf'), file_size: 50_000 },
    ];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: mixedAssets }),
    });
    flushSync();

    // Cycle Filename to descending
    findButton(target, /^Filename$/)!.click();
    flushSync();
    expect(rowFilenames()).toEqual(['cherry.pdf', 'banana.pdf', 'apple.pdf']);

    // Switch to Size — sortField='size', sortDir='ascending'
    findButton(target, /^Size$/)!.click();
    flushSync();
    expect(rowFilenames()).toEqual(['apple.pdf', 'banana.pdf', 'cherry.pdf']);

    const ths = Array.from(target.querySelectorAll('th'));
    expect(ths.find((th) => th.textContent?.includes('Filename'))!.getAttribute('aria-sort')).toBe(
      'none',
    );
    expect(ths.find((th) => th.textContent?.includes('Size'))!.getAttribute('aria-sort')).toBe(
      'ascending',
    );
  });
});

describe('RunAssetsTab — filtered-empty state', () => {
  it('shows "No orphan assets" when all are referenced and Orphan filter is active', () => {
    const allRefd = [mkAsset(1, 'ref.pdf', [10])];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: allRefd,
        miniProjects: [mkMp(10, 'MP1', '![](ref.pdf)')],
      }),
    });
    flushSync();
    findButton(target, /Orphan/)!.click();
    flushSync();
    expect(target.textContent).toMatch(/No orphan assets/i);
    expect(target.querySelector('tbody')).toBeNull();
  });

  it('shows "No referenced assets" when all are orphan and Referenced filter is active', () => {
    const allOrphan = [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: allOrphan, miniProjects: [] }),
    });
    flushSync();
    findButton(target, /Referenced/)!.click();
    flushSync();
    expect(target.textContent).toMatch(/No referenced assets/i);
  });
});

describe('RunAssetsTab — Esc collapses sub-panel', () => {
  it('Esc keydown on the uses badge collapses the open sub-panel', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: [mkAsset(1, 'foo.pdf', [10])],
        miniProjects: [mkMp(10, 'MP A', '![](foo.pdf)')],
      }),
    });
    flushSync();

    const badge = findButton(target, /1 use$/)!;
    badge.click();
    flushSync();
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    expect(target.querySelector('.sub-panel')).not.toBeNull();

    badge.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(target.querySelector('.sub-panel')).toBeNull();
  });
});

describe('RunAssetsTab — miniProjects prop-update recomputes', () => {
  it('updating miniProjects on a STAYED-mounted instance re-derives filter counts', () => {
    const assetsFix = [mkAsset(1, 'doc.pdf', [10])];  // counts once MP 10 is listed

    // Reactive props box: mutating its fields propagates into the component's
    // $props() reads. This proves in-mount re-derivation, not a fresh render.
    // Not loaded (null), not []: with [] a used file now counts as used, not listed here (Task 18).
    const box = $state({
      ...baseProps({ assets: assetsFix, miniProjects: null as MiniProjectResponse[] | null }),
    });

    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    expect(findButton(target, /Orphan \(1\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(0\)/)).toBeTruthy();

    // In-mount update: add a referencing MP
    box.miniProjects = [mkMp(10, 'MP1', '![](doc.pdf)')];
    flushSync();
    expect(findButton(target, /Orphan \(0\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(1\)/)).toBeTruthy();

    // And back to not loaded — refs should clear without unmount
    box.miniProjects = null;
    flushSync();
    expect(findButton(target, /Orphan \(1\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(0\)/)).toBeTruthy();
  });
});

describe('RunAssetsTab — uses badge + sub-panel', () => {
  const subPanelAssets = [mkAsset(1, 'foo.pdf', [10, 11])];
  const subPanelMps = [
    mkMp(10, 'MP A', '![](foo.pdf)'),
    mkMp(11, 'MP B', '[](foo.pdf)'),
  ];

  it('uses badge is a disclosure button with aria-expanded=false initially and aria-controls=uses-{id}', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: subPanelAssets, miniProjects: subPanelMps }),
    });
    flushSync();
    const badge = findButton(target, /2 uses/)!;
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(badge.getAttribute('aria-controls')).toBe('uses-1');
  });

  it('clicking badge toggles sub-panel; lists referencing MPs', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: subPanelAssets, miniProjects: subPanelMps }),
    });
    flushSync();

    const badge = findButton(target, /2 uses/)!;
    badge.click();
    flushSync();
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    expect(target.textContent).toContain('MP A');
    expect(target.textContent).toContain('MP B');

    badge.click();
    flushSync();
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(target.querySelector('.sub-panel')).toBeNull();
  });

  it('Edit button in sub-panel calls onEditMiniProject(mp)', () => {
    const onEditMiniProject = vi.fn();
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: subPanelAssets,
        miniProjects: subPanelMps,
        onEditMiniProject,
      }),
    });
    flushSync();

    findButton(target, /2 uses/)!.click();
    flushSync();

    const editButtons = findAllButtons(target, /^Edit$/);
    expect(editButtons.length).toBe(2);
    editButtons[0]!.click();
    flushSync();
    expect(onEditMiniProject).toHaveBeenCalledTimes(1);
    expect(onEditMiniProject.mock.calls[0]![0]).toMatchObject({ id: 10 });
  });

  it('a disabled version: the sub-panel shortcut reads View and still opens the mini-project', () => {
    const onEditMiniProject = vi.fn();
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: subPanelAssets, miniProjects: subPanelMps, onEditMiniProject, versionIsDisabled: true }),
    });
    flushSync();
    findButton(target, /2 uses/)!.click();
    flushSync();
    expect(findAllButtons(target, /^Edit$/)).toHaveLength(0);
    const view = findAllButtons(target, /^View$/);
    expect(view).toHaveLength(2);
    view[0]!.click();
    flushSync();
    expect(onEditMiniProject.mock.calls[0]![0]).toMatchObject({ id: 10 });
  });

  it('only one sub-panel open at a time (opening another closes the first)', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: [mkAsset(1, 'a.pdf', [10]), mkAsset(2, 'b.pdf', [11])],
        miniProjects: [
          mkMp(10, 'M1', '![](a.pdf)'),
          mkMp(11, 'M2', '![](b.pdf)'),
        ],
      }),
    });
    flushSync();

    const badges = findAllButtons(target, /1 use$/);
    expect(badges.length).toBe(2);
    badges[0]!.click();
    flushSync();
    expect(badges[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(badges[1]!.getAttribute('aria-expanded')).toBe('false');

    badges[1]!.click();
    flushSync();
    expect(badges[0]!.getAttribute('aria-expanded')).toBe('false');
    expect(badges[1]!.getAttribute('aria-expanded')).toBe('true');
  });

  it('chips follow the mini-project list order, not referenced_by order', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: [mkAsset(1, 'foo.pdf', [3, 9])],
        miniProjects: [mkMp(9, 'MP Nine', ''), mkMp(3, 'MP Three', '')],
      }),
    });
    flushSync();
    findButton(target, /2 uses/)!.click();
    flushSync();
    const text = target.querySelector('.sub-panel')!.textContent!;
    expect(text.indexOf('MP Nine')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('MP Nine')).toBeLessThan(text.indexOf('MP Three'));
  });

  it('ignores mini-project ids the tab does not know', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: [mkAsset(1, 'foo.pdf', [3, 99])], miniProjects: [mkMp(3, 'MP Three', '')] }),
    });
    flushSync();
    expect(findButton(target, /^1 use$/)).toBeTruthy();
  });

  it('an asset whose text link is not in referenced_by counts as orphan', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: [mkAsset(1, 'a.png', [])], miniProjects: [mkMp(10, 'M', '![](a.png)')] }),
    });
    flushSync();
    expect(findButton(target, /Orphan \(1\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(0\)/)).toBeTruthy();
  });

  it('miniProjects === null → uses cell renders em-dash, no badge', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: subPanelAssets, miniProjects: null }),
    });
    flushSync();
    expect(findButton(target, /use/)).toBeNull();
    // The uses cell should contain an em-dash
    const cells = Array.from(target.querySelectorAll('tbody td'));
    const dashCells = cells.filter((c) => c.textContent?.trim() === '—');
    expect(dashCells.length).toBeGreaterThan(0);
  });
});

describe('RunAssetsTab — upload via file picker', () => {
  beforeEach(() => {
    (uploadRunAsset as any).mockReset();
  });

  it('renders [+ Upload] button paired with a hidden multi-file <input>', () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    const uploadBtn = findButton(target, /\+ Upload/);
    expect(uploadBtn).not.toBeNull();
    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(hiddenInput).not.toBeNull();
    expect(hiddenInput!.multiple).toBe(true);
  });

  it('clicking [+ Upload] forwards the click to the hidden input', () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    const uploadBtn = findButton(target, /\+ Upload/)!;
    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(hiddenInput, 'click').mockImplementation(() => {});
    uploadBtn.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('selecting a file calls uploadRunAsset and fires onRefetchAssets on success', async () => {
    (uploadRunAsset as any).mockResolvedValue(mkAsset(99, 'new.pdf'));
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ onRefetchAssets } as any),
    });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['data'], 'new.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(uploadRunAsset).toHaveBeenCalledTimes(1);
    const callArgs = (uploadRunAsset as any).mock.calls[0];
    expect(callArgs[0]).toBe(1);
    expect(callArgs[1]).toBe(file);
    expect(onRefetchAssets).toHaveBeenCalled();
  });

  it('upload 409 collision shows banner naming the duplicate file', async () => {
    (uploadRunAsset as any).mockRejectedValue(
      Object.assign(new Error('Conflict'), { status: 409 }),
    );
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['data'], 'dup.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(target.textContent).toMatch(/asset named .*dup\.pdf.* already exists/i);
  });

  it('upload 500 backend error surfaces as banner (not unhandled rejection)', async () => {
    (uploadRunAsset as any).mockRejectedValue(new ApiError(500, 'Failed to write asset file'));
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['data'], 'doc.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(target.textContent).toMatch(/Failed to write asset file/i);
  });

  it('an upload that fails with a non-API error says the fallback, not the raw message (fix-pass review r3)', async () => {
    (uploadRunAsset as any).mockRejectedValue(new Error('x is undefined'));
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['data'], 'doc.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.textContent).toContain("Failed to upload 'doc.pdf'.");
    expect(target.textContent).not.toContain('x is undefined');
  });

  it("upload 413 shows the server's sentence, never \"storage quota\" for a too-big file (D11a)", async () => {
    const sentence = 'This file is over the 20 MB limit.';
    (uploadRunAsset as any).mockRejectedValue(new ApiError(413, sentence, undefined, { detail: sentence }));
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['data'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(target.textContent).toContain("Couldn't upload 'big.pdf': This file is over the 20 MB limit.");
    expect(target.textContent).not.toMatch(/storage quota/i);
  });

  it("upload 413 with no sentence (the proxy's) says the server's upload limit (D11a)", async () => {
    (uploadRunAsset as any).mockRejectedValue(new ApiError(413, REQUEST_ERROR_MESSAGE));
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['data'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.textContent).toContain("Couldn't upload 'big.pdf': This file is over the server's upload limit.");
    expect(target.textContent).not.toMatch(/storage quota/i);
  });

  it('the size check says the saved limit, and is skipped while it is unknown (D11b)', async () => {
    uploadLimit.mb = 50;
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: 50 * 1024 * 1024 + 1 });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.textContent).toContain('huge.pdf is over the 50 MB limit.');
    expect(uploadRunAsset).not.toHaveBeenCalled();

    uploadLimit.mb = null;
    (uploadRunAsset as any).mockResolvedValue({});
    const ok = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(ok, 'size', { value: 60 * 1024 * 1024 });
    Object.defineProperty(hiddenInput, 'files', { value: [ok], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(uploadRunAsset).toHaveBeenCalled();
  });

  it('multi-file partial success then failure refetches so the persisted file appears', async () => {
    let callCount = 0;
    (uploadRunAsset as any).mockImplementation((_rid: number, file: File) => {
      callCount++;
      if (callCount === 1) return Promise.resolve(mkAsset(99, file.name));
      return Promise.reject(
        new ApiError(500, 'Failed to write asset file'),
      );
    });
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    component = mount(RunAssetsTab, { target, props: { ...baseProps(), onRefetchAssets } });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file1 = new File(['x'], 'good.pdf', { type: 'application/pdf' });
    const file2 = new File(['y'], 'bad.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file1, file2], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(uploadRunAsset).toHaveBeenCalledTimes(2);
    expect(onRefetchAssets).toHaveBeenCalled();
    expect(target.textContent).toMatch(/Failed to write asset file/i);
  });

  it('picking an oversize file blocks upload and shows inline error', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    // Avoid actually allocating a 20MB+ buffer; stub size after construction.
    const file = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: 20 * 1024 * 1024 + 1 });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(target.textContent).toContain('huge.pdf is over the 20 MB limit.');
    expect(uploadRunAsset).not.toHaveBeenCalled();
  });

  it('picking a wrong-extension file blocks upload and shows inline error', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'evil.exe', { type: 'application/octet-stream' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(target.textContent).toMatch(/extension not allowed/i);
    expect(uploadRunAsset).not.toHaveBeenCalled();
  });

  it('renders aria-live upload progress and clears it after completion', async () => {
    let release!: (a: RunAssetResponse) => void;
    (uploadRunAsset as any).mockImplementation(
      () => new Promise<RunAssetResponse>((res) => { release = res; }),
    );
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'p.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    const live = target.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live!.textContent ?? '').toMatch(/Uploading\s+0\s+of\s+1/i);

    release(mkAsset(99, 'p.pdf'));
    await settle();
    // Progress region should be gone once the batch finishes.
    expect(target.querySelector('[aria-live="polite"]')).toBeNull();
  });
});

describe('RunAssetsTab — upload via drop zone', () => {
  beforeEach(() => {
    (uploadRunAsset as any).mockReset();
  });

  it('drops a valid file → uploadRunAsset is called with the file', async () => {
    (uploadRunAsset as any).mockResolvedValue(mkAsset(99, 'dropped.pdf'));
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ onRefetchAssets } as any),
    });
    flushSync();

    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    const file = new File(['data'], 'dropped.pdf', { type: 'application/pdf' });
    dropZone.dispatchEvent(makeDropEvent([file]));
    await settle();

    expect(uploadRunAsset).toHaveBeenCalledTimes(1);
    expect((uploadRunAsset as any).mock.calls[0][1]).toBe(file);
    expect(onRefetchAssets).toHaveBeenCalled();
  });

  it('drops an oversize file → inline over-the-limit error, no upload', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    const file = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: 20 * 1024 * 1024 + 1 });
    dropZone.dispatchEvent(makeDropEvent([file]));
    await settle();

    // One refused file: its sentence alone, no "Nothing was uploaded." line.
    expect(target.querySelector('.banner-error')?.textContent).toBe('huge.pdf is over the 20 MB limit.');
    expect(uploadRunAsset).not.toHaveBeenCalled();
  });

  it('drops a wrong-extension file → inline "extension not allowed" error', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    const file = new File(['x'], 'evil.exe', { type: 'application/octet-stream' });
    dropZone.dispatchEvent(makeDropEvent([file]));
    await settle();

    expect(target.textContent).toMatch(/extension not allowed/i);
    expect(uploadRunAsset).not.toHaveBeenCalled();
  });

  it('dragover toggles the drag-over class on the section; dragleave clears it', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    expect(dropZone.classList.contains('drag-over')).toBe(false);

    const dragOver = new Event('dragover', { bubbles: true, cancelable: true });
    dropZone.dispatchEvent(dragOver);
    flushSync();
    expect(dropZone.classList.contains('drag-over')).toBe(true);
    expect(dragOver.defaultPrevented).toBe(true);

    dropZone.dispatchEvent(new Event('dragleave', { bubbles: true }));
    flushSync();
    expect(dropZone.classList.contains('drag-over')).toBe(false);
  });

  it('the pre-pass: an invalid file in a batch blocks all uploads', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    const good = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    const bad = new File(['y'], 'b.exe', { type: 'application/octet-stream' });
    dropZone.dispatchEvent(makeDropEvent([good, bad]));
    await settle();

    expect(target.textContent).toContain('Nothing was uploaded. b.exe: extension not allowed.');
    expect(uploadRunAsset).not.toHaveBeenCalled();
  });

  // Review t4-r3: like the course editor's file list, every refused file
  // gets its sentence, after a line that says the drop stopped.
  it('a drop of several files names every refused one', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();
    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    const big = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    const bad = new File(['y'], 'b.exe', { type: 'application/octet-stream' });
    dropZone.dispatchEvent(makeDropEvent([big, new File(['z'], 'ok.pdf', { type: 'application/pdf' }), bad]));
    await settle();
    expect(target.textContent).toContain('Nothing was uploaded. huge.pdf is over the 20 MB limit. b.exe: extension not allowed.');
    expect(uploadRunAsset).not.toHaveBeenCalled();
  });
});

describe('RunAssetsTab — upload lifecycle hardening', () => {
  beforeEach(() => {
    (uploadRunAsset as any).mockReset();
  });

  it('unmounting during an in-flight upload aborts the controller', async () => {
    let capturedSignal: AbortSignal | undefined;
    (uploadRunAsset as any).mockImplementation(
      (_id: number, _f: File, signal?: AbortSignal) => {
        capturedSignal = signal;
        return new Promise<RunAssetResponse>(() => {
          /* never resolves */
        });
      },
    );
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'p.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(capturedSignal?.aborted).toBe(false);

    unmount(component);
    component = null;
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('drop is rejected when versionIsDisabled is true (no upload, no banner)', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ versionIsDisabled: true }),
    });
    flushSync();

    const dropZone = target.querySelector('.run-assets-tab') as HTMLElement;
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    dropZone.dispatchEvent(makeDropEvent([file]));
    await settle();

    expect(uploadRunAsset).not.toHaveBeenCalled();
  });

  it('picker resets input.value so the same file can be re-picked', async () => {
    (uploadRunAsset as any).mockResolvedValue(mkAsset(99, 'same.pdf'));
    component = mount(RunAssetsTab, { target, props: baseProps() });
    flushSync();

    const hiddenInput = target.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'same.pdf', { type: 'application/pdf' });
    Object.defineProperty(hiddenInput, 'files', { value: [file], configurable: true });
    hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    expect(hiddenInput.value).toBe('');
  });
});

describe('RunAssetsTab — replace flow', () => {
  beforeEach(() => {
    (replaceRunAsset as any).mockReset();
  });

  it('clicking [↻ Replace] then picking same-ext file shows InlineConfirm; Confirm calls replaceRunAsset', async () => {
    (replaceRunAsset as any).mockResolvedValue(mkAsset(1, 'doc.pdf'));
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, onRefetchAssets } as any),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'whatever.pdf', { type: 'application/pdf' }));
    await settle();

    expect(target.textContent).toMatch(/Replace.*doc\.pdf/i);

    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(replaceRunAsset).toHaveBeenCalledTimes(1);
    const args = (replaceRunAsset as any).mock.calls[0];
    expect(args[0]).toBe(1);   // runId
    expect(args[1]).toBe(1);   // assetId
    expect((args[2] as File).name).toBe('whatever.pdf');
    expect(onRefetchAssets).toHaveBeenCalled();
  });

  it('extension mismatch → inline error, no InlineConfirm shown', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.png', { type: 'image/png' }));
    await settle();

    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
    expect(target.textContent).toMatch(/same extension/i);
    expect(replaceRunAsset).not.toHaveBeenCalled();
  });

  it('.PDF replaces .pdf (case-insensitive extension match)', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'NEW.PDF', { type: 'application/pdf' }));
    await settle();

    expect(findButton(target, /^(Delete|Replace)$/)).not.toBeNull();
  });

  it('oversize file → inline error before InlineConfirm', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    pickReplaceFile(big);
    await settle();

    expect(target.textContent).toContain('big.pdf is over the 20 MB limit.');
    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
  });

  it('Cancel on InlineConfirm clears state without calling replaceRunAsset', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    expect(findButton(target, /^(Delete|Replace)$/)).not.toBeNull();

    findButton(target, /^Cancel$/)!.click();
    flushSync();
    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
    expect(replaceRunAsset).not.toHaveBeenCalled();
  });

  it('PUT 404 mid-flight → "deleted by another user" banner + auto-refetch', async () => {
    (replaceRunAsset as any).mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, onRefetchAssets } as any),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toMatch(/deleted by another user/i);
    expect(onRefetchAssets).toHaveBeenCalled();
  });

  it('PUT 422 → "same extension" banner', async () => {
    (replaceRunAsset as any).mockRejectedValue(
      Object.assign(new Error('mismatch'), { status: 422 }),
    );
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toMatch(/same extension/i);
  });

  it("PUT 413 with no sentence (the proxy's) says the server's upload limit (D11a)", async () => {
    (replaceRunAsset as any).mockRejectedValue(
      Object.assign(new Error('too large'), { status: 413 }),
    );
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toContain("This file is over the server's upload limit.");
    expect(target.textContent).not.toMatch(/quota/i);
  });

  it('versionIsDisabled blocks [↻ Replace] button (disabled attribute)', () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, versionIsDisabled: true }),
    });
    flushSync();
    const btn = replaceBtn()!;
    expect(btn.disabled).toBe(true);
  });

  it('in-flight replace + unmount → AbortController.abort fires', async () => {
    let capturedSignal: AbortSignal | undefined;
    (replaceRunAsset as any).mockImplementation(
      (_rid: number, _aid: number, _f: File, signal?: AbortSignal) => {
        capturedSignal = signal;
        return new Promise(() => {
          /* never resolves */
        });
      },
    );
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(capturedSignal?.aborted).toBe(false);

    unmount(component);
    component = null;
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('runId prop change while tab stays mounted → AbortController.abort fires', async () => {
    let capturedSignal: AbortSignal | undefined;
    (replaceRunAsset as any).mockImplementation(
      (_rid: number, _aid: number, _f: File, signal?: AbortSignal) => {
        capturedSignal = signal;
        return new Promise(() => {
          /* never resolves */
        });
      },
    );
    const assets = [mkAsset(1, 'doc.pdf')];
    const box = $state({ ...baseProps({ assets }) });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(capturedSignal?.aborted).toBe(false);

    box.runId = 999;
    flushSync();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('runId prop change clears the open InlineConfirm', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    const box = $state({ ...baseProps({ assets }) });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    expect(findButton(target, /^(Delete|Replace)$/)).not.toBeNull();

    box.runId = 999;
    flushSync();
    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
  });

  it('runId prop change clears a stale banner', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    const box = $state({ ...baseProps({ assets }) });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();

    // Trigger upload validation failure → banner set, no openConfirm.
    const uploadInput = target.querySelector('input[type="file"]:not([data-role])') as HTMLInputElement;
    const bad = new File(['x'], 'evil.exe', { type: 'application/octet-stream' });
    Object.defineProperty(uploadInput, 'files', { value: [bad], configurable: true });
    uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.querySelector('.banner')).not.toBeNull();

    box.runId = 999;
    flushSync();
    expect(target.querySelector('.banner')).toBeNull();
  });

  it('single banner slot: a new replace error overwrites a prior upload error', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    // First, surface an upload-side error via the wrong-ext rejection path.
    const uploadInput = target.querySelector('input[type="file"]:not([data-role])') as HTMLInputElement;
    const bad = new File(['x'], 'evil.exe', { type: 'application/octet-stream' });
    Object.defineProperty(uploadInput, 'files', { value: [bad], configurable: true });
    uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.textContent).toMatch(/extension not allowed/i);

    // Now trigger a replace-side ext-mismatch error.
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['x'], 'wrong.png', { type: 'image/png' }));
    await settle();

    // Only ONE banner visible — the replace one.
    const banners = target.querySelectorAll('.banner');
    expect(banners.length).toBe(1);
    expect(banners[0]!.textContent).toMatch(/same extension/i);
    expect(banners[0]!.textContent).not.toMatch(/not allowed/i);
  });
});

describe('RunAssetsTab — delete (orphan)', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
  });

  function findDeleteBtn(filename: string): HTMLButtonElement {
    return target.querySelector(`button[aria-label="Delete ${filename}"]`) as HTMLButtonElement;
  }

  it('clicking [×] on orphan opens "Delete \"<file>\"?" confirm; Confirm calls deleteRunAsset', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, onRefetchAssets } as any),
    });
    flushSync();

    findDeleteBtn('orphan.pdf').click();
    flushSync();
    const group = target.querySelector('.delete-row .inline-confirm')!;
    expect(group.querySelector('.warning')?.textContent).toBe('Delete "orphan.pdf"?');
    expect(group.hasAttribute('aria-label')).toBe(false);

    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
    const args = (deleteRunAsset as any).mock.calls[0];
    expect(args[0]).toBe(1);
    expect(args[1]).toBe(1);
    expect(args[2]).toMatchObject({ force: false });
    expect(onRefetchAssets).toHaveBeenCalled();
  });

  it('Cancel closes the InlineConfirm without calling deleteRunAsset', async () => {
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    findDeleteBtn('orphan.pdf').click();
    flushSync();
    expect(findButton(target, /^(Delete|Replace)$/)).not.toBeNull();

    findButton(target, /^Cancel$/)!.click();
    flushSync();
    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
    expect(deleteRunAsset).not.toHaveBeenCalled();
  });

  it('a 403 on a plain delete toasts the server\'s sentence', async () => {
    (deleteRunAsset as any).mockRejectedValue(new ApiError(403, 'You are not a teacher of this run.'));
    const onRefetchCourse = vi.fn().mockResolvedValue(undefined);
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, { target, props: baseProps({ assets, onRefetchCourse } as any) });
    flushSync();
    findDeleteBtn('orphan.pdf').click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toContainEqual(['You are not a teacher of this run.', 'error']);
    expect(onRefetchCourse).toHaveBeenCalledTimes(1);
  });

  it('versionIsDisabled disables the [×] button', () => {
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, versionIsDisabled: true }),
    });
    flushSync();
    expect(findDeleteBtn('orphan.pdf').disabled).toBe(true);
  });
});

describe('RunAssetsTab — delete (referenced, force-confirm)', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
  });

  const refAssets = [mkAsset(1, 'ref.pdf', [10])];
  const refMps = [mkMp(10, 'M', '![](ref.pdf)')];

  function findDeleteBtn(filename: string): HTMLButtonElement {
    return target.querySelector(`button[aria-label="Delete ${filename}"]`) as HTMLButtonElement;
  }

  it('opens force-confirm view with checkbox + danger button (disabled until checked)', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: refAssets, miniProjects: refMps }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    expect(target.textContent).toMatch(/referenced by 1 mini-project/i);
    const danger = findButton(target, /Force delete/i)!;
    expect(danger.getAttribute('aria-disabled')).toBe('true');

    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    expect(document.activeElement).toBe(checkbox);
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(danger.disabled).toBe(false);
    expect(danger.getAttribute('aria-disabled')).toBeNull();
  });

  it('Force delete fires DELETE with force=true + both refetches', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const onRefetchMiniProjects = vi.fn().mockResolvedValue(undefined);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: refAssets,
        miniProjects: refMps,
        onRefetchAssets,
        onRefetchMiniProjects,
      } as any),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    findButton(target, /Force delete/i)!.click();
    await settle();

    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
    const args = (deleteRunAsset as any).mock.calls[0];
    expect(args[2]).toMatchObject({ force: true });
    expect(onRefetchAssets).toHaveBeenCalled();
    expect(onRefetchMiniProjects).toHaveBeenCalled();
  });

  it.each(NOT_MAIN)('not the main admin → Force delete stays disabled with tooltip even after checkbox (%s)', async (_who, flags) => {
    const nonAdminCourse: Course = { ...baseCourse, ...flags };
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: refAssets,
        miniProjects: refMps,
        course: nonAdminCourse,
      }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();

    const danger = findButton(target, /Force delete/i)!;
    expect(danger.disabled).toBe(true);
    expect(danger.getAttribute('title') ?? '').toBe('Only the main admin can force-delete a referenced asset.');
  });

  it('an Assets 403 on force delete toasts and refetches the course only', async () => {
    (deleteRunAsset as any).mockRejectedValue(
      Object.assign(new Error('forbidden'), { status: 403 }),
    );
    const onRefetchCourse = vi.fn().mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: refAssets,
        miniProjects: refMps,
        onRefetchCourse,
        onRefetchAssets,
      } as any),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    findButton(target, /Force delete/i)!.click();
    await settle();

    expect(toasts.list.map((t) => [t.message, t.kind])).toContainEqual(['You no longer have permission to force-delete.', 'error']);
    expect(target.textContent).not.toMatch(/no longer have permission/i);
    expect(onRefetchCourse).toHaveBeenCalledTimes(1);
    expect(onRefetchAssets).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(findDeleteBtn('ref.pdf'));
  });

  it('a failed course refetch after a 403 is not an unhandled rejection', async () => {
    (deleteRunAsset as any).mockRejectedValue(
      Object.assign(new Error('forbidden'), { status: 403 }),
    );
    const onRefetchCourse = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: refAssets, miniProjects: refMps, onRefetchCourse } as any),
    });
    flushSync();
    findDeleteBtn('ref.pdf').click();
    flushSync();
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    findButton(target, /Force delete/i)!.click();
    await settle();
    expect(onRefetchCourse).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(findDeleteBtn('ref.pdf'));
  });

  it('404 cross-user → banner + auto-refetch (after 500ms storm window)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      (deleteRunAsset as any).mockRejectedValue(
        Object.assign(new Error('not found'), { status: 404 }),
      );
      const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
      component = mount(RunAssetsTab, {
        target,
        props: baseProps({
          assets: refAssets,
          miniProjects: refMps,
          onRefetchAssets,
        } as any),
      });
      flushSync();

      findDeleteBtn('ref.pdf').click();
      flushSync();
      const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
      flushSync();
      findButton(target, /Force delete/i)!.click();
      // Let microtasks settle (rejection propagates + note404 schedules timer).
      await settle();

      // Window not yet elapsed; no banner.
      expect(target.textContent).not.toMatch(/deleted by another user/i);

      await vi.advanceTimersByTimeAsync(500);
      flushSync();

      expect(target.textContent).toMatch(/this asset was deleted by another user/i);
      expect(onRefetchAssets).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the danger panel is described by its warning', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: refAssets, miniProjects: refMps }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    const panel = target.querySelector('.danger-confirm') as HTMLElement;
    const id = panel.getAttribute('aria-describedby')!;
    expect(document.getElementById(id)?.textContent).toMatch(/referenced by 1 mini-project/i);
  });

  it('orphan success does NOT call onRefetchMiniProjects', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const onRefetchMiniProjects = vi.fn().mockResolvedValue(undefined);
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, onRefetchAssets, onRefetchMiniProjects } as any),
    });
    flushSync();

    findDeleteBtn('orphan.pdf').click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(onRefetchAssets).toHaveBeenCalled();
    expect(onRefetchMiniProjects).not.toHaveBeenCalled();
  });

  it('an offline delete says OFFLINE_MESSAGE, not the browser text (fix-pass review r2)', async () => {
    (deleteRunAsset as any).mockRejectedValue(new TypeError('Failed to fetch'));
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, { target, props: baseProps({ assets }) });
    flushSync();
    findDeleteBtn('orphan.pdf').click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(target.textContent).toContain('Could not reach server. Check your connection.');
    expect(target.textContent).not.toContain('Failed to fetch');
  });

  it('generic 500 error → banner shows the server message', async () => {
    (deleteRunAsset as any).mockRejectedValue(new ApiError(500, 'Server boom'));
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    findDeleteBtn('orphan.pdf').click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toContain('Server boom');
  });

  it('double-click on Confirm fires deleteRunAsset only once', async () => {
    (deleteRunAsset as any).mockImplementation(
      () => new Promise(() => { /* hangs forever */ }),
    );
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    findDeleteBtn('orphan.pdf').click();
    flushSync();
    const confirm = findButton(target, /^(Delete|Replace)$/)!;
    confirm.click();
    confirm.click();
    await settle();

    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
  });

  it('miniProjects==null + a.is_referenced=true shows generic "other mini-projects" copy', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: refAssets, miniProjects: null }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    expect(target.textContent).toMatch(/referenced by other mini-projects/i);
    expect(target.textContent).not.toMatch(/referenced by 0 mini-projects/i);
  });

  it('referenced but no known mini-project: generic delete sentence', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: [mkAsset(1, 'ref.pdf', [99])], miniProjects: [mkMp(10, 'M', '')] }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    expect(target.textContent).toMatch(/This asset is referenced by other mini-projects\./);
    expect(target.textContent).not.toMatch(/referenced by 0 mini-projects/i);
  });

  it('slow successful delete does not clobber a newer banner set mid-flight', async () => {
    let resolveDelete!: () => void;
    (deleteRunAsset as any).mockImplementation(
      () => new Promise<void>((res) => { resolveDelete = res; }),
    );
    const assets = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    findDeleteBtn('orphan.pdf').click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    // Delete is in-flight. Trigger an upload validation banner now.
    const uploadInput = target.querySelector('input[type="file"]:not([data-role])') as HTMLInputElement;
    const bad = new File(['x'], 'evil.exe', { type: 'application/octet-stream' });
    Object.defineProperty(uploadInput, 'files', { value: [bad], configurable: true });
    uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.textContent).toMatch(/extension not allowed/i);

    // Now resolve the in-flight delete. The success path must NOT clear the
    // newer upload banner.
    resolveDelete();
    await settle();
    expect(target.textContent).toMatch(/extension not allowed/i);
  });

  it('mutual exclusion: opening delete closes an open replace InlineConfirm', async () => {
    const assets = [mkAsset(1, 'doc.pdf')];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets }),
    });
    flushSync();

    // Open replace confirm
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['x'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    expect(target.textContent).toMatch(/Replace.*doc\.pdf/);

    // Click [×] → openConfirm flips to delete; replace InlineConfirm gone
    findDeleteBtn('doc.pdf').click();
    flushSync();
    expect(target.textContent).not.toMatch(/Replace.*doc\.pdf/);
    expect(target.textContent).toMatch(/Delete "doc\.pdf"\?/);
  });
});

describe('RunAssetsTab — bulk selection + action strip', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
  });

  const mixedAssets = [
    { ...mkAsset(1, 'a.pdf'), is_referenced: false },
    { ...mkAsset(2, 'b.pdf'), is_referenced: false },
    mkAsset(3, 'c.pdf', [10]),
  ];
  const mixedMps = [mkMp(10, 'M', '![](c.pdf)')];

  function selectAllCheckbox(): HTMLInputElement {
    return target.querySelector('input[type="checkbox"][aria-label="Select all"]') as HTMLInputElement;
  }

  function rowCheckbox(filename: string): HTMLInputElement {
    return target.querySelector(`input[type="checkbox"][aria-label="Select ${filename}"]`) as HTMLInputElement;
  }

  it('header checkbox selects all visible rows and shows the action strip', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: mixedAssets, miniProjects: mixedMps }),
    });
    flushSync();

    expect(target.textContent).not.toMatch(/3 selected/);
    selectAllCheckbox().click();
    flushSync();

    expect(target.textContent).toMatch(/3 selected/);
    expect(findButton(target, /Delete 3 selected/i)).not.toBeNull();
  });

  it('row checkbox toggles individual selection', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: mixedAssets, miniProjects: mixedMps }),
    });
    flushSync();

    rowCheckbox('a.pdf').click();
    flushSync();
    expect(target.textContent).toMatch(/1 selected/);

    rowCheckbox('b.pdf').click();
    flushSync();
    expect(target.textContent).toMatch(/2 selected/);

    rowCheckbox('a.pdf').click();
    flushSync();
    expect(target.textContent).toMatch(/1 selected/);
  });

  it('clicking header again when all selected deselects everything', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: mixedAssets, miniProjects: mixedMps }),
    });
    flushSync();
    selectAllCheckbox().click();
    flushSync();
    expect(target.textContent).toMatch(/3 selected/);

    selectAllCheckbox().click();
    flushSync();
    expect(target.textContent).not.toMatch(/selected/);
  });

  it('filter change clears the selection', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: mixedAssets, miniProjects: mixedMps }),
    });
    flushSync();
    selectAllCheckbox().click();
    flushSync();
    expect(target.textContent).toMatch(/3 selected/);

    findButton(target, /^Orphan/)!.click();
    flushSync();
    expect(target.textContent).not.toMatch(/selected/);
  });

  it('versionIsDisabled disables both the header checkbox and per-row checkboxes', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: mixedAssets, miniProjects: mixedMps, versionIsDisabled: true }),
    });
    flushSync();
    expect(selectAllCheckbox().disabled).toBe(true);
    expect(rowCheckbox('a.pdf').disabled).toBe(true);
  });
});

describe('RunAssetsTab — bulk delete execution', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
  });

  const mixedAssets = [
    { ...mkAsset(1, 'a.pdf'), is_referenced: false },
    { ...mkAsset(2, 'b.pdf'), is_referenced: false },
    mkAsset(3, 'c.pdf', [10]),
  ];
  const mixedMps = [mkMp(10, 'M', '![](c.pdf)')];

  function selectAllCheckbox(): HTMLInputElement {
    return target.querySelector('input[type="checkbox"][aria-label="Select all"]') as HTMLInputElement;
  }

  it('mixed batch: orphans send force=false, referenced send force=true; both refetches fire', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const onRefetchMiniProjects = vi.fn().mockResolvedValue(undefined);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: mixedAssets,
        miniProjects: mixedMps,
        onRefetchAssets,
        onRefetchMiniProjects,
      } as any),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 3 selected/i)!.click();
    flushSync();
    // Referenced count > 0 → checkbox + Force delete
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    findButton(target, /Force delete/i)!.click();
    await settle();

    expect(deleteRunAsset).toHaveBeenCalledTimes(3);
    const callsByAid = new Map<number, any>();
    for (const call of (deleteRunAsset as any).mock.calls) {
      callsByAid.set(call[1], call[2]);
    }
    expect(callsByAid.get(1)?.force).toBe(false);
    expect(callsByAid.get(2)?.force).toBe(false);
    expect(callsByAid.get(3)?.force).toBe(true);
    expect(onRefetchAssets).toHaveBeenCalled();
    expect(onRefetchMiniProjects).toHaveBeenCalled();
    expect(target.textContent).toMatch(/Deleted 3 of 3/);
  });

  it('all-orphan batch shows plain Confirm (no checkbox / no Force button)', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const onRefetchMiniProjects = vi.fn().mockResolvedValue(undefined);
    const orphans = [
      { ...mkAsset(1, 'a.pdf'), is_referenced: false },
      { ...mkAsset(2, 'b.pdf'), is_referenced: false },
    ];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: orphans,
        onRefetchAssets,
        onRefetchMiniProjects,
      } as any),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 2 selected/i)!.click();
    flushSync();
    // No checkbox needed in this branch
    expect(target.querySelector('input[type="checkbox"][data-role="danger-ack"]')).toBeNull();
    expect(findButton(target, /Force delete/i)).toBeNull();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(deleteRunAsset).toHaveBeenCalledTimes(2);
    expect((deleteRunAsset as any).mock.calls[0][2]).toMatchObject({ force: false });
    expect(onRefetchAssets).toHaveBeenCalled();
    expect(onRefetchMiniProjects).not.toHaveBeenCalled();
  });

  it('switching filter pill clears the error banner', async () => {
    (deleteRunAsset as any).mockRejectedValue(
      new ApiError(500, 'Delete failed: backend on fire'),
    );
    const orphans = [{ ...mkAsset(1, 'a.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: orphans } as any),
    });
    flushSync();

    // Single-row delete triggers banner via the 500 fallback.
    const deleteBtn = target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement;
    deleteBtn!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toMatch(/Delete failed: backend on fire/);

    findButton(target, /Orphan/)!.click();
    await settle();

    expect(target.textContent).not.toMatch(/Delete failed: backend on fire/);
  });

  it('error banner auto-dismisses after 30s', async () => {
    vi.useFakeTimers();
    try {
      (deleteRunAsset as any).mockRejectedValue(
        new ApiError(500, 'Delete failed: backend on fire'),
      );
      const orphans = [{ ...mkAsset(1, 'a.pdf'), is_referenced: false }];
      component = mount(RunAssetsTab, {
        target,
        props: baseProps({ assets: orphans } as any),
      });
      flushSync();

      const deleteBtn = target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement;
      deleteBtn!.click();
      flushSync();
      findButton(target, /^(Delete|Replace)$/)!.click();
      // Drain microtasks without real-time advance.
      await settle();

      expect(target.textContent).toMatch(/Delete failed: backend on fire/);

      vi.advanceTimersByTime(30_000);
      flushSync();

      expect(target.textContent).not.toMatch(/Delete failed: backend on fire/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('switching filter pill clears the bulk-delete summary banner', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
    const onRefetchMiniProjects = vi.fn().mockResolvedValue(undefined);
    const orphans = [
      { ...mkAsset(1, 'a.pdf'), is_referenced: false },
      { ...mkAsset(2, 'b.pdf'), is_referenced: false },
    ];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: orphans,
        onRefetchAssets,
        onRefetchMiniProjects,
      } as any),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 2 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toMatch(/Deleted 2 of 2/);

    findButton(target, /Orphan/)!.click();
    await settle();

    expect(target.textContent).not.toMatch(/Deleted 2 of 2/);
  });

  it('force follows is_referenced when no listed mini-project matches', async () => {
    // The server says referenced, by a mini-project this tab does not list
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const staleAssets = [mkAsset(1, 'stale.pdf', [99])];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: staleAssets, miniProjects: [] }),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    findButton(target, /Force delete/i)!.click();
    await settle();

    expect((deleteRunAsset as any).mock.calls[0][2]).toMatchObject({ force: true });
  });

  it('partial failure → summary banner lists failed filenames', async () => {
    (deleteRunAsset as any).mockImplementation((_rid: number, aid: number) => {
      if (aid === 2) return Promise.reject(new Error('server boom'));
      return Promise.resolve(undefined);
    });
    const orphans = [
      { ...mkAsset(1, 'ok-1.pdf'), is_referenced: false },
      { ...mkAsset(2, 'fail.pdf'), is_referenced: false },
      { ...mkAsset(3, 'ok-3.pdf'), is_referenced: false },
    ];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: orphans }),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 3 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();

    expect(target.textContent).toMatch(/Deleted 2 of 3/);
    expect(target.textContent).toMatch(/fail\.pdf/);
  });

  it('Cancel on the bulk-confirm closes the confirm without firing DELETE', async () => {
    const orphans = [{ ...mkAsset(1, 'a.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: orphans }),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    expect(findButton(target, /^(Delete|Replace)$/)).not.toBeNull();
    findButton(target, /^Cancel$/)!.click();
    flushSync();

    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
    expect(deleteRunAsset).not.toHaveBeenCalled();
  });

  it.each(NOT_MAIN)('bulk delete by someone who is not the main admin keeps Force button disabled with tooltip (%s)', async (_who, flags) => {
    const nonAdminCourse: Course = { ...baseCourse, ...flags };
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({
        assets: mixedAssets,
        miniProjects: mixedMps,
        course: nonAdminCourse,
      }),
    });
    flushSync();

    selectAllCheckbox().click();
    flushSync();
    findButton(target, /Delete 3 selected/i)!.click();
    flushSync();
    const checkbox = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();

    const danger = findButton(target, /Force delete/i)!;
    expect(danger.disabled).toBe(true);
    expect(danger.getAttribute('title') ?? '').toBe('Only the main admin can force-delete a referenced asset.');
  });
});

describe('RunAssetsTab — 404 storm coalescing', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
  });

  function selectAllCheckbox(): HTMLInputElement {
    return target.querySelector('input[type="checkbox"][aria-label="Select all"]') as HTMLInputElement;
  }

  it('multiple 404s within 500ms → single banner + single refetch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      (deleteRunAsset as any).mockRejectedValue(
        Object.assign(new Error('not found'), { status: 404 }),
      );
      const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
      const assets = [
        { ...mkAsset(1, 'a.pdf'), is_referenced: false },
        { ...mkAsset(2, 'b.pdf'), is_referenced: false },
      ];
      component = mount(RunAssetsTab, {
        target,
        props: baseProps({ assets, onRefetchAssets } as any),
      });
      flushSync();

      // Bulk-delete both → both fail with 404, coalesced into one window
      selectAllCheckbox().click();
      flushSync();
      findButton(target, /Delete 2 selected/i)!.click();
      flushSync();
      findButton(target, /^(Delete|Replace)$/)!.click();
      // Microtask drain so both rejections + note404 schedule the timer.
      await settle();

      // Window not elapsed; no banner.
      expect(target.textContent).not.toMatch(/by another user/i);

      await vi.advanceTimersByTimeAsync(500);
      flushSync();

      expect(target.textContent).toMatch(/some assets were deleted by another user/i);
      // Spec L213: exactly one onRefetchAssets per storm window. The bulk
      // path must NOT also call refetch on completion when 404s scheduled
      // the storm timer.
      expect(onRefetchAssets).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('storm timer is cleared on unmount — no refetch fires after teardown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      (deleteRunAsset as any).mockRejectedValue(
        Object.assign(new Error('not found'), { status: 404 }),
      );
      const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
      const assets = [{ ...mkAsset(1, 'a.pdf'), is_referenced: false }];
      component = mount(RunAssetsTab, {
        target,
        props: baseProps({ assets, onRefetchAssets } as any),
      });
      flushSync();

      // Trigger a single 404 via single-row delete (not bulk, so bulk's own
      // post-refetch can't muddy the assertion).
      const deleteBtn = target.querySelector(`button[aria-label="Delete a.pdf"]`) as HTMLButtonElement;
      deleteBtn.click();
      flushSync();
      findButton(target, /^(Delete|Replace)$/)!.click();
      await settle();

      const callsBeforeUnmount = onRefetchAssets.mock.calls.length;

      // Unmount before the 500ms storm timer fires
      unmount(component);
      component = null;
      await vi.advanceTimersByTimeAsync(500);

      // Cleared timer means no new refetch + no banner write.
      expect(onRefetchAssets.mock.calls.length).toBe(callsBeforeUnmount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('storm coalesces a single-row 404 + a bulk 404 into one banner + one refetch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      (deleteRunAsset as any).mockRejectedValue(
        Object.assign(new Error('not found'), { status: 404 }),
      );
      const onRefetchAssets = vi.fn().mockResolvedValue(undefined);
      const assets = [
        { ...mkAsset(1, 'one.pdf'), is_referenced: false },
        { ...mkAsset(2, 'two.pdf'), is_referenced: false },
        { ...mkAsset(3, 'three.pdf'), is_referenced: false },
      ];
      component = mount(RunAssetsTab, {
        target,
        props: baseProps({ assets, onRefetchAssets } as any),
      });
      flushSync();

      // Single-row delete fires first 404 → schedules storm timer.
      const deleteBtn = target.querySelector(
        `button[aria-label="Delete one.pdf"]`,
      ) as HTMLButtonElement;
      deleteBtn.click();
      flushSync();
      findButton(target, /^(Delete|Replace)$/)!.click();
      await settle();

      // Within the 500ms window: bulk-delete the other two → 2 more 404s,
      // each note404()'d, sharing the same timer.
      target.querySelector<HTMLInputElement>(
        'input[type="checkbox"][aria-label="Select two.pdf"]',
      )!.click();
      flushSync();
      target.querySelector<HTMLInputElement>(
        'input[type="checkbox"][aria-label="Select three.pdf"]',
      )!.click();
      flushSync();
      findButton(target, /Delete 2 selected/i)!.click();
      flushSync();
      findButton(target, /^(Delete|Replace)$/)!.click();
      await settle();

      // Still pre-window: no banner, no refetch.
      expect(target.textContent).not.toMatch(/by another user/i);
      expect(onRefetchAssets).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(500);
      flushSync();

      // Single banner across both sources; single refetch across both.
      expect(target.querySelectorAll('.banner-error')).toHaveLength(1);
      expect(target.textContent).toMatch(/some assets were deleted by another user/i);
      expect(onRefetchAssets).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RunAssetsTab — versionIsDisabled tooltips', () => {
  const DISABLED_TOOLTIP = "This run's course version is disabled.";

  it('disables [+ Upload], [↻ Replace], and [×] with the version-disabled tooltip', () => {
    const assets = [{ ...mkAsset(1, 'doc.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, versionIsDisabled: true }),
    });
    flushSync();

    const upload = findButton(target, /\+ Upload/)!;
    expect(upload).not.toBeNull();
    expect(upload.disabled).toBe(true);
    expect(upload.title).toBe(DISABLED_TOOLTIP);

    const replace = replaceBtn()!;
    expect(replace).not.toBeNull();
    expect(replace.disabled).toBe(true);
    expect(replace.title).toBe(DISABLED_TOOLTIP);

    const del = target.querySelector(
      'button[aria-label="Delete doc.pdf"]',
    ) as HTMLButtonElement;
    expect(del).not.toBeNull();
    expect(del.disabled).toBe(true);
    expect(del.title).toBe(DISABLED_TOOLTIP);
  });

  it('bulk-strip [Delete N selected] reports disabled + tooltip when parent flips versionIsDisabled mid-selection', () => {
    const assets = [
      { ...mkAsset(1, 'a.pdf'), is_referenced: false },
      { ...mkAsset(2, 'b.pdf'), is_referenced: false },
    ];
    const box = $state({
      ...baseProps({ assets, versionIsDisabled: false }),
    });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();

    (target.querySelector(
      'input[type="checkbox"][aria-label="Select all"]',
    ) as HTMLInputElement).click();
    flushSync();
    const stripBtn = findButton(target, /Delete 2 selected/i)!;
    expect(stripBtn).not.toBeNull();
    expect(stripBtn.disabled).toBe(false);

    box.versionIsDisabled = true;
    flushSync();

    const stripBtnAfter = findButton(target, /Delete 2 selected/i)!;
    expect(stripBtnAfter).not.toBeNull();
    expect(stripBtnAfter.disabled).toBe(true);
    expect(stripBtnAfter.title).toBe(DISABLED_TOOLTIP);
  });
});

describe('RunAssetsTab — referenced-asset force-delete role gating (T11 regression)', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
    (uploadRunAsset as any).mockReset();
    (replaceRunAsset as any).mockReset();
  });

  function findDeleteBtn(filename: string): HTMLButtonElement {
    return target.querySelector(`button[aria-label="Delete ${filename}"]`) as HTMLButtonElement;
  }

  const refAssets = [mkAsset(1, 'ref.pdf', [10])];
  const refMps = [mkMp(10, 'M', '![](ref.pdf)')];

  it.each(NOT_MAIN)('teacher: Force delete button visible but disabled with tooltip (even after acknowledge) (%s)', async (_who, flags) => {
    const teacherCourse: Course = { ...baseCourse, ...flags };
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: refAssets, miniProjects: refMps, course: teacherCourse }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    const danger = findButton(target, /Force delete/i)!;
    expect(danger).toBeTruthy();
    expect(danger.disabled).toBe(true);
    expect(danger.getAttribute('title') ?? '').toBe(
      'Only the main admin can force-delete a referenced asset.',
    );
    // Acknowledging does NOT enable the button for teachers.
    const checkbox = target.querySelector(
      'input[type="checkbox"][data-role="danger-ack"]',
    ) as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(danger.disabled).toBe(true);
    expect(danger.getAttribute('title') ?? '').toBe(
      'Only the main admin can force-delete a referenced asset.',
    );
  });

  it('admin: Force delete visible, enabled after acknowledge, empty tooltip', async () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: refAssets, miniProjects: refMps }),
    });
    flushSync();

    findDeleteBtn('ref.pdf').click();
    flushSync();
    const danger = findButton(target, /Force delete/i)!;
    expect(danger).toBeTruthy();
    expect(danger.getAttribute('aria-disabled')).toBe('true');  // gated by checkbox initially
    const checkbox = target.querySelector(
      'input[type="checkbox"][data-role="danger-ack"]',
    ) as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(danger.disabled).toBe(false);
    expect(danger.getAttribute('title') ?? '').toBe('');
  });

  it.each(NOT_MAIN)('teacher: unreferenced asset delete is enabled (teacher-allowed orphan delete) (%s)', async (_who, flags) => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    const teacherCourse: Course = { ...baseCourse, ...flags };
    const orphans = [{ ...mkAsset(1, 'orphan.pdf'), is_referenced: false }];
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: orphans, course: teacherCourse }),
    });
    flushSync();
    const del = findDeleteBtn('orphan.pdf');
    expect(del).toBeTruthy();
    expect(del.disabled).toBe(false);

    del.click();
    flushSync();
    expect(target.textContent).toMatch(/Delete "orphan\.pdf"\?/);
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
    expect((deleteRunAsset as any).mock.calls[0][2]).toMatchObject({ force: false });
  });

  it.each(NOT_MAIN)('smoke: upload + list + replace UI render identically for someone who is not the main admin (%s)', async (_who, flags) => {
    const assets = [mkAsset(1, 'doc.pdf')];
    const adminCourse: Course = { ...baseCourse, is_admin: true, is_main_admin: true };
    const teacherCourse: Course = { ...baseCourse, ...flags };

    // Render once with admin
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets, course: adminCourse }),
    });
    flushSync();
    expect(findButton(target, /\+ Upload/)).not.toBeNull();
    expect(replaceBtn()).not.toBeNull();
    const adminLink = target.querySelector('a')!.textContent?.trim();
    expect(adminLink).toBe('doc.pdf');
    unmount(component);
    component = null;

    // Render again with teacher — same upload/list/replace UI.
    const target2 = document.createElement('div');
    document.body.appendChild(target2);
    try {
      const cmp2 = mount(RunAssetsTab, {
        target: target2,
        props: baseProps({ assets, course: teacherCourse }),
      });
      flushSync();
      const uploadBtn = Array.from(target2.querySelectorAll('button')).find((b) =>
        /\+ Upload/.test(b.textContent ?? ''),
      );
      const replace2 = target2.querySelector('button[data-action="replace"]');
      expect(uploadBtn).toBeDefined();
      expect(replace2).not.toBeNull();
      const teacherLink = target2.querySelector('a')!.textContent?.trim();
      expect(teacherLink).toBe('doc.pdf');
      unmount(cmp2);
    } finally {
      document.body.removeChild(target2);
    }
  });
});

describe('RunAssetsTab — 6a restyle', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
  });

  // Stored orders 2 and 5: block 1 is second in the list (R13).
  const blocks: BlockResponse[] = [
    { id: 4, version_id: 7, title: 'Vectors', slug: 'v', order: 2, info: '', info_html: '', published_at: '2026-12-03T10:00:00Z' },
    { id: 1, version_id: 7, title: 'Intro', slug: 'i', order: 5, info: '', info_html: '', published_at: '2026-12-03T10:00:00Z' },
  ];
  const refAsset = mkAsset(1, 'ref.pdf', [10]);
  const refMp = mkMp(10, 'MP A', '![](ref.pdf)');

  it('header row: h2 "Assets" with the mono count and a primary + Upload; the filter pills under it', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    const h2 = target.querySelector('.sec-head h2') as HTMLElement;
    expect(h2.textContent?.replace(/\s+/g, ' ').trim()).toBe('Assets 1');
    expect(h2.getAttribute('tabindex')).toBe('-1');
    expect(target.querySelector('.sec-head')?.contains(findButton(target, /\+ Upload/))).toBe(true);
    const pills = target.querySelector('.filter-pills[role="group"]') as HTMLElement;
    expect(pills.getAttribute('aria-label')).toBe('Filter assets');
    expect(Array.from(pills.querySelectorAll('button')).map((b) => b.getAttribute('aria-pressed')))
      .toEqual(['true', 'false', 'false']);
    expect(findButton(target, /\+ Upload/)!.getAttribute('data-variant')).toBe('primary');
  });

  it('row actions are icon buttons named by the file (R4)', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    const rep = replaceBtn()!;
    expect(rep.getAttribute('data-glyph')).toBe('refresh');
    expect(rep.getAttribute('aria-label')).toBe('Replace a.pdf');
    expect(rep.getAttribute('title')).toBe('Replace');
    const del = target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement;
    expect(del.getAttribute('data-glyph')).toBe('trash');
    expect(del.getAttribute('title')).toBe('Delete');
  });

  it('Uses chip colour follows the count; size, date and email are mono', () => {
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: [mkAsset(1, 'a.pdf', [10]), mkAsset(2, 'b.pdf')], miniProjects: [mkMp(10, 'M', '![](a.pdf)')] }),
    });
    flushSync();
    const chips = Array.from(target.querySelectorAll('.uses-chip'));
    expect(chips.map((c) => c.textContent)).toEqual(['1 use', '0 uses']);
    expect(chips[0]!.classList.contains('uses-on')).toBe(true);
    expect(chips[1]!.classList.contains('uses-off')).toBe(true);
    expect(chips.map((c) => c.tagName)).toEqual(['BUTTON', 'SPAN']);   // D87: 0 uses is a label
    expect(target.querySelector('tr[data-asset-id="1"]')!.querySelectorAll('td.num')).toHaveLength(3);
  });

  it('only the sorted column carries a sort mark', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    expect(target.querySelectorAll('thead .sort-mark')).toHaveLength(1);
    const th = Array.from(target.querySelectorAll('th')).find((t) => t.textContent?.includes('Filename'))!;
    expect(th.querySelector('.sort-mark')?.getAttribute('data-dir')).toBe('asc');
  });

  it('the "used by" sub-panel sits under its row and names "Block {n} — title" by position (R13, R14)', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'foo.pdf', [10])], miniProjects: [mkMp(10, 'MP A', '![](foo.pdf)')], blocks }) });
    flushSync();
    findButton(target, /1 use$/)!.click();
    flushSync();
    const sub = target.querySelector('#uses-1') as HTMLElement;
    expect(sub.previousElementSibling?.getAttribute('data-asset-id')).toBe('1');
    expect(sub.querySelector('.sp-head')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('foo.pdf — used by');
    expect(sub.querySelector('.sp-mp')?.textContent).toBe('Block 2 — Intro');
  });

  it('a block missing from blocks drops the "Block {n} — " prefix', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'foo.pdf', [10])], miniProjects: [mkMp(10, 'MP A', '![](foo.pdf)')] }) });
    flushSync();
    findButton(target, /1 use$/)!.click();
    flushSync();
    expect(target.querySelector('.sp-mp')?.textContent).toBe('MP A');
  });

  it('the danger panel is a full-width row under its row; it and the sub-panel never show together (R14)', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [refAsset], miniProjects: [refMp] }) });
    flushSync();
    const chip = findButton(target, /1 use$/)!;
    chip.click();
    flushSync();
    expect(target.querySelector('#uses-1')).not.toBeNull();
    (target.querySelector('button[aria-label="Delete ref.pdf"]') as HTMLButtonElement).click();
    flushSync();
    expect(target.querySelector('#uses-1')).toBeNull();
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    const row = target.querySelector('tr.danger-row') as HTMLElement;
    expect(row.previousElementSibling?.getAttribute('data-asset-id')).toBe('1');
    expect(row.querySelector('td')?.getAttribute('colspan')).toBe('7');
    chip.click();
    flushSync();
    expect(target.querySelector('tr.danger-row')).toBeNull();
    expect(target.querySelector('#uses-1')).not.toBeNull();
  });

  it('Cancel on the danger panel returns focus to the row\'s Delete (Review Focus 3)', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [refAsset], miniProjects: [refMp] }) });
    flushSync();
    const del = target.querySelector('button[aria-label="Delete ref.pdf"]') as HTMLButtonElement;
    del.click();
    flushSync();
    expect(document.activeElement?.getAttribute('data-role')).toBe('danger-ack');
    findButton(target, /^Cancel$/)!.click();
    await settle();
    expect(target.querySelector('tr.danger-row')).toBeNull();
    expect(document.activeElement).toBe(del);
  });

  it('the plain delete confirm is a one-line full-width row under its row (Safari pass) and takes focus; Cancel returns focus to Delete', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    const del = target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement;
    del.click();
    flushSync();
    const row = findButton(target, /^(Delete|Replace)$/)!.closest('tr') as HTMLTableRowElement;
    expect(row.classList.contains('delete-row')).toBe(true);
    expect(row.previousElementSibling?.getAttribute('data-asset-id')).toBe('1');
    expect(row.querySelector('td')?.getAttribute('colspan')).toBe('7');
    expect(row.querySelector('.inline-confirm.row')?.textContent).toMatch(/Delete "a\.pdf"\?/);
    expect(target.querySelector('tr[data-asset-id="1"] .actions-cell .inline-confirm')).toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel');
    (document.activeElement as HTMLButtonElement).click();
    await settle();
    expect(document.activeElement).toBe(del);
  });

  it('the plain delete row and the "used by" panel never show together, either way round (R14)', () => {
    // A chip with uses (D87: 0 uses has no panel); is_referenced forced false, so Delete asks the plain row.
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [{ ...mkAsset(1, 'a.pdf', [10]), is_referenced: false }], miniProjects: [mkMp(10, 'M', '![](a.pdf)')] }) });
    flushSync();
    const chip = findButton(target, /1 use$/)!;
    chip.click();
    flushSync();
    expect(target.querySelector('#uses-1')).not.toBeNull();
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    flushSync();
    expect(target.querySelector('tr.delete-row')).not.toBeNull();
    expect(target.querySelector('tr.delete-row .inline-confirm')?.classList.contains('end')).toBe(true);   // under the 🗑 (D42)
    expect(target.querySelector('#uses-1')).toBeNull();
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    chip.click();
    flushSync();
    expect(target.querySelector('#uses-1')).not.toBeNull();
    expect(target.querySelector('tr.delete-row')).toBeNull();
  });

  it('the replace confirm gives Cancel the focus; Cancel and Esc return it to Replace', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'doc.pdf')] }) });
    flushSync();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['N'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel');
    (document.activeElement as HTMLButtonElement).click();
    await settle();
    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
    expect(document.activeElement).toBe(replaceBtn());

    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['N'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(findButton(target, /^(Delete|Replace)$/)).toBeNull();
    expect(document.activeElement).toBe(replaceBtn());
  });

  it('the replace question is an InlineConfirm column named "Replace <file>?", its button "Replace" (Polish 1)', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'doc.pdf')] }) });
    flushSync();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['N'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    const g = target.querySelector('tr.replace-row .inline-confirm') as HTMLElement;
    expect(g.getAttribute('aria-label')).toBe('Replace doc.pdf?');
    expect(g.classList.contains('row')).toBe(false);
    const confirm = g.querySelector('button.confirm') as HTMLButtonElement;
    expect(confirm.textContent?.trim()).toBe('Replace');
    expect(confirm.classList.contains('danger')).toBe(true);
    expect(g.querySelector('.warning')?.textContent).toContain('cannot be recovered');
    expect(document.activeElement).toBe(g.querySelector('button.cancel'));
  });

  it('the replace confirm is a full-width row under its row; Replace and Delete stay in the row (browser pass)', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'doc.pdf'), mkAsset(2, 'e.pdf')] }) });
    flushSync();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['N'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    const row = target.querySelector('tr.replace-row') as HTMLTableRowElement;
    expect(row.previousElementSibling?.getAttribute('data-asset-id')).toBe('1');
    expect(row.querySelector('td')?.getAttribute('colspan')).toBe('7');
    expect(row.querySelector('.inline-confirm .warning code')?.textContent).toBe('doc.pdf');
    const cells = target.querySelector('tr[data-asset-id="1"] .actions-cell') as HTMLElement;
    expect(cells.querySelector('.inline-confirm')).toBeNull();
    expect(cells.querySelector('button[data-action="replace"]')).not.toBeNull();
    expect(cells.querySelector('button[data-action="delete-asset"]')).not.toBeNull();
  });

  it('deleting the only asset moves focus to + Upload', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const box: any = $state({
      ...baseProps({ assets: [mkAsset(1, 'a.pdf')] }),
      onRefetchAssets: async () => { box.assets = []; },
    });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    await settle();
    expect(target.textContent).toMatch(/No assets yet/);
    expect(document.activeElement).toBe(findButton(target, /\+ Upload/));
  });

  it('bulk: a referenced selection puts the danger panel in the strip; Cancel returns focus to "Delete N selected"', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [refAsset], miniProjects: [refMp] }) });
    flushSync();
    (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    expect(target.querySelector('.bulk-strip .danger-confirm')).not.toBeNull();
    findButton(target, /^Cancel$/)!.click();
    await settle();
    expect(document.activeElement).toBe(findButton(target, /Delete 1 selected/i));
  });

  it('the error banner is an alert; the summary banner is a status', async () => {
    (deleteRunAsset as any).mockResolvedValue(undefined);
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    const uploadInput = target.querySelector('input[type="file"]:not([data-role])') as HTMLInputElement;
    Object.defineProperty(uploadInput, 'files', { value: [new File(['x'], 'evil.exe')], configurable: true });
    uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(target.querySelector('.banner-error')?.getAttribute('role')).toBe('alert');
    (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(target.querySelector('.banner-info')?.getAttribute('role')).toBe('status');
  });
});

describe('RunAssetsTab — 6a focus never drops to <body> (T11 review)', () => {
  beforeEach(() => {
    (deleteRunAsset as any).mockReset();
    (replaceRunAsset as any).mockReset();
  });

  it('a delete 404 whose refetch removes the row moves focus to + Upload at the storm flush', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      (deleteRunAsset as any).mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
      const box: any = $state({ ...baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
      box.onRefetchAssets = vi.fn(async () => { box.assets = []; });
      component = mount(RunAssetsTab, { target, props: box });
      flushSync();
      (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
      flushSync();
      findButton(target, /^(Delete|Replace)$/)!.click();
      await settle();
      await vi.advanceTimersByTimeAsync(500);
      await settle();
      expect(box.onRefetchAssets).toHaveBeenCalledTimes(1);
      expect(target.textContent).toMatch(/deleted by another user/i);
      expect(document.activeElement).toBe(findButton(target, /\+ Upload/));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a replace 404 whose refetch removes the row moves focus to + Upload', async () => {
    (replaceRunAsset as any).mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    const box: any = $state({ ...baseProps({ assets: [mkAsset(1, 'doc.pdf')] }) });
    box.onRefetchAssets = vi.fn(async () => { box.assets = []; });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'doc.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    await settle();
    expect(target.textContent).toMatch(/deleted by another user/i);
    expect(document.activeElement).toBe(findButton(target, /\+ Upload/));
  });

  it('while a bulk delete runs, focus waits on "Delete N selected"', async () => {
    let release!: () => void;
    (deleteRunAsset as any).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(findButton(target, /Delete 1 selected/i));
    release();
    await settle();
  });

  it('the end of a bulk run keeps a selection made during it and leaves focus where it is', async () => {
    let release!: () => void;
    (deleteRunAsset as any).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf')] }) });
    flushSync();
    (target.querySelector('input[aria-label="Select a.pdf"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    const b = target.querySelector('input[aria-label="Select b.pdf"]') as HTMLInputElement;
    b.click();
    b.focus();
    flushSync();
    release();
    await settle();
    await settle();
    expect((target.querySelector('input[aria-label="Select b.pdf"]') as HTMLInputElement).checked).toBe(true);
    expect(target.querySelector('.bulk-n')?.textContent).toBe('1 selected');
    expect(document.activeElement).toBe(target.querySelector('input[aria-label="Select b.pdf"]'));
  });

  it('while a bulk delete runs, each row\'s ↻ and 🗑 wait', async () => {
    let release!: () => void;
    (deleteRunAsset as any).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf')] }) });
    flushSync();
    (target.querySelector('input[aria-label="Select a.pdf"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    for (const label of ['Replace b.pdf', 'Delete b.pdf']) {
      const btn = target.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
      expect(btn.getAttribute('aria-disabled')).toBe('true');
      expect(btn.title).toBe('Wait for the current change to finish');
    }
    (target.querySelector('button[aria-label="Delete b.pdf"]') as HTMLButtonElement).click();
    flushSync();
    expect(target.querySelector('tr.delete-row, .delete-row')).toBeNull();
    const picker = target.querySelector('input[type="file"][data-role="replace"]') as HTMLInputElement;
    const pick = vi.spyOn(picker, 'click');
    (target.querySelector('button[aria-label="Replace b.pdf"]') as HTMLButtonElement).click();
    flushSync();
    expect(pick).not.toHaveBeenCalled();
    release();
    await settle();
    const after = target.querySelector('button[aria-label="Delete b.pdf"]') as HTMLButtonElement;
    expect(after.getAttribute('aria-disabled')).toBeNull();
    expect(after.title).toBe('Delete');
  });

  it('a single delete that fails during a bulk leaves focus on the waiting strip button', async () => {
    let failSingle!: (e: unknown) => void;
    let releaseBulk!: () => void;
    (deleteRunAsset as any)
      .mockImplementationOnce(() => new Promise<void>((_r, j) => { failSingle = j; }))
      .mockImplementationOnce(() => new Promise<void>((r) => { releaseBulk = r; }));
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf')] }) });
    flushSync();
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    (target.querySelector('input[aria-label="Select b.pdf"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    const strip = findButton(target, /Delete 1 selected/i)!;
    expect(document.activeElement).toBe(strip);
    failSingle(new ApiError(500, 'Boom.'));
    await settle();
    await settle();
    expect(document.activeElement).toBe(strip);
    releaseBulk();
    await settle();
  });

  it('a 403 whose course refetch is slow leaves focus where the user moved it', async () => {
    (deleteRunAsset as any).mockRejectedValue(new ApiError(403, 'Forbidden.'));
    let done!: () => void;
    const onRefetchCourse = vi.fn().mockImplementation(() => new Promise<void>((r) => { done = r; }));
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf')], onRefetchCourse } as any) });
    flushSync();
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    const other = target.querySelector('button[aria-label="Replace b.pdf"]') as HTMLButtonElement;
    other.focus();
    done();
    await settle();
    await settle();
    expect(document.activeElement).toBe(other);
  });

  it('Delete N selected is disabled while a bulk delete runs', async () => {
    let release!: () => void;
    (deleteRunAsset as any).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 1 selected/i)!.click();
    flushSync();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    const strip = findButton(target, /Delete 1 selected/i)!;
    expect(strip.getAttribute('aria-disabled')).toBe('true');
    expect(strip.title).toBe('Wait for the current change to finish');
    strip.click();
    flushSync();
    expect(target.querySelector('.bulk-strip .inline-confirm')).toBeNull();
    release();
    await settle();
    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
  });

  it('opening the replace confirm closes that row\'s "used by" panel: one panel under a row (R14)', async () => {
    const refAsset = mkAsset(1, 'ref.pdf', [10]);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: [refAsset], miniProjects: [mkMp(10, 'MP A', '![](ref.pdf)')] }),
    });
    flushSync();
    (target.querySelector('button.uses-chip') as HTMLButtonElement).click();
    flushSync();
    expect(target.querySelector('#uses-1')).not.toBeNull();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'ref.pdf', { type: 'application/pdf' }));
    await settle();
    expect(target.querySelector('tr.replace-row')).not.toBeNull();
    expect(target.querySelector('#uses-1')).toBeNull();
  });

  it('opening "used by" closes that row\'s replace confirm: R14 the other way round', async () => {
    const refAsset = mkAsset(1, 'ref.pdf', [10]);
    component = mount(RunAssetsTab, {
      target,
      props: baseProps({ assets: [refAsset], miniProjects: [mkMp(10, 'MP A', '![](ref.pdf)')] }),
    });
    flushSync();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['NEW'], 'ref.pdf', { type: 'application/pdf' }));
    await settle();
    expect(target.querySelector('tr.replace-row')).not.toBeNull();
    (target.querySelector('button.uses-chip') as HTMLButtonElement).click();
    flushSync();
    expect(target.querySelector('#uses-1')).not.toBeNull();
    expect(target.querySelector('tr.replace-row')).toBeNull();
  });

  it('a replace that moves its row under Size sort keeps focus on that row\'s ↻', async () => {
    (replaceRunAsset as any).mockResolvedValue(undefined);
    const sized = (id: number, name: string, size: number) => ({ ...mkAsset(id, name), file_size: size });
    const box: any = $state({
      ...baseProps({ assets: [sized(1, 'a.pdf', 100), sized(2, 'b.pdf', 200), sized(3, 'c.pdf', 300)] }),
    });
    box.onRefetchAssets = vi.fn(async () => {
      box.assets = [sized(1, 'a.pdf', 999), sized(2, 'b.pdf', 200), sized(3, 'c.pdf', 300)];
    });
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    findButton(target, /^Size$/)!.click();
    flushSync();
    const rb = () => target.querySelector('button[data-action="replace"][aria-label="Replace a.pdf"]') as HTMLButtonElement;
    rb().click();
    flushSync();
    pickReplaceFile(new File(['NEWER'], 'a.pdf', { type: 'application/pdf' }));
    await settle();
    findButton(target, /^(Delete|Replace)$/)!.click();
    await settle();
    await settle();
    expect(box.onRefetchAssets).toHaveBeenCalledTimes(1);
    expect(Array.from(target.querySelectorAll('tbody tr a')).map((a) => a.textContent?.trim()))
      .toEqual(['b.pdf', 'c.pdf', 'a.pdf']);
    expect(document.activeElement).toBe(rb());
  });
});

// ---- Polish 3 Task 7 — "0 uses" is a label (D87) ----
describe('RunAssetsTab (Polish 3 — 0 uses)', () => {
  it('0 uses renders a span, not a button, with no panel', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(1, 'a.pdf')] }) });
    flushSync();
    const row = target.querySelector('tr[data-asset-id="1"]')!;
    const chip = row.querySelector('.uses-chip')!;
    expect(chip.tagName).toBe('SPAN');
    expect(chip.textContent).toBe('0 uses');
    expect(chip.classList.contains('uses-off')).toBe(true);
    expect(chip.hasAttribute('aria-expanded')).toBe(false);
    expect(chip.hasAttribute('aria-controls')).toBe(false);
    expect(row.querySelector('button.uses-chip')).toBeNull();
    (chip as HTMLElement).click();
    flushSync();
    expect(target.querySelector('#uses-1')).toBeNull();
  });

  it('a focused chip that drops to 0 on reload repairs focus to the row\'s next control, else the heading', async () => {
    const box: any = $state(baseProps({ assets: [mkAsset(1, 'a.pdf', [10])], miniProjects: [mkMp(10, 'M', '![](a.pdf)')] }));
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    const chip = target.querySelector('button.uses-chip') as HTMLButtonElement;
    chip.click();
    flushSync();
    chip.focus();
    expect(target.querySelector('#uses-1')).not.toBeNull();
    // A reload: no mini-project uses a.pdf any more.
    box.assets = [mkAsset(1, 'a.pdf')];
    await settle();
    expect(target.querySelector('button.uses-chip')).toBeNull();
    expect(target.querySelector('#uses-1')).toBeNull();
    expect(document.activeElement).toBe(replaceBtn());
    // The uses come back: the panel stays closed (the open id was dropped).
    box.assets = [mkAsset(1, 'a.pdf', [10])];
    await settle();
    expect(target.querySelector('#uses-1')).toBeNull();
    unmount(component); component = null;

    // A closed version disables Replace and Delete: focus goes to the heading.
    const off: any = $state(baseProps({ assets: [mkAsset(1, 'a.pdf', [10])], miniProjects: [mkMp(10, 'M', '![](a.pdf)')], versionIsDisabled: true }));
    component = mount(RunAssetsTab, { target, props: off });
    flushSync();
    (target.querySelector('button.uses-chip') as HTMLButtonElement).focus();
    off.miniProjects = [];
    await settle();
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toContain('Assets');
  });

  it('a chip that keeps its uses on reload keeps the focus', async () => {
    const box: any = $state(baseProps({ assets: [mkAsset(1, 'a.pdf', [10])], miniProjects: [mkMp(10, 'M', '![](a.pdf)')] }));
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    const chip = target.querySelector('button.uses-chip') as HTMLButtonElement;
    chip.focus();
    box.miniProjects = [mkMp(10, 'M', '![](a.pdf)'), mkMp(11, 'N', '![](a.pdf)')];
    box.assets = [mkAsset(1, 'a.pdf', [10, 11])];
    await settle();
    expect(document.activeElement).toBe(chip);
    expect(chip.textContent).toBe('2 uses');
  });

  it('the used-by panel keeps focus when only its entry goes', async () => {
    const both = () => [mkMp(10, 'M', '![](a.pdf)'), mkMp(11, 'N', '![](a.pdf)'), mkMp(12, 'O', '![](a.pdf)')];
    const box: any = $state(baseProps({ assets: [mkAsset(1, 'a.pdf', [10, 11, 12])], miniProjects: both() }));
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    (target.querySelector('button.uses-chip') as HTMLButtonElement).click();
    flushSync();
    const edits = () => Array.from(target.querySelectorAll('#uses-1 button')) as HTMLButtonElement[];
    // The middle entry goes: the next Edit takes focus.
    edits()[1].focus();
    box.assets = [mkAsset(1, 'a.pdf', [10, 12])];
    await settle();
    expect(edits()).toHaveLength(2);
    expect(document.activeElement).toBe(edits()[1]);
    // The last entry goes: the chip takes focus.
    box.assets = [mkAsset(1, 'a.pdf', [10])];
    await settle();
    expect(edits()).toHaveLength(1);
    expect(document.activeElement).toBe(target.querySelector('button.uses-chip'));
  });

  it('a focused chip repairs focus when its mini-project leaves the list before the assets reload', async () => {
    const box: any = $state(baseProps({ assets: [mkAsset(1, 'a.pdf', [10])], miniProjects: [mkMp(10, 'M', '')] }));
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    (target.querySelector('button.uses-chip') as HTMLButtonElement).focus();
    box.miniProjects = [];  // a delete refetches mini-projects first; referenced_by still lists 10
    await settle();
    expect(target.querySelector('button.uses-chip')).toBeNull();
    expect(document.activeElement).toBe(replaceBtn());
  });

  it('focus inside the open "used by" panel also repairs when the uses drop to 0', async () => {
    const box: any = $state(baseProps({ assets: [mkAsset(1, 'a.pdf', [10])], miniProjects: [mkMp(10, 'M', '![](a.pdf)')] }));
    component = mount(RunAssetsTab, { target, props: box });
    flushSync();
    (target.querySelector('button.uses-chip') as HTMLButtonElement).click();
    flushSync();
    const edit = target.querySelector('#uses-1 button') as HTMLButtonElement;
    edit.focus();
    expect(document.activeElement).toBe(edit);
    box.assets = [mkAsset(1, 'a.pdf')];
    await settle();
    expect(target.querySelector('#uses-1')).toBeNull();
    expect(document.activeElement).toBe(replaceBtn());
  });
});

describe('RunAssetsTab — a file used only by mini-projects the tab does not list (Task 18)', () => {
  // Mini-project 99 belongs to an unpublished block: the server counts it, the tab does not list it.
  const assets = () => [mkAsset(1, 'orphan.pdf'), mkAsset(2, 'hidden.pdf', [99]), mkAsset(3, 'both.pdf', [10, 99])];
  const mps = () => [mkMp(10, 'MP1', 'See ![ref](both.pdf).')];
  const row = (id: number) => target.querySelector<HTMLElement>(`tr[data-asset-id="${id}"]`)!;
  const names = () => Array.from(target.querySelectorAll('a')).map((a) => a.textContent?.trim());

  it('reads "Used, not listed here", with no uses button', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: assets(), miniProjects: mps() }) });
    flushSync();
    expect(row(2).textContent).toContain('Used, not listed here');
    expect(row(2).querySelector('button.uses-chip')).toBeNull();
    expect(row(2).textContent).not.toContain('0 uses');
    expect(row(3).querySelector('button.uses-chip')!.textContent!.trim()).toBe('1 use');
  });

  it('counts under Referenced, not Orphan, and the filters place it so', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: assets(), miniProjects: mps() }) });
    flushSync();
    expect(findButton(target, /Orphan \(1\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(2\)/)).toBeTruthy();
    findButton(target, /Orphan/)!.click();
    flushSync();
    expect(names()).toContain('orphan.pdf');
    expect(names()).not.toContain('hidden.pdf');
    findButton(target, /Referenced/)!.click();
    flushSync();
    expect(names()).toContain('hidden.pdf');
    expect(names()).not.toContain('orphan.pdf');
  });

  it('with no mini-projects listed at all (version not available), a used file is still not an orphan (Codex)', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: assets(), miniProjects: [] }) });
    flushSync();
    expect(row(2).textContent).toContain('Used, not listed here');
    expect(row(3).textContent).toContain('Used, not listed here');
    expect(findButton(target, /Orphan \(1\)/)).toBeTruthy();
    expect(findButton(target, /Referenced \(2\)/)).toBeTruthy();
    findButton(target, /Orphan/)!.click();
    flushSync();
    expect(names()).toEqual(['orphan.pdf']);
  });

  it('Replace of a file used only by unlisted mini-projects says they will point at the new content (Codex)', async () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: [mkAsset(2, 'hidden.pdf', [99])], miniProjects: [] }) });
    flushSync();
    replaceBtn()!.click();
    flushSync();
    pickReplaceFile(new File(['N'], 'hidden.pdf', { type: 'application/pdf' }));
    await settle();
    expect(target.querySelector('tr.replace-row .warning')?.textContent).toContain('Mini-projects that reference this file will continue to point at the new content.');
  });

  it('while the mini-projects load, the column shows "—" as before', () => {
    component = mount(RunAssetsTab, { target, props: baseProps({ assets: assets(), miniProjects: null }) });
    flushSync();
    expect(row(2).textContent).not.toContain('Used, not listed here');
    expect(findButton(target, /Orphan \(3\)/)).toBeTruthy();
  });
});

describe('RunAssetsTab — a disabled version (read-only runs)', () => {
  const offError = () => new ApiError(403, 'Run version is disabled');

  function mountWith(extra: Record<string, unknown>) {
    // The page shows the run unless a test says otherwise.
    const props = $state({ ...baseProps(), versionIsDisabled: false, onVersionOff: vi.fn(() => true), ...extra });
    component = mount(RunAssetsTab, { target, props: props as any });
    flushSync();
    return props;
  }

  it('the empty list leaves out the upload invitation', () => {
    mountWith({ versionIsDisabled: true });
    expect(target.textContent).toContain('No assets yet.');
    expect(target.textContent).not.toMatch(/Drop files here|click \+ Upload/);
  });

  it('a refused upload shows the server\'s words and reports the run', async () => {
    (uploadRunAsset as any).mockRejectedValue(offError());
    const props = mountWith({ runId: 5 });
    target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], 'a.pdf')]));
    await settle();
    expect(target.textContent).toContain('Run version is disabled');
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
  });

  it('a refused replace shows the server\'s words and reports the run', async () => {
    (replaceRunAsset as any).mockRejectedValue(offError());
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'doc.pdf')] });
    replaceBtn()!.click();
    pickReplaceFile(new File(['y'], 'new.pdf'));
    flushSync();
    findButton(target, /^Replace$/)!.click();
    await settle();
    expect(target.textContent).toContain('Run version is disabled');
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
  });

  it('a refused force delete shows the server\'s words, not lost permission', async () => {
    (deleteRunAsset as any).mockRejectedValue(offError());
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'ref.pdf', [10])], miniProjects: [mkMp(10, 'M', '![](ref.pdf)')] });
    (target.querySelector('button[aria-label="Delete ref.pdf"]') as HTMLButtonElement).click();
    flushSync();
    const box = target.querySelector('input[type="checkbox"][data-role="danger-ack"]') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    findButton(target, /Force delete/i)!.click();
    await settle();
    const said = toasts.list.map((t) => t.message).join(' ') + (target.textContent ?? '');
    expect(said).toContain('Run version is disabled');
    expect(said).not.toMatch(/no longer have permission/i);
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
  });

  it('the version turning off closes an open delete confirm; focus goes to the heading', async () => {
    const props = mountWith({ assets: [mkAsset(1, 'a.pdf')] });
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    await settle();
    expect(target.querySelector('tr.delete-row')).not.toBeNull();
    props.versionIsDisabled = true;
    await settle();
    expect(target.querySelector('tr.delete-row')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('h2'));
    expect(deleteRunAsset).not.toHaveBeenCalled();
  });

  it('a bulk delete stops after the first version refusal', async () => {
    (deleteRunAsset as any).mockRejectedValue(offError());
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf'), mkAsset(3, 'c.pdf')] });
    (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 3 selected/i)!.click();
    flushSync();
    findButton(target, /^Delete$/)!.click();
    await settle();
    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
    expect(target.textContent).toContain('Run version is disabled');
    // Nothing was deleted, so all three stay selected.
    expect(target.textContent).toContain('3 selected');
  });

  it('a 404 earlier in the bulk cannot overwrite its refusal banner when the timer fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      (deleteRunAsset as any)
        .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
        .mockRejectedValueOnce(offError());
      const props = mountWith({ runId: 5, assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf')] });
      props.onVersionOff = vi.fn(() => { props.versionIsDisabled = true; return true; });
      (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
      flushSync();
      findButton(target, /Delete 2 selected/i)!.click();
      flushSync();
      findButton(target, /^Delete$/)!.click();
      await settle();
      expect(target.textContent).toContain('Run version is disabled');
      await vi.advanceTimersByTimeAsync(500);
      flushSync();
      expect(target.textContent).toContain('Run version is disabled');
      expect(target.textContent).not.toMatch(/deleted by another user/i);
    } finally {
      vi.useRealTimers();
    }
  });

  function held<T>() {
    let release!: (v: T) => void;
    let fail!: (e: unknown) => void;
    const p = new Promise<T>((res, rej) => { release = res; fail = rej; });
    return { p, release, fail };
  }

  it('a multi-file upload stops sending once the version turns off', async () => {
    const first = held<unknown>();
    (uploadRunAsset as any).mockImplementation(() => first.p);
    const props = mountWith({ runId: 5 });
    target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], 'a.pdf'), new File(['y'], 'b.pdf')]));
    await settle();
    props.versionIsDisabled = true;
    flushSync();
    first.release(mkAsset(1, 'a.pdf'));
    await settle();
    expect(uploadRunAsset).toHaveBeenCalledTimes(1);
    expect(props.onRefetchAssets).toHaveBeenCalled();
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("This run's course version is disabled.");
  });

  it('a delete refused after the tab closed still reports the run', async () => {
    const answer = held<unknown>();
    (deleteRunAsset as any).mockImplementation(() => answer.p);
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'a.pdf')] });
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    await settle();
    findButton(target, /^Delete$/)!.click();
    await settle();
    unmount(component!);
    component = null;
    answer.fail(offError());
    await settle();
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
  });

  it('a bulk delete that the flag stops part-way keeps the unsent files selected', async () => {
    const first = held<unknown>();
    (deleteRunAsset as any).mockImplementation(() => first.p);
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'a.pdf'), mkAsset(2, 'b.pdf'), mkAsset(3, 'c.pdf')] });
    (target.querySelector('input[aria-label="Select all"]') as HTMLInputElement).click();
    flushSync();
    findButton(target, /Delete 3 selected/i)!.click();
    flushSync();
    findButton(target, /^Delete$/)!.click();
    await settle();
    props.versionIsDisabled = true;
    flushSync();
    first.release(undefined);
    await settle();
    expect(deleteRunAsset).toHaveBeenCalledTimes(1);
    expect(target.textContent).toContain('Deleted 1 of 3.');
    expect(target.textContent).toContain('2 selected');
    expect(target.textContent).toContain("This run's course version is disabled.");
  });

  it('an upload refused after the tab closed still reports the run', async () => {
    const answer = held<unknown>();
    (uploadRunAsset as any).mockImplementation(() => answer.p);
    const props = mountWith({ runId: 5 });
    target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], 'a.pdf')]));
    await settle();
    unmount(component!);
    component = null;
    answer.fail(offError());
    await settle();
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
  });

  it.each([[true, 1], [false, 0]])('an upload or replace refused after the tab closed toasts its words only while the run is shown (%s)', async (shown, count) => {
    for (const kind of ['upload', 'replace'] as const) {
      const answer = held<unknown>();
      (uploadRunAsset as any).mockImplementation(() => answer.p);
      (replaceRunAsset as any).mockImplementation(() => answer.p);
      clearToasts();
      mountWith({ runId: 5, assets: [mkAsset(1, 'doc.pdf')], onVersionOff: vi.fn(() => shown) });
      if (kind === 'upload') {
        target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], 'a.pdf')]));
      } else {
        replaceBtn()!.click();
        pickReplaceFile(new File(['y'], 'new.pdf'));
        flushSync();
        findButton(target, /^Replace$/)!.click();
      }
      await settle();
      unmount(component!);
      component = null;
      answer.fail(offError());
      await settle();
      const said = kind === 'upload' ? "Could not upload 'a.pdf': Run version is disabled" : "Could not replace 'doc.pdf': Run version is disabled";
      expect(toasts.list.filter((t) => t.message === said)).toHaveLength(count);
    }
  });

  it('a replace refused after the tab closed still reports the run', async () => {
    const answer = held<unknown>();
    (replaceRunAsset as any).mockImplementation(() => answer.p);
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'doc.pdf')] });
    replaceBtn()!.click();
    pickReplaceFile(new File(['y'], 'new.pdf'));
    flushSync();
    findButton(target, /^Replace$/)!.click();
    await settle();
    unmount(component!);
    component = null;
    answer.fail(offError());
    await settle();
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
  });

  // The mocks ignore the abort signal: an overlapping request the run change did not abort.
  it('an upload refused after the tab moved to another run shows nothing there', async () => {
    const answer = held<unknown>();
    (uploadRunAsset as any).mockImplementation(() => answer.p);
    const props = mountWith({ runId: 5 });
    target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], 'a.pdf'), new File(['y'], 'b.pdf')]));
    await settle();
    props.runId = 6;
    flushSync();
    answer.fail(offError());
    await settle();
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
    expect(target.querySelector('[role="alert"]')).toBeNull();
    expect(uploadRunAsset).toHaveBeenCalledTimes(1);
  });

  it('a multi-file upload sends no more files once the tab shows another run', async () => {
    const answer = held<unknown>();
    (uploadRunAsset as any).mockImplementationOnce(() => answer.p).mockResolvedValue(mkAsset(2, 'b.pdf'));
    const props = mountWith({ runId: 5 });
    target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], 'a.pdf'), new File(['y'], 'b.pdf')]));
    await settle();
    props.runId = 6;
    flushSync();
    // The first file lands fine; the second is never sent to the old run.
    answer.release(mkAsset(1, 'a.pdf'));
    await settle();
    expect(uploadRunAsset).toHaveBeenCalledTimes(1);
  });

  it("an upload ending after the tab moved to another run leaves that run's upload bar", async () => {
    const first = held<unknown>();
    const second = held<unknown>();
    (uploadRunAsset as any).mockImplementationOnce(() => first.p).mockImplementationOnce(() => second.p);
    const props = mountWith({ runId: 5 });
    const drop = (name: string) =>
      target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], name)]));
    drop('a.pdf');
    await settle();
    props.runId = 6;
    flushSync();
    drop('b.pdf');
    await settle();
    expect(target.textContent).toContain('Uploading 0 of 1');
    first.release(mkAsset(1, 'a.pdf'));
    await settle();
    expect(target.textContent).toContain('Uploading 0 of 1');
    second.release(mkAsset(2, 'b.pdf'));
    await settle();
    expect(target.textContent).not.toContain('Uploading');
  });

  it('an older upload on the same run cannot bring back a bar the newer one cleared', async () => {
    const older = held<unknown>();
    const newer = held<unknown>();
    (uploadRunAsset as any).mockImplementationOnce(() => older.p).mockImplementationOnce(() => newer.p)
      .mockImplementation(() => Promise.resolve(mkAsset(9, 'c.pdf')));
    mountWith({ runId: 5 });
    const drop = (...names: string[]) =>
      target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent(names.map((n) => new File(['x'], n))));
    drop('a.pdf', 'c.pdf');
    await settle();
    drop('b.pdf');
    await settle();
    newer.release(mkAsset(2, 'b.pdf'));
    await settle();
    expect(target.textContent).not.toContain('Uploading');
    older.release(mkAsset(1, 'a.pdf'));
    await settle();
    expect(target.textContent).not.toContain('Uploading');
  });

  it.each([['saved', true], ['gone (404)', false]])('a replace (%s) whose refresh lands after the tab moved to another run leaves focus alone there', async (_n, ok) => {
    const refresh = held<void>();
    (replaceRunAsset as any).mockImplementation(() => ok
      ? Promise.resolve(mkAsset(1, 'doc.pdf'))
      : Promise.reject(Object.assign(new Error('gone'), { status: 404 })));
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'doc.pdf')], onRefetchAssets: vi.fn(() => refresh.p) });
    replaceBtn()!.click();
    pickReplaceFile(new File(['y'], 'new.pdf'));
    flushSync();
    findButton(target, /^Replace$/)!.click();
    await settle();
    props.runId = 6;
    flushSync();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    refresh.release();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('a replace refused after the tab moved to another run shows nothing there', async () => {
    const answer = held<unknown>();
    (replaceRunAsset as any).mockImplementation(() => answer.p);
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'doc.pdf')] });
    replaceBtn()!.click();
    pickReplaceFile(new File(['y'], 'new.pdf'));
    flushSync();
    findButton(target, /^Replace$/)!.click();
    await settle();
    props.runId = 6;
    flushSync();
    answer.fail(offError());
    await settle();
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
    expect(target.querySelector('[role="alert"]')).toBeNull();
  });

  it("a parallel upload's late 409 keeps the version banner", async () => {
    const first = held<unknown>();
    const second = held<unknown>();
    (uploadRunAsset as any).mockImplementationOnce(() => first.p).mockImplementationOnce(() => second.p);
    const props = mountWith({ runId: 5 });
    props.onVersionOff = vi.fn(() => { props.versionIsDisabled = true; return true; });
    const drop = (name: string) =>
      target.querySelector('section.run-assets-tab')!.dispatchEvent(makeDropEvent([new File(['x'], name)]));
    drop('a.pdf');
    await settle();
    drop('b.pdf');
    await settle();
    first.fail(offError());
    await settle();
    expect(target.textContent).toContain('Run version is disabled');
    second.fail(Object.assign(new Error('exists'), { status: 409 }));
    await settle();
    expect(target.textContent).toContain('Run version is disabled');
    expect(target.textContent).not.toContain("An asset named 'b.pdf' already exists");
  });

  it('a delete refused after the page was left shows no toast', async () => {
    const answer = held<unknown>();
    (deleteRunAsset as any).mockImplementation(() => answer.p);
    clearToasts();
    mountWith({ runId: 5, assets: [mkAsset(1, 'a.pdf')], onVersionOff: vi.fn(() => false) });
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    await settle();
    findButton(target, /^Delete$/)!.click();
    await settle();
    unmount(component!);
    component = null;
    answer.fail(offError());
    await settle();
    expect(toasts.list.some((t) => t.message.includes('Run version is disabled'))).toBe(false);
  });

  it('a delete refused after the tab moved to another run reports the first run without a toast', async () => {
    const answer = held<unknown>();
    (deleteRunAsset as any).mockImplementation(() => answer.p);
    const props = mountWith({ runId: 5, assets: [mkAsset(1, 'a.pdf')] });
    (target.querySelector('button[aria-label="Delete a.pdf"]') as HTMLButtonElement).click();
    await settle();
    findButton(target, /^Delete$/)!.click();
    await settle();
    props.runId = 6;
    flushSync();
    answer.fail(offError());
    await settle();
    expect(props.onVersionOff).toHaveBeenCalledWith(5);
    expect(toasts.list.some((t) => t.message.includes('Run version is disabled'))).toBe(false);
  });
});
