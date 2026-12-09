import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import SequenceAccordion from '../components/editor/SequenceAccordion.svelte';
import { createDirtyRegistry, DIRTY_REGISTRY_KEY } from '../lib/dirtyRegistry.svelte';
import { currentEditorVersion } from '../stores/currentEditorVersion.svelte';
import { navigate, currentRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import type { AdminTree, AdminTreeBlock, AdminTreeItem, AdminTreeSequence, AdminTreeVersion } from '../lib/types';
import { settle } from './support/settle';
import { mark } from './support/mark';
import { session } from '../stores/session.svelte';

const fetchSpy = vi.fn();
const originalFetch = globalThis.fetch;
function jres(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status < 400, status,
    json: () => Promise.resolve(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}

function mkVersion(over: Partial<AdminTreeVersion> = {}): AdminTreeVersion {
  return {
    id: 1, course_id: 1, state: 'created', is_disabled: false, info_md: '', info_html: '',
    max_quiz_attempts: 1, label: '', created_at: '2026-01-01T00:00:00Z', published_at: null,
    archived_at: null, content_updated_at: '2026-01-01T00:00:00Z', change: mark(), tree_change: mark(), run_count: null, ...over,
  };
}
const item: AdminTreeItem = {
  id: 9, sequence_id: 2, title: 'Page', slug: 'page', order: 1, type: 'static_page',
  content_md: '', content_html: '', video_url: null, script_url: null, questions_count: 0, change: mark(),
};
function mkSeq(over: Partial<AdminTreeSequence> = {}): AdminTreeSequence {
  return { id: 2, block_id: 3, title: 'Seq', slug: 'seq', order: 1, items: [], change: mark(), ...over };
}
// A published or archived version's block is published, unless `blockPublished` says otherwise.
function mkTree(seq: AdminTreeSequence, version = mkVersion(), blockPublished = version.state !== 'created'): AdminTree {
  const published_at = blockPublished ? '2026-12-03T10:00:00Z' : null;
  const block: AdminTreeBlock = { id: 3, version_id: 1, title: 'Block', slug: 'block', order: 1, info: '', info_html: '', change: mark(), tree_change: mark(), published_at, sequences: [seq] };
  return { course: { id: 1, name: 'C', slug: 'c', is_main_admin: true }, version, blocks: [block] };
}

// The tree the admin-tree GET serves; the path the route had when it was fetched.
let served: AdminTree;
let treeFetchPaths: string[];
function serve(extra: (url: string, init?: RequestInit) => Promise<Response> | undefined = () => undefined) {
  fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
    const custom = extra(String(url), init);
    if (custom) return custom;
    if (String(url).endsWith('/admin-tree')) {
      treeFetchPaths.push(currentRoute.path);
      return jres(structuredClone(served));
    }
    return jres({});
  });
}

