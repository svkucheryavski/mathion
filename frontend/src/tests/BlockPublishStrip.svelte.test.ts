import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import PublishStripHarness from './support/PublishStripHarness.svelte';
import { InPlaceAsk } from '../lib/askInPlace.svelte';
import { createDirtyRegistry, DIRTY_REGISTRY_KEY, type DirtyRegistry } from '../lib/dirtyRegistry.svelte';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import { session } from '../stores/session.svelte';
import type { AdminTreeBlock, AdminTreeVersion } from '../lib/types';
import { settle } from './support/settle';
import { mark } from './support/mark';

const PUB = '2026-12-03T10:00:00Z';
const twoMin = new Date(Date.now() - 2 * 60_000).toISOString();
const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
const LARS = (no: number) => mark(no, { by_id: 2, by: 'Lars Holm', at: hourAgo });
const TIP = 'Only the main admin can do this';
const PUBLISH = (n: number, t: string) => `Publish block ${n} "${t}"? Students in every run of this version see it at once. After that it can only be corrected, not restructured.`;

function mkVersion(over: Partial<AdminTreeVersion> = {}): AdminTreeVersion {
  return {
    id: 1, course_id: 1, state: 'published', is_disabled: false, info_md: '', info_html: '',
    max_quiz_attempts: 1, label: '', created_at: '2026-01-01T00:00:00Z', published_at: PUB,
    archived_at: null, content_updated_at: '2026-01-01T00:00:00Z', change: mark(2), tree_change: mark(), run_count: null, ...over,
  };
}
function mkBlock(over: Partial<AdminTreeBlock> = {}): AdminTreeBlock {
  return { id: 3, version_id: 1, title: 'Eigenvalues', slug: 'e', order: 3, info: '', info_html: '', change: mark(), tree_change: mark(5), published_at: null, sequences: [], ...over };
}
function jres(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}
const refusal = (unit: string, no: number) =>
  jres({ detail: 'Someone else changed this meanwhile.', error_code: 'changed_elsewhere', unit, by: 'Lars Holm', at: twoMin, no }, 412);

const fetchSpy = vi.fn();
const originalFetch = globalThis.fetch;
let target: HTMLDivElement;
let cmp: ReturnType<typeof mount> | null = null;
let ask: InPlaceAsk;
let registry: DirtyRegistry;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let props: any;
let onDone: ReturnType<typeof vi.fn>;

