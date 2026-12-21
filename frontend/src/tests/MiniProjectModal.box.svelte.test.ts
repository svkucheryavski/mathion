import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, type ComponentProps } from 'svelte';
import MiniProjectModal from '../components/runs/MiniProjectModal.svelte';
import modalSource from '../components/runs/MiniProjectModal.svelte?raw';
import { __resetGuardsForTests } from '../lib/router.svelte';
import type { Course, MiniProjectResponse, BlockResponse } from '../lib/types';
import { settle } from './support/settle';
import { toasts, clearToasts } from '../stores/toasts.svelte';

type ModalProps = ComponentProps<typeof MiniProjectModal>;

const course: Course = { id: 1, slug: 'c', name: 'C', description: '', is_admin: true, is_main_admin: true };
const blocks: BlockResponse[] = [
  { id: 1, version_id: 7, title: 'Intro', slug: 'intro', order: 5, info: '', info_html: '', published_at: '2026-12-03T10:00:00Z' },
  { id: 2, version_id: 7, title: 'Theory', slug: 'theory', order: 9, info: '', info_html: '', published_at: '2026-12-03T10:00:00Z' },
];

// A draft whose publish preconditions are all met (2099 deadlines, before runEndDate).
function mp(o: Partial<MiniProjectResponse> = {}): MiniProjectResponse {
  return {
    id: 99, run_id: 10, block_id: 2, title: 'Mini project for Block 2',
    assignment_md: 'orig text', assignment_html: '<p>orig text</p>',
    soft_deadline: '2099-06-01T10:00:00Z', hard_deadline: '2099-06-15T10:00:00Z',
    resubmission_deadline: '2099-06-20T10:00:00Z',
    is_published: false, first_submitted_at: null,
    created_at: '2099-05-01T00:00:00Z', updated_at: '2099-05-01T00:00:00Z',
    ...o,
  };
}

function jres(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status < 400, status,
    json: () => Promise.resolve(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}

const fetchSpy = vi.fn();
const originalFetch = globalThis.fetch;
let cmp: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(() => jres([]));
  (globalThis as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch;
  document.body.innerHTML = '';
  __resetGuardsForTests();
});

afterEach(() => {
  if (cmp) unmount(cmp);
  cmp = null;
  (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
});

function baseProps(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: 10, mode: 'edit', initial: mp(), availableBlocks: [], currentBlock: blocks[1], blocks,
    runIsPublished: true, versionIsDisabled: false, runEndDate: '2099-06-30', course,
    onClose: vi.fn(), onSaved: vi.fn().mockResolvedValue(undefined), onNavigateToTab: vi.fn(),
    ...over,
  };
}
function open(props: Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  cmp = mount(MiniProjectModal, { target, props: props as ModalProps });
}
function reopen(props: Record<string, unknown>) {
  if (cmp) unmount(cmp);
  cmp = null;
  document.body.innerHTML = '';
  open(props);
}

const panel = () => document.querySelector<HTMLElement>('section.modal-panel')!;
const box = () => panel().querySelector<HTMLElement>('[data-testid="publish-preconditions"]');
const bullets = () => [...box()!.querySelectorAll('li')].map((li) => li.textContent);
const btn = (a: string) => panel().querySelector<HTMLButtonElement>(`button[data-action="${a}"]`);
const ta = () => panel().querySelector<HTMLTextAreaElement>('textarea')!;
const hardInput = () => panel().querySelectorAll<HTMLInputElement>('input[type="datetime-local"]')[1];
function type(text: string) {
  ta().value = text;
  ta().dispatchEvent(new Event('input', { bubbles: true }));
}