let cleanup: (() => void) | null = null;
beforeEach(async () => {
  __resetGuardsForTests();
  await navigate('/courses/c/edit/v/1/blocks/3/sequences/2', { force: true });
  treeFetchPaths = [];
  fetchSpy.mockReset();
  (globalThis as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch;
  served = mkTree(mkSeq());
  serve();
});
afterEach(() => {
  cleanup?.(); cleanup = null; document.body.innerHTML = '';
  (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  currentEditorVersion.value = null;
  __resetGuardsForTests();
  vi.restoreAllMocks();
});

// Direct mount: the required `stillOnVid` is a stub the test controls.
function mountAccordion(seq: AdminTreeSequence = mkSeq(), version = mkVersion(), blockPublished?: boolean) {
  const tree = mkTree(seq, version, blockPublished);
  currentEditorVersion.value = tree;
  const target = document.createElement('div');
  document.body.appendChild(target);
  const stillOnVid = vi.fn((_: number) => true);
  const props = $state({
    courseSlug: 'c', vid: 1, block: tree.blocks[0], seq, index: 1, sequenceCount: 1,
    routeBid: '3' as string | null, routeSid: '2' as string | null, stillOnVid, onMoveUp: vi.fn(), onMoveDown: vi.fn(),
  });
  const registry = createDirtyRegistry();
  const cmp = mount(SequenceAccordion, { target, props, context: new Map([[DIRTY_REGISTRY_KEY, registry]]) });
  cleanup = () => unmount(cmp);
  flushSync();
  return { target, stillOnVid, props, registry };
}
// Slice-5c T3 (user 2026-10-08): "+ Add item" is a text line like + Add block /
// + Add sequence; T4: it opens the New item modal.
const addItem = (t: HTMLElement) => [...t.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add item'))!;
const trash = (t: HTMLElement) => t.querySelector<HTMLButtonElement>('button[aria-label="Delete sequence Seq"]')!;
// Polish 1 #3, #4: the tree's question, under the node that asked.
const askBtn = (t: HTMLElement, k: 'confirm' | 'cancel') => t.querySelector<HTMLButtonElement>(`.tree-ask .inline-confirm button.${k}`)!;
const itemTrash = (t: HTMLElement, name: string) => t.querySelector<HTMLButtonElement>(`button[aria-label="Delete ${name}"]`)!;
const deletes = () => fetchSpy.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'DELETE');
// Hold the DELETE at `path` (answered with `status`) and the admin-tree reloads after it.
function holdDeleteAndReload(path: string, status = 200) {
  const h = { del: () => {}, reload: () => {} };
  serve((url, init) => {
    if (url === path && init?.method === 'DELETE') {
      return new Promise<void>((r) => { h.del = r; }).then(() => jres(status < 400 ? {} : { detail: 'Boom' }, status));
    }
    if (url.endsWith('/admin-tree')) {
      treeFetchPaths.push(currentRoute.path);
      return new Promise<void>((r) => { h.reload = r; }).then(() => jres(structuredClone(served)));
    }
    return undefined;
  });
  return h;
}
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

const titleInput = (t: HTMLElement) => t.querySelector<HTMLInputElement>('input[aria-label="Sequence title"]');
async function renameTo(t: HTMLElement, v: string) {
  t.querySelector<HTMLButtonElement>('button[aria-label="Edit the sequence title"]')!.click();
  await settle();
  type(titleInput(t)!, v);
  titleInput(t)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
}
const headerGlyphs = (t: HTMLElement) =>
  [...t.querySelectorAll('.seq-card > .acc-row .actions button')].map((b) => b.getAttribute('data-glyph'));

describe('SequenceAccordion — header (Slice-5c T2)', () => {
  it('the header is an <h4> toggle with the title only (no S{index} badge, no slug)', () => {
    const { target } = mountAccordion();
    const toggle = target.querySelector<HTMLButtonElement>('#seq-2-header')!;
    expect(toggle.parentElement!.tagName).toBe('H4');
    expect(toggle.textContent!.trim()).toBe('Seq');
    expect(target.querySelector('.code, .slug')).toBeNull();
  });

  it('open, the only sequence: ✎ trash ⌄, no arrows (owner, 2026-12-09)', () => {
    const { target } = mountAccordion();
    expect(headerGlyphs(target)).toEqual(['pencil', 'trash', 'chevron']);
  });

  it('open, first of two: ✎ ↑ ↓ trash ⌄; up disabled "already first"', () => {
    const { target, props } = mountAccordion();
    props.sequenceCount = 2;
    flushSync();
    expect(headerGlyphs(target)).toEqual(['pencil', 'up', 'down', 'trash', 'chevron']);
    const up = target.querySelector<HTMLButtonElement>('[aria-label="Move sequence up: Seq"]')!;
    const down = target.querySelector<HTMLButtonElement>('[aria-label="Move sequence down: Seq"]')!;
    expect(up.disabled).toBe(true);
    expect(up.title).toBe('Move up — already first');
    expect(down.disabled).toBe(false);
  });

  it('published: ✎ only; archived and disabled: nothing but the chevron', () => {
    let { target } = mountAccordion(mkSeq(), mkVersion({ state: 'published' }));
    expect(headerGlyphs(target)).toEqual(['pencil', 'chevron']);
    cleanup?.();
    ({ target } = mountAccordion(mkSeq(), mkVersion({ state: 'archived' })));
    expect(headerGlyphs(target)).toEqual(['chevron']);
    cleanup?.();
    ({ target } = mountAccordion(mkSeq(), mkVersion({ is_disabled: true })));
    expect(headerGlyphs(target)).toEqual(['chevron']);
  });

  it('collapsed with no sequence open: ↑ ↓ and the chevron (a row at the focus)', () => {
    const { target, props } = mountAccordion();
    props.sequenceCount = 2;
    props.routeSid = null; flushSync();
    expect(headerGlyphs(target)).toEqual(['up', 'down', 'chevron-right']);
  });

  it('a sibling sequence open: this one is a title-only row', () => {
    const { target, props } = mountAccordion();
    props.block = { ...props.block, sequences: [...props.block.sequences, mkSeq({ id: 5, title: 'Other', slug: 'other' })] };
    props.routeSid = '5'; flushSync();
    expect(headerGlyphs(target)).toEqual([]);
  });

  it('a stale sequence id (no such sequence) keeps the row at the focus level', () => {
    const { target, props } = mountAccordion();
    props.sequenceCount = 2;
    props.routeSid = '77'; flushSync();
    expect(headerGlyphs(target)).toEqual(['up', 'down', 'chevron-right']);
  });

  it('✎ renames with a {title} PATCH to the sequence, then reloads', async () => {
    const { target } = mountAccordion();
    await renameTo(target, 'Renamed');
    const patch = fetchSpy.mock.calls.find(([u, i]) => String(u) === '/api/sequences/2' && (i as RequestInit)?.method === 'PATCH')!;
    expect(JSON.parse((patch[1] as RequestInit).body as string)).toEqual({ title: 'Renamed' });
    expect(treeFetchPaths.length).toBe(1);
    expect(titleInput(target)).toBeNull();
  });

  for (const status of [403, 409]) {
    it(`a rename ${status} reloads the tree (VR-B)`, async () => {
      serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH' ? jres({ detail: 'No' }, status) : undefined));
      const { target } = mountAccordion();
      await renameTo(target, 'Renamed');
      expect(treeFetchPaths.length).toBe(1);
    });
  }
  it('a rename 422 does not reload (VR-B)', async () => {
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH' ? jres({ detail: 'Bad' }, 422) : undefined));
    const { target } = mountAccordion();
    await renameTo(target, 'Renamed');
    expect(titleInput(target)).not.toBeNull();
    expect(treeFetchPaths).toEqual([]);
  });
  it('a rename network failure does not reload (VR-B)', async () => {
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH' ? Promise.reject(new TypeError('Failed to fetch')) : undefined));
    const { target } = mountAccordion();
    await renameTo(target, 'Renamed');
    expect(titleInput(target)).not.toBeNull();
    expect(treeFetchPaths).toEqual([]);
  });
  it('a rename 403 after a version change does not reload (VR-B)', async () => {
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH' ? jres({ detail: 'No' }, 403) : undefined));
    const { target, stillOnVid } = mountAccordion();
    stillOnVid.mockReturnValue(false);
    await renameTo(target, 'Renamed');
    expect(treeFetchPaths).toEqual([]);
  });

  it('a late rename after a version change does not reload', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({}))
      : undefined));
    const { target, stillOnVid } = mountAccordion();
    await renameTo(target, 'Renamed');
    stillOnVid.mockReturnValue(false);
    release();
    await settle();
    expect(treeFetchPaths).toEqual([]);
  });

  it('the body has no title field row, no Items heading and no delete footer', () => {
    const { target } = mountAccordion();
    // The old row was an InlineField input (deleted in T5); no field may come back.
    expect(target.querySelector('input, textarea')).toBeNull();
    expect(target.querySelector('h5')).toBeNull();
    expect(target.querySelector('.del-footer')).toBeNull();
  });
});