function render(over: Record<string, unknown> = {}) {
  ask = new InPlaceAsk();
  registry = createDirtyRegistry();
  onDone = vi.fn(async () => {});
  const p = $state({
    block: mkBlock(), n: 3, isNext: true, isLast: false, isFirstBlockOfVersion: false,
    version: mkVersion(), isMainAdmin: true, busy: false, atFocus: true, ask, onDone, ...over,
  });
  props = p;
  const h = document.createElement('button');
  h.id = `block-${(p.block as AdminTreeBlock).id}-header`;
  target.appendChild(h);
  cmp = mount(PublishStripHarness, { target, props, context: new Map([[DIRTY_REGISTRY_KEY, registry]]) });
  flushSync();
}
const btn = (action: string) => target.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
const qBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.inline-confirm button.${k}`)!;
const warning = () => target.querySelector('.inline-confirm .warning')?.textContent?.trim() ?? null;
const pill = () => target.querySelector('.hdr-status .pub-pill');
const state = () => pill()?.textContent?.trim() ?? null;
const posts = (re: RegExp) => fetchSpy.mock.calls
  .filter(([u, i]) => re.test(String(u)) && (i as RequestInit)?.method === 'POST')
  .map(([, i]) => new Headers((i as RequestInit).headers));
const msgs = () => toasts.list.map((t) => t.message);
async function publishAndConfirm() {
  btn('block-publish')!.click();
  await settle();
  qBtn('confirm').click();
  await settle(); await settle();
}

beforeEach(() => {
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(() => jres({}));
  (globalThis as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch;
  session.user = {
    id: 1, email: 'me@example.org', full_name: 'Me', is_superuser: false, is_disabled: false,
    photo_url: null, has_course_admin: true, has_main_admin: true, has_run_teacher: false,
  };
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(() => {
  if (cmp) { unmount(cmp); cmp = null; }
  target.remove();
  (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  session.user = null;
  clearToasts();
});

describe('BlockPublishStrip', () => {
  it('the pill is grey for Draft and green for Published, on the header row', () => {
    render();
    expect(pill()!.classList.contains('on')).toBe(false);
    unmount(cmp!); cmp = null;
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true });
    expect(pill()!.classList.contains('on')).toBe(true);
    expect(target.querySelector('.hdr-action [data-action="block-unpublish"]')).not.toBeNull();
  });
  it('Publish sits in the header\'s action spot; no line of its own', () => {
    render();
    expect(target.querySelector('.hdr-action [data-action="block-publish"]')).not.toBeNull();
    expect(target.querySelector('.pub-strip')).toBeNull();
  });
  it('the question opens on its own row under the header: the pill stays, the button goes', async () => {
    render();
    btn('block-publish')!.click();
    await settle();
    expect(state()).toBe('Draft');
    expect(btn('block-publish')).toBeNull();
    const hdr = target.querySelector('.hdr')!;
    const q = target.querySelector('.inline-confirm')!;
    expect(hdr.contains(q)).toBe(false);
    expect(hdr.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('shows Published date or Draft', () => {
    render({ block: mkBlock({ published_at: PUB }), isNext: false });
    expect(state()).toBe('Published 03 Dec 2026');
    unmount(cmp!); cmp = null;
    render();
    expect(state()).toBe('Draft');
  });

  it('only the next block shows Publish block N', () => {
    render();
    expect(btn('block-publish')!.textContent!.trim()).toBe('Publish');
    expect(btn('block-publish')!.getAttribute('aria-label')).toBe('Publish block 3');
    unmount(cmp!); cmp = null;
    render({ isNext: false });
    expect(btn('block-publish')).toBeNull();
    for (const v of [mkVersion({ state: 'archived' }), mkVersion({ is_disabled: true })]) {
      unmount(cmp!); cmp = null;
      render({ version: v });
      expect(btn('block-publish')).toBeNull();
    }
  });

  it('Publish confirms with the exact text, the first-block sentence and the last writer', async () => {
    render({ block: mkBlock({ tree_change: LARS(5) }), isFirstBlockOfVersion: true, version: mkVersion({ state: 'created', published_at: null }) });
    btn('block-publish')!.click();
    await settle();
    expect(warning()).toBe(`${PUBLISH(3, 'Eigenvalues')} This version can then be chosen for new runs. Lars Holm changed it 1 hour ago.`);
    expect(qBtn('confirm').textContent!.trim()).toBe('Publish');
    expect(qBtn('confirm').classList.contains('primary')).toBe(true);
    expect(btn('block-publish')).toBeNull();   // the question stands in place of the strip
    expect(document.activeElement).toBe(qBtn('cancel'));
  });

  it('a dirty field does not block Publish; the question warns and the button leaves the row', async () => {
    render();
    registry.register({ isDirty: true });
    btn('block-publish')!.click();
    await settle();
    expect(warning()).toBe(`${PUBLISH(3, 'Eigenvalues')} Unsaved edits may be lost.`);
    expect(btn('block-publish')).toBeNull();
    qBtn('confirm').click();
    await settle(); await settle();
    expect(posts(/\/api\/blocks\/3\/publish$/)).toHaveLength(1);
  });

  it('Publish sends the block\'s tree number and, first time, the settings number', async () => {
    render({ isFirstBlockOfVersion: true, version: mkVersion({ state: 'created', published_at: null, change: mark(2) }) });
    await publishAndConfirm();
    const [h] = posts(/\/api\/blocks\/3\/publish$/);
    expect([h.get('X-Mathion-Base'), h.get('X-Mathion-Settings-Base')]).toEqual(['5', '2']);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(msgs()).toContain('Block 3 published');
    expect(document.activeElement).toBe(document.getElementById('block-3-header'));
    unmount(cmp!); cmp = null;
    fetchSpy.mockClear();
    render({ n: 4, block: mkBlock({ id: 4 }) });
    await publishAndConfirm();
    const [h2] = posts(/\/api\/blocks\/4\/publish$/);
    expect([h2.get('X-Mathion-Base'), h2.has('X-Mathion-Settings-Base')]).toEqual(['5', false]);
  });

  it('Publish works for a co-admin', async () => {
    render({ isMainAdmin: false });
    expect(btn('block-publish')!.disabled).toBe(false);
    await publishAndConfirm();
    expect(posts(/\/api\/blocks\/3\/publish$/)).toHaveLength(1);
  });

  it('a 412 asks Publish anyway? in place', async () => {
    let n = 0;
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') && n++ === 0 ? refusal('block', 8) : jres({})));
    render();
    await publishAndConfirm();
    expect(warning()).toBe('Lars Holm changed this block 2 minutes ago. Publish anyway?');
    expect(qBtn('confirm').textContent!.trim()).toBe('Publish anyway');
    qBtn('confirm').click();
    await settle(); await settle();
    expect(posts(/\/publish$/).map((h) => h.get('X-Mathion-Base'))).toEqual(['5', '8']);
    expect(msgs()).toContain('Block 3 published');
  });

  it('Publish anyway after a settings question resends the same block number and the new settings number, and publishes', async () => {
    let n = 0;
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') && n++ === 0 ? refusal('settings', 9) : jres({})));
    render({ isFirstBlockOfVersion: true, version: mkVersion({ state: 'created', published_at: null, change: mark(2) }) });
    await publishAndConfirm();
    expect(warning()).toBe('Lars Holm changed the version settings 2 minutes ago. Publish anyway?');
    qBtn('confirm').click();
    await settle(); await settle();
    expect(posts(/\/publish$/).map((h) => [h.get('X-Mathion-Base'), h.get('X-Mathion-Settings-Base')])).toEqual([['5', '2'], ['5', '9']]);
    expect(msgs()).toContain('Block 3 published');
  });

  it('Publish anyway after a block question keeps the settings number', async () => {
    let n = 0;
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') && n++ === 0 ? refusal('block', 8) : jres({})));
    render({ isFirstBlockOfVersion: true, version: mkVersion({ state: 'created', published_at: null, change: mark(2) }) });
    await publishAndConfirm();
    qBtn('confirm').click();
    await settle(); await settle();
    expect(posts(/\/publish$/).map((h) => [h.get('X-Mathion-Base'), h.get('X-Mathion-Settings-Base')])).toEqual([['5', '2'], ['8', '2']]);
  });

  it('Cancel on "Publish anyway?" reloads the tree; focus back on Publish', async () => {
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') ? refusal('block', 8) : jres({})));
    render();
    await publishAndConfirm();
    qBtn('cancel').click();
    await settle(); await settle();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(posts(/\/publish$/)).toHaveLength(1);
    expect(document.activeElement).toBe(btn('block-publish'));
  });

  it('a 409 out-of-order shows the server\'s sentence and reloads', async () => {
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') ? jres({ detail: 'Publish block 2 "Matrices" first.' }, 409) : jres({})));
    render();
    await publishAndConfirm();
    expect(msgs()).toContain('Publish block 2 "Matrices" first.');
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(btn('block-publish'));
  });

  it('a 403 "main admin only" or a 409 on Publish anyway shows today\'s message', async () => {
    for (const [status, detail] of [[403, TIP], [409, 'This block is already published.']] as const) {
      let n = 0;
      fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') ? (n++ === 0 ? refusal('block', 8) : jres({ detail }, status)) : jres({})));
      render();
      await publishAndConfirm();
      qBtn('confirm').click();
      await settle(); await settle();
      expect(msgs()).toContain(detail);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(target.querySelector('.inline-confirm')).toBeNull();
      unmount(cmp!); cmp = null;
      clearToasts();
    }
  });

  it('Unpublish only on the last published block', () => {
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true });
    expect(btn('block-unpublish')!.textContent!.trim()).toBe('Unpublish');
    unmount(cmp!); cmp = null;
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: false });
    expect(btn('block-unpublish')).toBeNull();
    unmount(cmp!); cmp = null;
    render({ isLast: false });
    expect(btn('block-unpublish')).toBeNull();
    unmount(cmp!); cmp = null;
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true, version: mkVersion({ state: 'archived' }) });
    expect(btn('block-unpublish')).toBeNull();
  });

  it('Unpublish greyed for a co-admin with the main-admin tip', async () => {
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true, isMainAdmin: false });
    expect([btn('block-unpublish')!.disabled, btn('block-unpublish')!.title]).toEqual([true, TIP]);
    btn('block-unpublish')!.disabled = false;
    btn('block-unpublish')!.click();
    await settle();
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(posts(/unpublish$/)).toEqual([]);
  });

  it('Unpublish confirms with the exact text and sends no base', async () => {
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true });
    btn('block-unpublish')!.click();
    await settle();
    expect(warning()).toBe('Unpublish block 3 "Eigenvalues"? Students no longer see it, and it can be changed freely again.');
    expect(qBtn('confirm').textContent!.trim()).toBe('Unpublish');
    qBtn('confirm').click();
    await settle(); await settle();
    const sent = posts(/\/api\/blocks\/3\/unpublish$/);
    expect(sent).toHaveLength(1);
    expect(sent[0].has('X-Mathion-Base')).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(msgs()).toContain('Block 3 unpublished');
    expect(document.activeElement).toBe(document.getElementById('block-3-header'));
  });

  it('Unpublish refusal shows the server\'s sentence', async () => {
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/unpublish') ? jres({ detail: '3 students have opened this block, so it stays published.' }, 409) : jres({})));
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true });
    btn('block-unpublish')!.click();
    await settle();
    qBtn('confirm').click();
    await settle(); await settle();
    expect(msgs()).toContain('3 students have opened this block, so it stays published.');
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(btn('block-unpublish'));
  });

  it('R49: the block stops being the next one while Publish asks: the confirm sends nothing', async () => {
    render();
    btn('block-publish')!.click();
    await settle();
    props.isNext = false;
    flushSync();
    qBtn('confirm').click();
    await settle();
    expect(posts(/\/publish$/)).toEqual([]);
    expect(target.querySelector('.inline-confirm')).toBeNull();
  });

  it('R49: the block becomes the version\'s first while Publish asks: the confirm sends nothing', async () => {
    render();
    btn('block-publish')!.click();
    await settle();
    props.isFirstBlockOfVersion = true;
    flushSync();
    qBtn('confirm').click();
    await settle();
    expect(posts(/\/publish$/)).toEqual([]);
    expect(target.querySelector('.inline-confirm')).toBeNull();
  });

  it('R49: the block stops being the next one under "Publish anyway?": the confirm resends nothing, says nothing and reloads', async () => {
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') ? refusal('block', 8) : jres({})));
    render();
    await publishAndConfirm();
    expect(warning()).toContain('Publish anyway?');
    props.isNext = false;
    flushSync();
    qBtn('confirm').click();
    await settle(); await settle();
    expect(posts(/\/publish$/)).toHaveLength(1);
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(msgs()).toEqual([]);
    expect(onDone).toHaveBeenCalledTimes(1);   // the tree behind the refusal is reloaded
    expect(document.activeElement).toBe(document.getElementById('block-3-header'));
  });

  it('R49: the block stops being the last published one while Unpublish asks: the confirm sends nothing', async () => {
    render({ block: mkBlock({ published_at: PUB }), isNext: false, isLast: true });
    btn('block-unpublish')!.click();
    await settle();
    props.isLast = false;
    flushSync();
    qBtn('confirm').click();
    await settle();
    expect(posts(/unpublish$/)).toEqual([]);
    expect(target.querySelector('.inline-confirm')).toBeNull();
  });

  it('Publish stays greyed while Cancel reloads the tree', async () => {
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish') ? refusal('block', 8) : jres({})));
    let release!: () => void;
    render({ onDone: vi.fn(() => new Promise<void>((r) => { release = r; })) });
    await publishAndConfirm();
    qBtn('cancel').click();
    await settle();
    expect(btn('block-publish')!.disabled).toBe(true);
    release();
    await settle(); await settle();
    expect(btn('block-publish')!.disabled).toBe(false);
    expect(document.activeElement).toBe(btn('block-publish'));
  });

  it('on a version\'s first block the confirm names the later writer of the block and the settings', async () => {
    const mia = mark(2, { by_id: 3, by: 'Mia Berg', at: twoMin });
    render({ block: mkBlock({ tree_change: LARS(5) }), isFirstBlockOfVersion: true, version: mkVersion({ state: 'created', published_at: null, change: mia }) });
    btn('block-publish')!.click();
    await settle();
    expect(warning()).toMatch(/Mia Berg changed it 2 minutes ago\.$/);
    unmount(cmp!); cmp = null;
    render({ block: mkBlock({ tree_change: LARS(5) }), version: mkVersion({ change: mia }) });
    btn('block-publish')!.click();
    await settle();
    expect(warning()).toMatch(/Lars Holm changed it 1 hour ago\.$/);
  });

  it('the block goes while its confirm is open: focus moves to the course link', async () => {
    const link = document.createElement('a');
    link.href = '/courses/c';
    link.dataset.action = 'course-link';
    document.body.appendChild(link);
    try {
      render();
      btn('block-publish')!.click();
      await settle();
      expect(document.activeElement).toBe(qBtn('cancel'));
      document.getElementById('block-3-header')!.remove();
      unmount(cmp!); cmp = null;
      await settle();
      expect(ask.current).toBeNull();
      expect(document.activeElement).toBe(link);
    } finally { link.remove(); }
  });

  it('busy greys both buttons', () => {
    render({ busy: true });
    expect(btn('block-publish')!.disabled).toBe(true);
    unmount(cmp!); cmp = null;
    render({ busy: true, block: mkBlock({ published_at: PUB }), isNext: false, isLast: true });
    expect(btn('block-unpublish')!.disabled).toBe(true);
  });

  it('a refusal arriving after the block left the focus asks nothing: it shows the sentence and reloads', async () => {
    let release!: () => void;
    fetchSpy.mockImplementation((u: string) => (String(u).endsWith('/publish')
      ? new Promise<Response>((r) => { release = () => void refusal('block', 8).then(r); })
      : jres({})));
    render();
    btn('block-publish')!.click();
    await settle();
    qBtn('confirm').click();
    await settle();
    props.atFocus = false;
    flushSync();
    await settle();
    release();
    await settle(); await settle();
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(msgs()).toContain('Someone else changed this meanwhile.');
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(posts(/\/publish$/)).toHaveLength(1);
  });

  it('away from the focus: the state, no buttons; an open question goes', async () => {
    render();
    btn('block-publish')!.click();
    await settle();
    props.atFocus = false;
    flushSync();
    await settle();
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(btn('block-publish')).toBeNull();
    expect(state()).toBe('Draft');
  });
});