describe('MiniProjectModal — the precondition box up front (D13, D21, R22)', () => {
  it('shows without a Publish click while editing an unpublished mini-project with an unmet precondition', async () => {
    open(baseProps({ initial: mp({ hard_deadline: null }) }));
    await settle();
    expect(box()).not.toBeNull();
    expect(box()!.querySelector('.mpm-box-head')!.textContent).toBe('Cannot publish yet');
    expect(bullets()).toEqual(['Hard deadline must be set']);
  });

  it('never shows when creating, nor on a published mini-project', async () => {
    open(baseProps({ mode: 'create', initial: null, currentBlock: null, availableBlocks: blocks }));
    await settle();
    expect(box()).toBeNull();
    reopen(baseProps({ initial: mp({ is_published: true, hard_deadline: null }) }));
    await settle();
    expect(box()).toBeNull();
  });

  it('follows the fields on screen: fixing a deadline removes its line, clearing the assignment adds one (D21)', async () => {
    open(baseProps({ initial: mp({ hard_deadline: null }) }));
    await settle();
    hardInput().value = '2099-06-16T10:00';
    hardInput().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(box()).toBeNull();
    type('');
    await settle();
    expect(bullets()).toEqual(['Assignment text is required']);
  });

  it('typing into a mini-project whose preconditions are all met never shows it (R22)', async () => {
    open(baseProps());
    await settle();
    expect(box()).toBeNull();
    type('more text');
    await settle();
    expect(box()).toBeNull();
    expect(btn('publish')!.title).toBe('Save your changes first');
  });

  it('keeps its list role and draws the "·" without reading it aloud', async () => {
    open(baseProps({ initial: mp({ hard_deadline: null }) }));
    await settle();
    expect(box()!.querySelector('ul.mpm-box-list')?.getAttribute('role')).toBe('list');
    // jsdom cannot evaluate content alt text, so read the rule from the source.
    // A plain value first, for a browser that drops the alt-text form.
    expect(modalSource).toMatch(/\.mpm-box-list li::before \{ content: '· '; content: '· ' \/ ''; \}/);
  });

  it('is information, not an alert: it has no live role', async () => {
    open(baseProps({ initial: mp({ hard_deadline: null }) }));
    await settle();
    expect(box()!.hasAttribute('role')).toBe(false);
  });

  it('wires each field\'s aria-describedby to its bullets whenever it shows, without a click', async () => {
    open(baseProps({ initial: mp({ hard_deadline: null, assignment_md: '' }) }));
    await settle();
    const lis = [...box()!.querySelectorAll('li')];
    const assign = lis.find((li) => li.textContent === 'Assignment text is required')!;
    const hard = lis.find((li) => li.textContent === 'Hard deadline must be set')!;
    expect(ta().getAttribute('aria-describedby')?.split(/\s+/)).toContain(assign.id);
    expect(hardInput().getAttribute('aria-describedby')?.split(/\s+/)).toContain(hard.id);
  });

  it('Publish is disabled with D13\'s title while it shows, even when the form is also dirty', async () => {
    open(baseProps({ initial: mp({ hard_deadline: null }) }));
    await settle();
    expect(btn('publish')!.disabled).toBe(true);
    expect(btn('publish')!.title).toBe('Resolve the listed preconditions first');
    type('more text');
    await settle();
    expect(btn('publish')!.title).toBe('Resolve the listed preconditions first');
  });

  it('a confirm opened before a precondition broke refuses it; focus goes to × (D13)', async () => {
    const props = $state(baseProps());
    open(props);
    await settle();
    btn('publish')!.click();
    await settle();
    props.runIsPublished = false;
    await settle();
    btn('confirm-publish')!.click();
    await settle();
    expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes('/publish'))).toBe(false);
    expect(bullets()).toContain('Run must be published — Open Overview to publish.');
    expect(btn('publish')!.disabled).toBe(true);
    expect(document.activeElement).toBe(panel().querySelector('header.modal-head button[aria-label="Close"]'));
  });

  it('the version turning off closes an open publish confirm; nothing is sent (D13)', async () => {
    const props = $state(baseProps());
    open(props);
    await settle();
    btn('publish')!.click();
    await settle();
    props.versionIsDisabled = true;
    await settle();
    expect(btn('confirm-publish')).toBeNull();
    expect(btn('publish')).toBeNull();
    expect(box()).toBeNull();
    expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes('/publish'))).toBe(false);
    expect(panel().contains(document.activeElement)).toBe(true);
  });
});

const OFF_DETAIL = 'Run version is disabled';
const dates = () => [...panel().querySelectorAll<HTMLInputElement>('input[type="datetime-local"]')];
// Routes the dialog calls; `refuse` lists the writes that answer the version refusal.
function routes(refuse: string[], html = '<p>Rendered</p>') {
  fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url);
    const m = init?.method ?? 'GET';
    if (u.endsWith('/render')) return jres({ html });
    if (refuse.includes(`${m} ${u.replace(/^.*\/api/, '/api')}`)) return jres({ detail: OFF_DETAIL }, 403);
    if (u.endsWith('/api/runs/10/assets') && m === 'GET') {
      return jres([{ id: 5, run_id: 10, filename: 'a.png', file_size: 10, mime_type: 'image/png', uploaded_at: '2099-05-01T00:00:00Z',
        uploaded_by: 1, uploaded_by_email: null, is_referenced: false, referenced_by: [] }]);
    }
    return jres({});
  });
}
function expectFrozen(text: string) {
  expect(ta().readOnly).toBe(true);
  expect(ta().value).toBe(text);
  expect(panel().querySelector('[data-testid="asset-sidebar"]')).toBeNull();
  for (const d of dates()) expect(d.disabled).toBe(true);
  expect(box()).toBeNull();
  for (const a of ['save', 'discard', 'publish']) expect(btn(a)).toBeNull();
}