describe('SequenceAccordion — "+ Add item" opens the New item modal (Slice-5c T4)', () => {
  const modalPanel = () => document.querySelector<HTMLElement>('section.modal-panel');
  const modalTitle = () => modalPanel()!.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
  function pickQuiz() {
    const r = modalPanel()!.querySelector<HTMLInputElement>('input[type="radio"][value="quiz"]')!;
    r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); flushSync();
  }
  const xBtn = () => modalPanel()!.querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!;

  it('the line opens the modal: "New item", the path and the position; no inline form', async () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }));
    expect(addItem(target).textContent!.trim()).toBe('+ Add item');
    addItem(target).click();
    await settle();
    expect(modalPanel()!.querySelector('h2')!.textContent).toBe('New item');
    expect(modalPanel()!.querySelector('.ctx')!.textContent).toBe('Block › Seq · will be item 2 of 2');
    expect(target.querySelector('form.cr-form')).toBeNull();
  });

  it('Create POSTs, reloads, closes the modal and PUSHES the item URL (R1)', async () => {
    serve((u, i) => (u === '/api/sequences/2/items' && i?.method === 'POST' ? jres({ id: 77 }) : undefined));
    const { target } = mountAccordion();
    const before = history.length;
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'Test');
    modalTitle().form!.requestSubmit();
    await settle();
    const post = fetchSpy.mock.calls.find(([u, i]) => String(u) === '/api/sequences/2/items' && (i as RequestInit)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({ title: 'Test', type: 'quiz' });
    expect(treeFetchPaths.length).toBe(1);
    expect(modalPanel()).toBeNull();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2/items/77');
    expect(history.length).toBe(before + 1);                 // a push, not a replace
  });

  it('a late create after a version change neither reloads nor navigates', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ id: 99 }))
      : undefined));
    const { target, stillOnVid } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'New quiz');
    modalTitle().form!.requestSubmit();
    await settle();
    stillOnVid.mockReturnValue(false);
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(treeFetchPaths).toEqual([]);
  });

  it('a server error lands on the field and the modal stays open', async () => {
    serve((u, i) => (u === '/api/sequences/2/items' && i?.method === 'POST'
      ? jres({ detail: [{ loc: ['body', 'title'], msg: 'Too long' }] }, 422) : undefined));
    const { target } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'x');
    modalTitle().form!.requestSubmit();
    await settle();
    // On the Title field (its <small>, via aria-describedby), not the alert line.
    const fieldErr = document.getElementById(modalTitle().getAttribute('aria-describedby')!)!;
    expect(fieldErr.tagName).toBe('SMALL');
    expect(fieldErr.textContent).toContain('Too long');
    expect(modalPanel()!.querySelector('[role="alert"]')).toBeNull();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
  });

  it('a create failure after a collapse toasts (the modal is gone)', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: 'Title already taken' }, 409))
      : undefined));
    const { target, props } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'Dup');
    modalTitle().form!.requestSubmit();
    await settle();
    props.routeSid = null;
    flushSync();
    expect(modalPanel()).toBeNull();
    release();
    await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Title already taken', 'error']]);
  });

  it('discard during an in-flight create neither opens the item nor blurs (VR-B)', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ id: 99 }))
      : undefined));
    const { target, registry } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'New quiz');
    modalTitle().form!.requestSubmit();
    await settle();
    registry.discardAll();                     // Back + Discard
    await settle();
    expect(modalPanel()).toBeNull();
    const other = document.createElement('button');
    document.body.appendChild(other);
    other.focus();
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(document.activeElement).toBe(other);
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Item created', 'success']]);
    other.remove();
  });

  it('discard during the reload after a create does not open the item either (VR-B)', async () => {
    clearToasts();
    let releaseTree!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST' ? jres({ id: 99 })
      : url.endsWith('/admin-tree') ? new Promise<void>((r) => { releaseTree = r; }).then(() => jres(structuredClone(served)))
      : undefined));
    const { target, registry } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'New quiz');
    modalTitle().form!.requestSubmit();
    await settle();
    registry.discardAll();
    await settle();
    releaseTree();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Item created', 'success']]);
  });

  it('an accordion unmounted during the POST neither navigates nor blurs (VR-B)', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ id: 99 }))
      : undefined));
    const { target } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'New quiz');
    modalTitle().form!.requestSubmit();
    await settle();
    cleanup?.(); cleanup = null;                  // a forced navigation unmounts it
    const other = document.createElement('button');
    document.body.appendChild(other);
    other.focus();
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(document.activeElement).toBe(other);
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Item created', 'success']]);
    other.remove();
  });

  it('a create that lands after a version change toasts and stays (VR-B)', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ id: 99 }))
      : undefined));
    const { target, stillOnVid } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'New quiz');
    modalTitle().form!.requestSubmit();
    await settle();
    stillOnVid.mockReturnValue(false);
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Item created', 'success']]);
  });

  it('a modal reopened during the POST survives the late success (VR-B)', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2/items' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ id: 99 }))
      : undefined));
    const { target, registry } = mountAccordion();
    addItem(target).click();
    await settle();
    pickQuiz();
    type(modalTitle(), 'New quiz');
    modalTitle().form!.requestSubmit();
    await settle();
    registry.discardAll();
    await settle();
    addItem(target).click();
    await settle();
    type(modalTitle(), 'Second');
    release();
    await settle();
    expect(modalPanel()).not.toBeNull();
    expect(modalTitle().value).toBe('Second');
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(toasts.list.map((t) => t.message)).toEqual(['Item created']);
  });

  it('collapse closes the modal; re-expanding, the line opens a fresh one', async () => {
    const { target, props } = mountAccordion();
    addItem(target).click();
    await settle();
    type(modalTitle(), 'Draft');
    props.routeSid = null;
    flushSync();
    expect(modalPanel()).toBeNull();
    props.routeSid = '2';
    flushSync();
    addItem(target).click();
    await settle();
    expect(modalTitle().value).toBe('');
  });

  it('closing the modal returns focus to the line', async () => {
    const { target } = mountAccordion();
    addItem(target).click();
    await settle();
    xBtn().click();
    await settle();
    expect(modalPanel()).toBeNull();
    expect(document.activeElement).toBe(addItem(target));
  });

  it('published: no "+ Add item"', () => {
    const { target } = mountAccordion(mkSeq(), mkVersion({ state: 'published' }));
    expect(addItem(target)).toBeUndefined();
  });

  it('an unpublished block of a published version: "+ Add item", the trash and the item arrows', () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }), mkVersion({ state: 'published' }), false);
    expect(addItem(target)).not.toBeUndefined();
    expect(trash(target)).not.toBeNull();
    expect(target.querySelector('button[aria-label="Delete Page"]')).not.toBeNull();
  });

  it('empty items: "No items yet." when editable, "No items." otherwise', () => {
    let { target } = mountAccordion();
    expect(target.querySelector('.empty')!.textContent).toBe('No items yet.');
    cleanup?.();
    ({ target } = mountAccordion(mkSeq(), mkVersion({ state: 'published' })));
    expect(target.querySelector('.empty')!.textContent).toBe('No items.');
  });
});

describe('SequenceAccordion — header trash (Slice-5c T2, D6)', () => {
  it('enabled on an empty sequence: titled "Delete this sequence"', () => {
    const { target } = mountAccordion();
    expect(trash(target).disabled).toBe(false);
    expect(trash(target).title).toBe('Delete this sequence');
  });

  it('items remain → disabled, "Remove its items first"', () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }));
    expect(trash(target).disabled).toBe(true);
    expect(trash(target).title).toBe('Remove its items first');
  });

  it('published → no trash at all', () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }), mkVersion({ state: 'published' }));
    expect(target.querySelector('button[aria-label="Delete sequence Seq"]')).toBeNull();
  });

  it('#3: the question sits under the header; Delete sends one DELETE and navigates to the block (replace) BEFORE the reload', async () => {
    const replaceSpy = vi.spyOn(history, 'replaceState');
    const { target } = mountAccordion();
    trash(target).click();
    flushSync();
    const q = target.querySelector('.seq-card > .tree-ask .inline-confirm')!;
    expect(q.classList.contains('end')).toBe(true);   // D42: under the row's actions
    expect(q.querySelector('.warning')!.textContent!.trim()).toBe('Delete sequence "Seq"? This cannot be undone.');
    expect(askBtn(target, 'confirm').textContent!.trim()).toBe('Delete');
    expect(askBtn(target, 'confirm').classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(askBtn(target, 'cancel'));
    expect(deletes()).toHaveLength(0);
    askBtn(target, 'confirm').click();
    await settle();
    expect(deletes().map(([u]) => String(u))).toEqual(['/api/sequences/2']);
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3');
    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/courses/c/edit/v/1/blocks/3');
    expect(treeFetchPaths).toEqual(['/courses/c/edit/v/1/blocks/3']);
  });

  it('#3: Cancel sends nothing and focuses the trash; leaving the focus withdraws an open question (R49)', async () => {
    const { target, props } = mountAccordion();
    trash(target).click();
    flushSync();
    askBtn(target, 'cancel').click();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement).toBe(trash(target));
    trash(target).click();
    flushSync();
    props.routeSid = null;                       // the sequence collapses
    flushSync();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(deletes()).toHaveLength(0);
  });

  it('#3: Cancel with the trash disabled meanwhile lands on the sequence header, never <body> (whole-branch review)', async () => {
    const { target } = mountAccordion();
    trash(target).click();
    flushSync();
    trash(target).disabled = true;
    askBtn(target, 'cancel').click();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement?.id).toMatch(/^seq-\d+-header$/);
    expect(deletes()).toHaveLength(0);
  });

  it('delete success while a sibling sequence is expanded: the busy question goes; reload only, no navigate', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'DELETE'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({}))
      : undefined));
    const { target, props } = mountAccordion();
    trash(target).click();
    flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    props.routeSid = '5';
    flushSync();
    expect(target.querySelector('.tree-ask')).toBeNull();
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(treeFetchPaths.length).toBe(1);
  });

  it('a late delete after a version change neither navigates nor reloads', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'DELETE'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({}))
      : undefined));
    const { target, stillOnVid } = mountAccordion();
    trash(target).click();
    flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    stillOnVid.mockReturnValue(false);
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2');
    expect(treeFetchPaths).toEqual([]);
  });
});