describe('MiniProjectModal — a disabled version', () => {
  it('view: the rendered text, disabled dates, no box or buttons; heading reads View', async () => {
    routes([]);
    open(baseProps({ view: true, versionIsDisabled: true, initial: mp({ hard_deadline: null }) }));
    await settle();
    expect(panel().querySelector('#mp-modal-title')!.textContent).toBe('View — Block 2 — Theory');
    expect(panel().querySelector('.preview')!.textContent).toBe('Rendered');
    expect(panel().querySelector('.md-card')!.getAttribute('tabindex')).toBe('0');
    expect(panel().querySelector('textarea')).toBeNull();
    expect(panel().querySelector('.tabs')).toBeNull();
    expect(dates()).toHaveLength(3);
    for (const d of dates()) expect(d.disabled).toBe(true);
    expect(box()).toBeNull();
    for (const a of ['save', 'discard', 'publish']) expect(btn(a)).toBeNull();
  });

  it('view: a failed render shows the saved HTML', async () => {
    fetchSpy.mockImplementation((url: string) =>
      String(url).endsWith('/render') ? jres({ detail: 'Unknown asset' }, 422) : jres([]));
    open(baseProps({ view: true, versionIsDisabled: true }));
    await settle();
    expect(panel().querySelector('.preview')!.textContent).toBe('orig text');
  });

  it('view stays read-only when the version comes back on', async () => {
    routes([]);
    const props = $state(baseProps({ view: true, versionIsDisabled: true }));
    open(props);
    await settle();
    props.versionIsDisabled = false;
    props.view = false;
    await settle();
    expect(panel().querySelector('textarea')).toBeNull();
    expect(btn('save')).toBeNull();
  });

  it('a save refused for the version freezes the dialog, keeps the text and reports the run', async () => {
    routes(['PATCH /api/mini-projects/99']);
    const onVersionOff = vi.fn();
    open(baseProps({ onVersionOff }));
    await settle();
    type('new text');
    await settle();
    btn('save')!.click();
    await settle();
    expectFrozen('new text');
    expect(panel().querySelector('[role="alert"]')!.textContent).toBe(OFF_DETAIL);
    expect(onVersionOff).toHaveBeenCalledWith(10);
    expect(document.activeElement).toBe(ta());
  });

  it('a save from Preview comes back to the source text', async () => {
    routes(['PATCH /api/mini-projects/99']);
    open(baseProps());
    await settle();
    type('new text');
    await settle();
    btn('preview')!.click();
    await settle();
    expect(panel().querySelector('textarea')).toBeNull();
    btn('save')!.click();
    await settle();
    expectFrozen('new text');
  });

  it('the version turning off freezes an open edit dialog at once', async () => {
    routes([]);
    const props = $state(baseProps());
    open(props);
    await settle();
    type('new text');
    ta().focus();
    await settle();
    props.versionIsDisabled = true;
    await settle();
    expectFrozen('new text');
    expect(document.activeElement).toBe(ta());
    expect(fetchSpy.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')).toBe(false);
  });

  it('the freeze keeps the cursor and selection where they were', async () => {
    routes([]);
    const props = $state(baseProps());
    open(props);
    await settle();
    type('new text');
    ta().focus();
    ta().setSelectionRange(2, 5, 'backward');
    ta().scrollTop = 40;
    await settle();
    props.versionIsDisabled = true;
    await settle();
    expect(document.activeElement).toBe(ta());
    expect([ta().selectionStart, ta().selectionEnd, ta().selectionDirection]).toEqual([2, 5, 'backward']);
    expect(ta().scrollTop).toBe(40);
  });

  it('a dialog frozen by its own refused save opens again when the page finds the version enabled', async () => {
    routes(['PATCH /api/mini-projects/99']);
    const props = $state(baseProps());
    props.onVersionOff = () => { props.versionIsDisabled = true; return true; };
    open(props);
    await settle();
    type('new text');
    await settle();
    btn('save')!.click();
    await settle();
    expectFrozen('new text');
    expect(panel().querySelector('.mpm-banner')!.textContent).toBe(OFF_DETAIL);
    // The page's latest version list shows it enabled again.
    props.versionIsDisabled = false;
    await settle();
    expect(ta().readOnly).toBe(false);
    expect(ta().value).toBe('new text');
    expect(btn('save')).not.toBeNull();
    expect(panel().querySelector('.mpm-banner')).toBeNull();
  });

  it('a freeze lifted again (version re-enabled) keeps the cursor and focus', async () => {
    routes([]);
    const props = $state(baseProps());
    open(props);
    await settle();
    type('new text');
    ta().focus();
    ta().setSelectionRange(2, 5);
    await settle();
    props.versionIsDisabled = true;
    await settle();
    props.versionIsDisabled = false;
    await settle();
    expect(ta().readOnly).toBe(false);
    expect(ta().value).toBe('new text');
    expect(document.activeElement).toBe(ta());
    expect([ta().selectionStart, ta().selectionEnd]).toEqual([2, 5]);
  });

  it('a freeze while focus is on the dialog panel puts the cursor back in the text', async () => {
    routes([]);
    const props = $state(baseProps());
    open(props);
    await settle();
    type('new text');
    ta().setSelectionRange(2, 5);
    panel().focus();
    await settle();
    expect(document.activeElement).toBe(panel());
    props.versionIsDisabled = true;
    await settle();
    expect(document.activeElement).toBe(ta());
    expect([ta().selectionStart, ta().selectionEnd]).toEqual([2, 5]);
  });

  it('a refused save keeps the cursor where it was in the text', async () => {
    routes(['PATCH /api/mini-projects/99']);
    open(baseProps());
    await settle();
    type('new text');
    ta().setSelectionRange(4, 4);
    await settle();
    btn('save')!.click();
    await settle();
    expect(document.activeElement).toBe(ta());
    expect([ta().selectionStart, ta().selectionEnd]).toEqual([4, 4]);
  });

  it('an upload refused for the version shows the server words and freezes', async () => {
    routes(['POST /api/runs/10/assets']);
    const onVersionOff = vi.fn();
    open(baseProps({ onVersionOff }));
    await settle();
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [new File(['x'], 'b.png', { type: 'image/png' })] } });
    ta().dispatchEvent(ev);
    await settle();
    expect(panel().querySelector('.mpm-banner')!.textContent).toBe(OFF_DETAIL);
    expectFrozen('orig text');
    expect(onVersionOff).toHaveBeenCalledWith(10);
  });

  it('an asset delete refused for the version shows the server words and freezes', async () => {
    routes(['DELETE /api/runs/10/assets/5']);
    const onVersionOff = vi.fn();
    open(baseProps({ onVersionOff }));
    await settle();
    panel().querySelector<HTMLElement>('[data-testid="asset-row-5"] [data-testid="delete-trash"] button')!.click();
    await settle();
    panel().querySelector<HTMLElement>('[data-testid="asset-row-5"] .inline-confirm button.confirm')!.click();
    await settle();
    expect(panel().querySelector('.mpm-banner')!.textContent).toBe(OFF_DETAIL);
    expectFrozen('orig text');
    expect(onVersionOff).toHaveBeenCalledWith(10);
  });

  it('a create dialog freezes too: no Create, the block select disabled', async () => {
    routes([]);
    const props = $state(baseProps({ mode: 'create', initial: null, currentBlock: null, availableBlocks: [blocks[0]] }));
    open(props);
    await settle();
    type('draft');
    props.versionIsDisabled = true;
    await settle();
    expect(ta().readOnly).toBe(true);
    expect(ta().value).toBe('draft');
    expect(btn('save')).toBeNull();
    expect(panel().querySelector<HTMLSelectElement>('select')!.disabled).toBe(true);
    expect(btn('cancel')).not.toBeNull();
  });

  it('a refusal that lands after the run changed reports the run it was sent for', async () => {
    let answer!: (r: Response) => void;
    routes([]);
    const base = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'PATCH' ? new Promise<Response>((r) => { answer = r; }) : base(url, init));
    const onVersionOff = vi.fn();
    const props = $state(baseProps({ onVersionOff }));
    open(props);
    await settle();
    type('new text');
    await settle();
    btn('save')!.click();
    await settle();
    props.runId = 11;
    answer(await jres({ detail: OFF_DETAIL }, 403));
    await settle();
    expect(onVersionOff).toHaveBeenCalledWith(10);
    expect(onVersionOff).not.toHaveBeenCalledWith(11);
  });

  it.each([[true, 1], [false, 0]])('a save refused after the dialog closed toasts its words only while the run is shown (%s)', async (shown, count) => {
    let answer!: (r: Response) => void;
    routes([]);
    const base = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'PATCH' ? new Promise<Response>((r) => { answer = r; }) : base(url, init));
    clearToasts();
    open(baseProps({ onVersionOff: () => shown }));
    await settle();
    type('new text');
    await settle();
    btn('save')!.click();
    await settle();
    // The tab unmounts the dialog (another tab of the same run, or another run).
    unmount(cmp!);
    cmp = null;
    answer(await jres({ detail: OFF_DETAIL }, 403));
    await settle();
    expect(toasts.list.filter((t) => t.message === `Could not save the mini-project: ${OFF_DETAIL}`)).toHaveLength(count);
  });

  it('the version turning off between the Publish confirm and the send sends nothing', async () => {
    routes([]);
    const props = $state(baseProps());
    open(props);
    await settle();
    btn('publish')!.click();
    await settle();
    btn('confirm-publish')!.click();
    props.versionIsDisabled = true;
    await settle();
    expect(fetchSpy.mock.calls.some((c) => String(c[0]).includes('/publish'))).toBe(false);
    expect(btn('publish')).toBeNull();
  });

  it.each([
    [403, OFF_DETAIL],
    [409, 'Cannot publish run on a disabled course version'],
  ])('a publish refused for the version (%i) freezes the dialog with the server words', async (status, words) => {
    routes([]);
    const base = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) =>
      String(url).endsWith('/publish') ? jres({ detail: words }, status) : base(url, init));
    const onVersionOff = vi.fn();
    open(baseProps({ onVersionOff }));
    await settle();
    btn('publish')!.click();
    await settle();
    btn('confirm-publish')!.click();
    await settle();
    expect(panel().querySelector('.mpm-banner')!.textContent).toBe(words);
    expectFrozen('orig text');
    expect(onVersionOff).toHaveBeenCalledWith(10);
  });

  it('a create refused for the version freezes the dialog and keeps the text', async () => {
    routes(['POST /api/runs/10/mini-projects']);
    const onVersionOff = vi.fn();
    open(baseProps({ mode: 'create', initial: null, currentBlock: null, availableBlocks: [blocks[0]], onVersionOff }));
    await settle();
    type('draft');
    await settle();
    btn('save')!.click();
    await settle();
    expect(panel().querySelector('.mpm-banner')!.textContent).toBe(OFF_DETAIL);
    expect(ta().readOnly).toBe(true);
    expect(ta().value).toBe('draft');
    expect(btn('save')).toBeNull();
    expect(onVersionOff).toHaveBeenCalledWith(10);
  });

  it('a create refused while focus is on Cancel leaves focus there', async () => {
    let answer!: (r: Response) => void;
    routes([]);
    const base = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'POST' && String(url).endsWith('/api/runs/10/mini-projects')
        ? new Promise<Response>((r) => { answer = r; }) : base(url, init));
    open(baseProps({ mode: 'create', initial: null, currentBlock: null, availableBlocks: [blocks[0]] }));
    await settle();
    type('draft');
    await settle();
    btn('save')!.click();
    await settle();
    btn('cancel')!.focus();
    answer(await jres({ detail: OFF_DETAIL }, 403));
    await settle();
    expect(panel().querySelector('.mpm-banner')!.textContent).toBe(OFF_DETAIL);
    expect(document.activeElement).toBe(btn('cancel'));
  });

  it('an upload still running when the dialog locks adds nothing to the text', async () => {
    let done!: (r: Response) => void;
    let signal: AbortSignal | undefined;
    routes([]);
    const base = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).endsWith('/api/runs/10/assets')) {
        signal = init.signal ?? undefined;
        return new Promise<Response>((r) => { done = r; });
      }
      return base(url, init);
    });
    const props = $state(baseProps());
    open(props);
    await settle();
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as unknown as DragEvent;
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [new File(['x'], 'b.png', { type: 'image/png' })] } });
    ta().dispatchEvent(ev);
    await settle();
    props.versionIsDisabled = true;
    await settle();
    expect(signal?.aborted).toBe(true);
    done(await jres({ id: 6, run_id: 10, filename: 'b.png', file_size: 1, mime_type: 'image/png', uploaded_at: '2099-05-01T00:00:00Z',
      uploaded_by: 1, uploaded_by_email: null, is_referenced: false, referenced_by: [] }));
    await settle();
    expectFrozen('orig text');
  });
});