describe('SequenceAccordion — item rows (T6)', () => {
  it('published: item rows show ✎ only — no arrows, no trash (Slice-5c T3)', () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }), mkVersion({ state: 'published' }));
    expect(target.querySelector('button[aria-label="Delete Page"]')).toBeNull();
    expect(target.querySelector('button[aria-label="Move item up: Page"]')).toBeNull();
    expect(target.querySelector<HTMLButtonElement>('button[aria-label="Open Page"]')!.disabled).toBe(false);
  });

  it('item rows sit in a list with a gap, and "+ Add item" comes after the list (Slice-5c T3, user 2026-10-08)', () => {
    const { target } = mountAccordion(mkSeq({ items: [item, { ...item, id: 10, title: 'Two', slug: 'two', order: 2 }] }));
    const list = target.querySelector('.items-list')!;
    expect(list.compareDocumentPosition(addItem(target)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.contains(addItem(target))).toBe(false);
  });

  const two = () => mkSeq({ items: [item, { ...item, id: 10, title: 'Two', slug: 'two', order: 2 }] });

  it('boundary arrows at the call site: first up / last down disabled with "already first/last"', () => {
    const { target } = mountAccordion(two());
    const btn = (l: string) => target.querySelector<HTMLButtonElement>(`button[aria-label="${l}"]`)!;
    expect([btn('Move item up: Page').disabled, btn('Move item up: Page').title]).toEqual([true, 'Move up — already first']);
    expect([btn('Move item down: Two').disabled, btn('Move item down: Two').title]).toEqual([true, 'Move down — already last']);
    expect(btn('Move item down: Page').disabled).toBe(false);
    expect(btn('Move item up: Two').disabled).toBe(false);
  });

  it('↑ on the second item POSTs the swapped order', async () => {
    const { target } = mountAccordion(two());
    target.querySelector<HTMLButtonElement>('button[aria-label="Move item up: Two"]')!.click();
    await settle();
    const post = fetchSpy.mock.calls.find(([u, i]) => String(u) === '/api/sequences/2/items/reorder' && (i as RequestInit)?.method === 'POST')!;
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({ order: [{ id: 10, order: 1 }, { id: 9, order: 2 }] });
  });

  it('Open navigates to the item editor', async () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }));
    target.querySelector<HTMLButtonElement>('button[aria-label="Open Page"]')!.click();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/3/sequences/2/items/9');
  });

  // Rule 2: a row action sends the number of the tree on screen when its confirm opened.
  const baseOf = (path: string, method: string) => {
    const c = (fetchSpy.mock.calls as [string, RequestInit | undefined][]).filter(([u, i]) => u === path && i?.method === method);
    expect(c).toHaveLength(1);
    return new Headers(c[0][1]!.headers).get('X-Mathion-Base');
  };

  it('a sequence delete sends the number the confirm opened with', async () => {
    const { target, props } = mountAccordion(mkSeq({ change: mark(4) }));
    trash(target).click();
    flushSync();
    props.seq = mkSeq({ change: mark(9) });   // a reload under the open confirm
    flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    expect(baseOf('/api/sequences/2', 'DELETE')).toBe('4');
  });

  it('an item row delete sends the row\'s number from when the confirm opened', async () => {
    const { target, props } = mountAccordion(mkSeq({ items: [{ ...item, change: mark(4) }] }));
    itemTrash(target, 'Page').click();
    flushSync();
    props.seq = mkSeq({ items: [{ ...item, change: mark(9) }] });
    flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    expect(baseOf('/api/items/9', 'DELETE')).toBe('4');
  });

  it('a sequence rename sends the sequence\'s number', async () => {
    const { target } = mountAccordion(mkSeq({ change: mark(4) }));
    await renameTo(target, 'Renamed');
    expect(baseOf('/api/sequences/2', 'PATCH')).toBe('4');
  });

  it('an item delete never carries the unsaved suffix (D3)', async () => {
    const { target } = mountAccordion(mkSeq({ items: [item] }));
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit the sequence title"]')!.click();
    await settle();
    type(titleInput(target)!, 'Dirty');
    itemTrash(target, 'Page').click();
    flushSync();
    const row = target.querySelector('#item-9-open')!.closest('li')!;
    expect(row.querySelector('.tree-ask .inline-confirm .warning')!.textContent!.trim()).toBe('Delete "Page"? This cannot be undone.');
  });

  it('#4: busy confirm while the DELETE runs, the sequence header during the reload, then the next item', async () => {
    const h = holdDeleteAndReload('/api/items/9');
    const { target } = mountAccordion(two());
    itemTrash(target, 'Page').click();
    flushSync();
    expect(target.querySelector('.tree-ask .inline-confirm')!.classList.contains('end')).toBe(true);   // D42
    expect(askBtn(target, 'confirm').textContent!.trim()).toBe('Delete');
    expect(askBtn(target, 'confirm').classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(askBtn(target, 'cancel'));
    askBtn(target, 'confirm').click();
    await settle();
    expect(document.activeElement).toBe(askBtn(target, 'confirm'));
    expect(askBtn(target, 'confirm').getAttribute('aria-busy')).toBe('true');
    h.del();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('#seq-2-header'));
    h.reload();
    await settle();
    await settle();
    expect(document.activeElement).toBe(target.querySelector('#item-10-open'));
    expect(deletes()).toHaveLength(1);
  });

  it('#4: a failed DELETE keeps the busy question through the reload, then focus goes to the trash (R54)', async () => {
    const h = holdDeleteAndReload('/api/items/9', 500);
    const { target } = mountAccordion(two());
    itemTrash(target, 'Page').click();
    flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    h.del();
    await settle();
    expect(document.activeElement).toBe(askBtn(target, 'confirm'));
    expect(askBtn(target, 'confirm').getAttribute('aria-busy')).toBe('true');
    h.reload();
    await settle();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement).toBe(itemTrash(target, 'Page'));
  });

  it('#4: Cancel and Esc send nothing and focus the trash', async () => {
    const { target } = mountAccordion(two());
    itemTrash(target, 'Page').click();
    flushSync();
    askBtn(target, 'cancel').click();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement).toBe(itemTrash(target, 'Page'));
    itemTrash(target, 'Page').click();
    flushSync();
    askBtn(target, 'cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement).toBe(itemTrash(target, 'Page'));
    expect(deletes()).toHaveLength(0);
  });

  it('#4: Cancel with the item trash disabled meanwhile lands on the sequence header, never <body> (whole-branch review)', async () => {
    const { target } = mountAccordion(two());
    itemTrash(target, 'Page').click();
    flushSync();
    itemTrash(target, 'Page').disabled = true;
    askBtn(target, 'cancel').click();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement?.id).toMatch(/^seq-\d+-header$/);
    expect(deletes()).toHaveLength(0);
  });

  it('D39: another item\'s trash moves the question there; the same trash again only brings it back (R53, R56)', async () => {
    const { target } = mountAccordion(two());
    itemTrash(target, 'Page').click();
    flushSync();
    itemTrash(target, 'Two').click();
    await settle();
    const row10 = target.querySelector('#item-10-open')!.closest('li')!;
    expect(target.querySelectorAll('.inline-confirm')).toHaveLength(1);
    expect(row10.querySelector('.inline-confirm')).not.toBeNull();
    expect(document.activeElement).toBe(askBtn(target, 'cancel'));
    expect(row10.contains(document.activeElement)).toBe(true);
    itemTrash(target, 'Two').focus();
    itemTrash(target, 'Two').click();
    await settle();
    expect(target.querySelectorAll('.inline-confirm')).toHaveLength(1);
    expect(document.activeElement).toBe(askBtn(target, 'cancel'));
    expect(deletes()).toHaveLength(0);
  });

  it('R57: focus moved away while the DELETE runs stays there', async () => {
    const h = holdDeleteAndReload('/api/items/9');
    const { target } = mountAccordion(two());
    const away = document.createElement('button');
    document.body.appendChild(away);
    itemTrash(target, 'Page').click();
    flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    away.focus();
    h.del();
    await settle();
    h.reload();
    await settle();
    await settle();
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(document.activeElement).toBe(away);
  });
});

describe('SequenceAccordion — focus shading (Slice-5c T1)', () => {
  it('the open sequence is the focus; collapsed, it has no shade', () => {
    const { target, props } = mountAccordion();
    expect(target.querySelector('.seq-card')!.classList.contains('focus')).toBe(true);
    props.routeSid = null; flushSync();
    expect(target.querySelector('.seq-card')!.classList.contains('focus')).toBe(false);
    props.routeSid = '77'; flushSync();
    expect(target.querySelector('.seq-card')!.classList.contains('focus')).toBe(false);
  });
  it('a collapsed row at the focus level is tinted (at-focus); the open sequence is not (5c T5, user)', () => {
    const { target, props } = mountAccordion();
    expect(target.querySelector('.seq-card')!.classList.contains('at-focus')).toBe(false);
    props.routeSid = null; flushSync();
    expect(target.querySelector('.seq-card')!.classList.contains('at-focus')).toBe(true);
  });
});

describe('SequenceAccordion — changed elsewhere (overwrite protection P4)', () => {
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  const refusal = (unit: string, no: number) => jres({ detail: 'x', error_code: 'changed_elsewhere', unit, by: 'Lars Holm', at, no }, 412);
  const q = (t: HTMLElement) => t.querySelector<HTMLElement>('.tree-ask .inline-confirm');
  const btn = (t: HTMLElement, k: 'alt' | 'confirm' | 'cancel') => q(t)?.querySelector<HTMLButtonElement>(`button.${k}`) ?? null;
  const labels = (t: HTMLElement) => [...(q(t)?.querySelectorAll<HTMLButtonElement>('.actions button') ?? [])].map((b) => b.textContent!.trim());
  const sent = (path: string, method: string) => (fetchSpy.mock.calls as [string, RequestInit | undefined][])
    .filter(([u, i]) => u === path && i?.method === method).map(([, i]) => new Headers(i!.headers).get('X-Mathion-Base'));
  const treeLoads = () => fetchSpy.mock.calls.filter(([u]) => String(u).endsWith('/admin-tree')).length;
  function refuseFirst(path: string, method: string, unit: string) {
    let n = 0;
    serve((url, init) => (url === path && init?.method === method ? (n++ === 0 ? refusal(unit, 8) : jres({})) : undefined));
  }

  it('the sequence delete: "… Delete anyway?" sends the named number', async () => {
    refuseFirst('/api/sequences/2', 'DELETE', 'sequence');
    const { target } = mountAccordion(mkSeq({ change: mark(4) }));
    trash(target).click(); flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    expect(q(target)!.querySelector('.warning')!.textContent!.trim()).toBe('Lars Holm changed this sequence 5 minutes ago. Delete anyway?');
    expect(labels(target)).toEqual(['Delete anyway', 'Cancel']);
    btn(target, 'confirm')!.click();
    await settle();
    expect(sent('/api/sequences/2', 'DELETE')).toEqual(['4', '8']);
  });

  it('the sequence delete: Cancel reloads the tree; focus back on the trash', async () => {
    refuseFirst('/api/sequences/2', 'DELETE', 'sequence');
    const { target } = mountAccordion(mkSeq({ change: mark(4) }));
    trash(target).click(); flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    const before = treeLoads();
    btn(target, 'cancel')!.click();
    await settle();
    expect(treeLoads()).toBe(before + 1);
    expect(document.activeElement).toBe(trash(target));
  });

  it('the item row delete: "… Delete anyway?" sends the named number; Cancel reloads the tree', async () => {
    let n = 0;
    serve((url, init) => (url === '/api/items/9' && init?.method === 'DELETE' ? (n++ < 2 ? refusal('item', 8) : jres({})) : undefined));
    const { target } = mountAccordion(mkSeq({ items: [{ ...item, change: mark(4) }] }));
    itemTrash(target, 'Page').click(); flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    expect(q(target)!.querySelector('.warning')!.textContent!.trim()).toBe('Lars Holm changed this item 5 minutes ago. Delete anyway?');
    const before = treeLoads();
    btn(target, 'cancel')!.click();
    await settle();
    expect(treeLoads()).toBe(before + 1);
    expect(document.activeElement).toBe(itemTrash(target, 'Page'));
    itemTrash(target, 'Page').click(); flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    btn(target, 'confirm')!.click();
    await settle();
    expect(sent('/api/items/9', 'DELETE')).toEqual(['4', '4', '8']);
  });

  it('a failed "Delete anyway" on the sequence or an item row brings focus back to its trash', async () => {
    let n = 0;
    serve((url, init) => (init?.method === 'DELETE' && (url === '/api/sequences/2' || url === '/api/items/9')
      ? (n++ % 2 === 0 ? refusal('sequence', 8) : jres({ detail: 'This version is published now.' }, 409)) : undefined));
    const { target } = mountAccordion(mkSeq({ items: [{ ...item, change: mark(4) }] }));
    itemTrash(target, 'Page').click(); flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    btn(target, 'confirm')!.click();
    await settle(); await settle();
    expect(q(target)).toBeNull();
    expect(document.activeElement).toBe(itemTrash(target, 'Page'));
  });

  it('a refused rename whose question another row replaces leaves focus in that row\'s question', async () => {
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH' ? refusal('sequence', 8) : undefined));
    const { target } = mountAccordion(mkSeq({ change: mark(4), items: [item] }));
    await renameTo(target, 'Mine');
    expect(labels(target)).toEqual(['Reload', 'Keep mine', 'Cancel']);
    itemTrash(target, 'Page').click();
    await settle(); await settle();
    expect(labels(target)).toEqual(['Delete', 'Cancel']);
    expect(document.activeElement).toBe(btn(target, 'cancel'));
    expect(titleInput(target)!.value).toBe('Mine');
  });

  it('an item row delete that gets a 404 reloads the tree at once', async () => {
    serve((url, init) => (url === '/api/items/9' && init?.method === 'DELETE' ? jres({ detail: 'Item not found' }, 404) : undefined));
    const { target } = mountAccordion(mkSeq({ items: [item] }));
    itemTrash(target, 'Page').click(); flushSync();
    askBtn(target, 'confirm').click();
    await settle();
    expect(treeLoads()).toBe(1);
  });

  it('the sequence rename: Reload · Keep mine · Cancel under the row; Keep mine sends the named number', async () => {
    refuseFirst('/api/sequences/2', 'PATCH', 'sequence');
    const { target } = mountAccordion(mkSeq({ change: mark(4) }));
    await renameTo(target, 'Mine');
    expect(q(target)!.querySelector('.warning')!.textContent!.trim()).toBe('Lars Holm changed this sequence 5 minutes ago.');
    expect(labels(target)).toEqual(['Reload', 'Keep mine', 'Cancel']);
    btn(target, 'confirm')!.click();
    await settle();
    expect(sent('/api/sequences/2', 'PATCH')).toEqual(['4', '8']);
    expect(titleInput(target)).toBeNull();
  });

  it('while a refused rename asks, the title counts as unsaved; Discard closes the field and its question and sends nothing more', async () => {
    refuseFirst('/api/sequences/2', 'PATCH', 'sequence');
    const { target, registry } = mountAccordion(mkSeq({ change: mark(4) }));
    await renameTo(target, 'Mine');
    expect(labels(target)).toEqual(['Reload', 'Keep mine', 'Cancel']);
    expect(registry.isAnyDirty()).toBe(true);
    registry.discardAll();
    await settle();
    expect(q(target)).toBeNull();
    expect(titleInput(target)).toBeNull();
    expect(sent('/api/sequences/2', 'PATCH')).toEqual(['4']);
  });

  it('the sequence rename: Cancel keeps the typed title in the field; Reload closes it and loads the tree', async () => {
    refuseFirst('/api/sequences/2', 'PATCH', 'sequence');
    const { target } = mountAccordion(mkSeq({ change: mark(4) }));
    await renameTo(target, 'Mine');
    btn(target, 'cancel')!.click();
    await settle();
    expect(titleInput(target)!.value).toBe('Mine');
    expect(document.activeElement).toBe(titleInput(target));
    serve((url, init) => (url === '/api/sequences/2' && init?.method === 'PATCH' ? refusal('sequence', 9) : undefined));
    titleInput(target)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    const before = treeLoads();
    btn(target, 'alt')!.click();
    await settle();
    expect(titleInput(target)).toBeNull();
    expect(treeLoads()).toBe(before + 1);
  });
});

describe('SequenceAccordion — the row delete names the last other writer (overwrite protection P4)', () => {
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  const warning = (t: HTMLElement) => t.querySelector('.tree-ask .inline-confirm .warning')!.textContent!.trim();
  beforeEach(() => {
    session.user = {
      id: 1, email: 'me@example.org', full_name: 'Me', is_superuser: false, is_disabled: false,
      photo_url: null, has_course_admin: true, has_main_admin: true, has_run_teacher: false,
    };
  });
  afterEach(() => { session.user = null; });
  const confirmFor = (change: ReturnType<typeof mark>) => {
    const { target } = mountAccordion(mkSeq({ items: [{ ...item, change }] }));
    itemTrash(target, 'Page').click(); flushSync();
    return warning(target);
  };

  it('someone else changed the item last: the confirm ends with who and when', () => {
    expect(confirmFor(mark(4, { by_id: 2, by: 'Lars Holm', at: hourAgo })))
      .toBe('Delete "Page"? This cannot be undone. Lars Holm changed it 1 hour ago.');
  });

  it('an item just created by someone else names them too', () => {
    expect(confirmFor(mark(1, { by_id: 2, by: 'Lars Holm', at: hourAgo }))).toContain('Lars Holm changed it 1 hour ago.');
  });

  it('a gone account reads "Someone"', () => {
    expect(confirmFor(mark(4, { by_id: null, by: null, at: hourAgo }))).toContain('Someone changed it 1 hour ago.');
  });

  it('no sentence when I changed it last, or when nobody did', () => {
    expect(confirmFor(mark(4, { by_id: 1, by: 'Me', at: hourAgo }))).toBe('Delete "Page"? This cannot be undone.');
    cleanup?.(); cleanup = null; document.body.innerHTML = '';
    expect(confirmFor(mark(0))).toBe('Delete "Page"? This cannot be undone.');
  });
});
