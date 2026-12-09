import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import VersionEditPage from '../pages/editor/VersionEditPage.svelte';
import { clearEditorVersion, loadAdminTree } from '../stores/currentEditorVersion.svelte';
import { api } from '../lib/api';
import { navigate, currentRoute, matchRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { routes } from '../routes';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import type { AdminTree, AdminTreeBlock, AdminTreeItem, AdminTreeSequence, AdminTreeVersion } from '../lib/types';
import type { DirtyRegistry } from '../lib/dirtyRegistry.svelte';
import { settle, until } from './support/settle';
import { mark } from './support/mark';
import { session } from '../stores/session.svelte';
import { MAIN_ADMIN_ONLY } from '../lib/editorReasons';
import { currentEditorVersion } from '../stores/currentEditorVersion.svelte';

// Capture the page's real registry so a test can register a dirty tracker
// without depending on which body a block renders.
const hoisted = vi.hoisted(() => ({ registry: null as DirtyRegistry | null }));
vi.mock('../lib/dirtyRegistry.svelte', async (importOriginal) => {
  const m = await importOriginal<typeof import('../lib/dirtyRegistry.svelte')>();
  return { ...m, createDirtyRegistry: () => (hoisted.registry = m.createDirtyRegistry()) };
});

// Real router + real store; only fetch is stubbed (SequenceAccordion.interactive idiom).
const fetchSpy = vi.fn();
const originalFetch = globalThis.fetch;
function jres(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status < 400, status,
    json: () => Promise.resolve(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}
// jsdom has no scrollIntoView; the page's focus $effect calls it on route expansion.
Element.prototype.scrollIntoView = () => {};
// …nor scrollTo; the page row's Cancel calls it (D38).
window.scrollTo = (() => {}) as typeof window.scrollTo;

function mkVersion(over: Partial<AdminTreeVersion> = {}): AdminTreeVersion {
  return {
    id: 1, course_id: 1, state: 'created', is_disabled: false, info_md: '', info_html: '',
    max_quiz_attempts: 3, label: 'Autumn 2026 revision', created_at: '2026-01-01T00:00:00Z',
    published_at: null, archived_at: null, content_updated_at: '2026-01-01T00:00:00Z', change: mark(), tree_change: mark(), run_count: null, ...over,
  };
}
function mkBlock(id: number, over: Partial<AdminTreeBlock> = {}): AdminTreeBlock {
  return { id, version_id: 1, title: `Block ${id}`, slug: `b${id}`, order: id, info: '', info_html: '', change: mark(), tree_change: mark(), published_at: null, sequences: [], ...over };
}

let tree: AdminTree;
const PUB = '2026-12-03T10:00:00Z';
let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

// The admin-tree GET serves `tree` as it stands at call time, so a test can
// mutate `tree` before a refresh to model the server's new state.
function serve(extra: (url: string, init?: RequestInit) => Promise<Response> | undefined = () => undefined) {
  fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
    const custom = extra(String(url), init);
    if (custom) return custom;
    if (String(url).endsWith('/admin-tree')) return jres(structuredClone(tree));
    return jres({});
  });
}

beforeEach(async () => {
  __resetGuardsForTests();
  await navigate('/courses/c/edit/v/1', { force: true });
  tree = { course: { id: 1, name: 'Applied Linear Algebra', slug: 'c', is_main_admin: true }, version: mkVersion(), blocks: [mkBlock(10)] };
  fetchSpy.mockReset();
  (globalThis as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch;
  serve();
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(() => {
  if (component) { unmount(component); component = null; }
  if (target.parentNode) target.parentNode.removeChild(target);
  (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  clearEditorVersion();
  clearToasts();
  __resetGuardsForTests();
  vi.restoreAllMocks();
});

async function render(props: Record<string, string> = { courseSlug: 'c', versionId: '1' }) {
  component = mount(VersionEditPage, { target, props: props as { courseSlug: string; versionId: string } });
  await settle();
}

describe('VersionEditPage — heading (3b, §5.2)', () => {
  it('leads with the course link, then " · label", the mono id and the badges', async () => {
    await render();
    const h1 = target.querySelector('h1')!;
    expect(h1.textContent).toBe('Applied Linear Algebra · Autumn 2026 revision');
    const a = h1.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('/courses/c/edit');
    expect(a.title).toBe('Back to versions');
    // 5c T5 (user): the id and the attempt limit are quiet chips around the state badge, not mono text.
    expect(target.querySelector('.editor-heading .vid')).toBeNull();
    const chips = [...target.querySelectorAll('.editor-heading .hchip, .editor-heading .vbadge')].map((c) => c.textContent);
    expect(chips).toEqual(['v. 1', 'max 3 quiz attempts', 'Draft']);   // state last (user, T5); "v. N" (user, 2026-10-08)
    // On the shaded page the state badge carries the chips' outline, or it would vanish.
    expect(target.querySelector('.editor-heading .vbadge')!.classList.contains('outlined')).toBe(true);
  });

  it('non-empty version info shows as muted rendered text between the heading and the blocks (5c T5, user)', async () => {
    tree.version = mkVersion({ info_md: 'Hi **all**', info_html: `<p>Hi <strong>all</strong> <a href="https://example.org/v">ext</a> <a href="${location.origin}/courses/x">page</a></p>` });
    await render();
    const info = target.querySelector('.vinfo')!;
    expect(info.querySelector('strong')!.textContent).toBe('all');   // rendered, not the markdown source
    expect(info.textContent).not.toContain('**');
    expect(info.classList.contains('prose')).toBe(true);
    expect(info.classList.contains('compact')).toBe(true);
    expect(info.querySelector('a[href="https://example.org/v"]')!.getAttribute('target')).toBe('_blank');
    expect(info.querySelector(`a[href="${location.origin}/courses/x"]`)!.hasAttribute('target')).toBe(false);
    const heading = target.querySelector('.editor-heading')!;
    const blocks = target.querySelector('section.blocks')!;
    expect(heading.compareDocumentPosition(info) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(info.compareDocumentPosition(blocks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('empty version info renders nothing', async () => {
    await render();
    expect(target.querySelector('.vinfo')).toBeNull();
  });

  it('a limit of one reads "max 1 quiz attempt"', async () => {
    tree.version = mkVersion({ max_quiz_attempts: 1 });
    await render();
    expect([...target.querySelectorAll('.editor-heading .hchip')].map((c) => c.textContent)).toEqual(['v. 1', 'max 1 quiz attempt']);
  });

  it('without a label the h1 is the course link only', async () => {
    tree.version = mkVersion({ label: '' });
    await render();
    expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra');
  });

  it('a plain click on the course link routes in-app', async () => {
    await render();
    const a = target.querySelector<HTMLAnchorElement>('h1 a')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(ev);
    await settle();
    expect(ev.defaultPrevented).toBe(true);
    expect(currentRoute.path).toBe('/courses/c/edit');
  });

  it('a Cmd/Ctrl-click on the course link is not intercepted', async () => {
    await render();
    let prevented: boolean | null = null;
    // Runs after the app's delegated handler; it records, then blocks jsdom's own navigation.
    const probe = (e: Event) => { prevented = e.defaultPrevented; e.preventDefault(); };
    window.addEventListener('click', probe);
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      target.querySelector('h1 a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...mod }));
      await settle();
      expect(prevented).toBe(false);
      expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    }
    window.removeEventListener('click', probe);
  });

  it('a disabled version shows the information banner', async () => {
    tree.version = mkVersion({ is_disabled: true });
    await render();
    expect(target.querySelector('.banner')!.textContent).toBe('This version is disabled — editing is not allowed. Enable it first.');
  });
});

describe('VersionEditPage — page states (9d)', () => {
  it('an invalid id renders a page ErrorState with Back to versions', async () => {
    await render({ courseSlug: 'c', versionId: 'abc' });
    const es = target.querySelector('.error-state.page')!;
    expect(es.querySelector('h1')!.textContent).toBe('Bad URL');
    const back = [...es.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Back to versions')!;
    back.click();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit');
  });

  it('a load failure without a tree renders "Couldn\'t load"', async () => {
    serve((url) => (url.endsWith('/admin-tree') ? jres({ detail: 'Boom' }, 500) : undefined));
    await render();
    const es = target.querySelector('.error-state.page')!;
    expect(es.querySelector('h1')!.textContent).toBe("Couldn't load");
    expect(es.textContent).toContain('Boom');
  });

  it('shows a Skeleton until the tree arrives', async () => {
    let release!: () => void;
    serve((url) => (url.endsWith('/admin-tree') ? new Promise<void>((r) => { release = r; }).then(() => jres(structuredClone(tree))) : undefined));
    component = mount(VersionEditPage, { target, props: { courseSlug: 'c', versionId: '1' } });
    flushSync();
    expect(target.querySelector('.skeleton')).not.toBeNull();
    release();
    await settle();
    expect(target.querySelector('.skeleton')).toBeNull();
  });
});

describe('VersionEditPage — version settings (Slice-5c T5)', () => {
  const gear = () => target.querySelector<HTMLButtonElement>('.editor-heading button[aria-label="Version settings"]')!;
  const settingsPanel = () => document.querySelector<HTMLElement>('section.modal-panel');

  describe('Reload after a refused save (overwrite protection P4)', () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    const field = () => settingsPanel()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!;
    const alt = () => settingsPanel()!.querySelector<HTMLButtonElement>('footer.modal-foot .inline-confirm button.alt')!;
    function typeLabel(v: string) { field().value = v; field().dispatchEvent(new Event('input', { bubbles: true })); flushSync(); }
    function refuse(treeFails = false) {
      serve((url, init) => {
        if (url === '/api/versions/1' && init?.method === 'PATCH') {
          tree.version = mkVersion({ label: 'Theirs', change: mark(8) });
          return jres({ detail: 'x', error_code: 'changed_elsewhere', unit: 'settings', by: 'Lars Holm', at, no: 8 }, 412);
        }
        if (treeFails && url.endsWith('/admin-tree') && fetchSpy.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'PATCH')) {
          return jres({ detail: 'Boom' }, 500);
        }
        return undefined;
      });
    }

    it('the dialog is rebuilt from the fresh tree: their fields, and the next save sends their number', async () => {
      tree.version = mkVersion({ change: mark(4) });
      refuse();
      await render();
      gear().click(); await settle();
      const first = settingsPanel();
      typeLabel('Mine');
      [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
      await settle();
      alt().click();
      await settle(); await settle();
      expect(settingsPanel()).not.toBe(first);
      expect(field().value).toBe('Theirs');
      serve();
      typeLabel('Mine again');
      [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
      await settle();
      const sent = fetchSpy.mock.calls.filter(([u, i]) => String(u) === '/api/versions/1' && (i as RequestInit | undefined)?.method === 'PATCH');
      expect(new Headers((sent.at(-1)![1] as RequestInit).headers).get('X-Mathion-Base')).toBe('8');
    });

    it('a Reload answered after the dialog was closed and opened again leaves the new dialog alone', async () => {
      tree.version = mkVersion({ change: mark(4) });
      let release!: () => void; let held = false;
      serve((url, init) => {
        if (url === '/api/versions/1' && init?.method === 'PATCH') {
          tree.version = mkVersion({ label: 'Theirs', change: mark(8) });
          return jres({ detail: 'x', error_code: 'changed_elsewhere', unit: 'settings', by: 'Lars Holm', at, no: 8 }, 412);
        }
        if (url.includes('/versions/2/')) return jres({ ...structuredClone(tree), version: mkVersion({ id: 2 }), blocks: [] });
        if (!held && url.endsWith('/versions/1/admin-tree') && fetchSpy.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'PATCH')) {
          held = true;
          const snap = structuredClone(tree);
          return new Promise<void>((r) => { release = r; }).then(() => jres(snap));
        }
        return undefined;
      });
      const props = await renderReactive();
      gear().click(); await settle();
      typeLabel('Mine');
      [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
      await settle();
      alt().click(); await settle();
      expect(held).toBe(true);
      props.versionId = '2'; flushSync(); await settle(); await settle();
      expect(settingsPanel()).toBeNull();
      props.versionId = '1'; flushSync(); await settle(); await settle();
      gear().click(); await settle();
      const second = settingsPanel();
      typeLabel('New text');
      release(); await settle(); await settle();
      expect(settingsPanel()).toBe(second);
      expect(field().value).toBe('New text');
    });

    it('a Reload whose own load is overtaken by a newer one still rebuilds the dialog from the newer tree', async () => {
      tree.version = mkVersion({ change: mark(4) });
      let release!: () => void; let held = false;
      serve((url, init) => {
        if (url === '/api/versions/1' && init?.method === 'PATCH') {
          tree.version = mkVersion({ label: 'Theirs', change: mark(8) });
          return jres({ detail: 'x', error_code: 'changed_elsewhere', unit: 'settings', by: 'Lars Holm', at, no: 8 }, 412);
        }
        if (!held && url.endsWith('/versions/1/admin-tree') && fetchSpy.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'PATCH')) {
          held = true;
          const snap = structuredClone(tree);
          return new Promise<void>((r) => { release = r; }).then(() => jres(snap));
        }
        return undefined;
      });
      await render();
      gear().click(); await settle();
      const first = settingsPanel();
      typeLabel('Mine');
      [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
      await settle();
      alt().click(); await settle();
      expect(held).toBe(true);
      await loadAdminTree(1, { force: true });                 // another load lands first
      release(); await settle(); await settle();
      expect(settingsPanel()).not.toBe(first);
      expect(field().value).toBe('Theirs');
      expect(field().readOnly).toBe(false);
    });

    it('a Reload answered while a newer load still runs waits for it and rebuilds from its tree', async () => {
      tree.version = mkVersion({ change: mark(4) });
      const releases: (() => void)[] = [];
      serve((url, init) => {
        if (url === '/api/versions/1' && init?.method === 'PATCH') {
          tree.version = mkVersion({ label: 'Theirs', change: mark(8) });
          return jres({ detail: 'x', error_code: 'changed_elsewhere', unit: 'settings', by: 'Lars Holm', at, no: 8 }, 412);
        }
        if (releases.length < 2 && url.endsWith('/versions/1/admin-tree') && fetchSpy.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'PATCH')) {
          const snap = structuredClone(tree);
          return new Promise<void>((r) => { releases.push(r); }).then(() => jres(snap));
        }
        return undefined;
      });
      await render();
      gear().click(); await settle();
      typeLabel('Mine');
      [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
      await settle();
      alt().click(); await settle();                           // Reload's load: held
      tree.version = mkVersion({ label: 'Newest', change: mark(9) });
      const newer = loadAdminTree(1, { force: true });         // a newer load: held too
      await settle();
      expect(releases.length).toBe(2);
      releases[0]!(); await settle(); await settle();          // Reload's own answer comes back first
      releases[1]!(); await newer; await settle(); await settle();
      expect(field().value).toBe('Newest');
      expect(field().readOnly).toBe(false);
    });

    it('a Reload whose tree load fails keeps the dialog and the typed fields', async () => {
      tree.version = mkVersion({ change: mark(4) });
      refuse(true);
      await render();
      gear().click(); await settle();
      const first = settingsPanel();
      typeLabel('Mine');
      [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
      await settle();
      alt().click();
      await settle(); await settle();
      expect(settingsPanel()).toBe(first);
      expect(field().value).toBe('Mine');
      expect(toasts.list.map((t) => t.message)).toContain('Could not load the latest version.');
    });
  });

  it('the heading ✎ opens the settings modal; the old Version info card is gone', async () => {
    await render();
    expect(target.querySelector('.meta-card')).toBeNull();
    gear().click(); await settle();
    expect(settingsPanel()!.querySelector('h2')!.textContent).toBe('Version settings');
    expect(settingsPanel()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!.value).toBe('Autumn 2026 revision');
    expect(settingsPanel()!.querySelector('footer.modal-foot')).not.toBeNull();
  });

  it.each([
    ['published', { state: 'published' as const }],
    ['archived', { state: 'archived' as const }],
    ['disabled', { is_disabled: true }],
  ])('on a %s version the modal opens read-only', async (_n, over) => {
    tree.version = mkVersion(over);
    await render();
    gear().click(); await settle();
    expect(settingsPanel()!.querySelector('footer.modal-foot')).toBeNull();
    expect(settingsPanel()!.querySelector('input, textarea')).toBeNull();
    expect(settingsPanel()!.textContent).toContain('Autumn 2026 revision');
  });

  it('a save PATCHes the version, refreshes the heading and returns focus to ✎', async () => {
    serve((url, init) => {
      if (url === '/api/versions/1' && init?.method === 'PATCH') { tree.version = mkVersion({ label: 'Spring' }); return jres(tree.version); }
      return undefined;
    });
    await render();
    gear().click(); await settle();
    const lbl = settingsPanel()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!;
    lbl.value = 'Spring'; lbl.dispatchEvent(new Event('input', { bubbles: true })); flushSync();
    [...settingsPanel()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!.click();
    await settle(); await settle();
    expect(settingsPanel()).toBeNull();
    expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra · Spring');
    expect(document.activeElement).toBe(gear());
  });

  it('an open modal is guard-dirty once edited', async () => {
    await render();
    gear().click(); await settle();
    const lbl = settingsPanel()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!;
    lbl.value = 'X'; lbl.dispatchEvent(new Event('input', { bubbles: true })); flushSync();
    expect(hoisted.registry!.isAnyDirty()).toBe(true);
  });

  it('switching to another version closes the modal', async () => {
    const props = await renderReactive();
    gear().click(); await settle();
    expect(settingsPanel()).not.toBeNull();
    tree = { ...tree, version: mkVersion({ id: 2 }) };
    props.versionId = '2';
    await settle();
    expect(settingsPanel()).toBeNull();
  });
});

type PageProps = { courseSlug: string; versionId: string; blockId?: string; sequenceId?: string };

// Props as a $state object so a test can change the route block id in place,
// as App.svelte does when the router matches a new URL on the same page.
async function renderReactive(init: PageProps = { courseSlug: 'c', versionId: '1' }) {
  const props = $state<PageProps>(init);
  component = mount(VersionEditPage, { target, props });
  await settle();
  return props;
}

// Some open draft on the page (5c T5: the Version info card that used to
// supply one is gone; any registered dirty tracker is the same to the page).
async function makeDirty() {
  hoisted.registry!.register({ isDirty: true });
  await settle();
}
const btnByText = (text: string) =>
  [...target.querySelectorAll<HTMLButtonElement>('.state-actions button')].find((b) => b.textContent?.trim() === text);
const posts = () => fetchSpy.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST').map(([u]) => String(u));
// Polish 1 (D38): the page question under the title, and in a modal's footer or body top.
const pageRow = () => target.querySelector<HTMLElement>('.page-ask');
const pageBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.page-ask .inline-confirm button.${k}`);
const footAskBtn = (k: 'confirm' | 'cancel') =>
  document.querySelector<HTMLButtonElement>(`section.modal-panel footer.modal-foot .inline-confirm button.${k}`);
const bodyAskBtn = (k: 'confirm' | 'cancel') =>
  document.querySelector<HTMLButtonElement>(`section.modal-panel .modal-body > .ask-slot .inline-confirm button.${k}`);
// A draft the page's Discard really drops (makeDirty's tracker has no discard()).
async function makeDraft() {
  const t = { dirty: true, get isDirty() { return t.dirty; }, discard() { t.dirty = false; } };
  hoisted.registry!.register(t);
  await settle();
  return t;
}
// Polish 1 #3, #4, #5: the tree's question, under the node.
const treeBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.tree-ask .inline-confirm button.${k}`);

describe('VersionEditPage — "+ Add block" (Slice-5c T3)', () => {
  const addLine = () => [...target.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add block'));
  const addInput = () => target.querySelector<HTMLInputElement>('input[aria-label="New block title"]');
  const typeTitle = (v: string) => {
    addInput()!.value = v;
    addInput()!.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  };

  it('shown at every depth on a created version, after the blocks list (user 2026-10-08)', async () => {
    tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [], change: mark() }] })];
    const props = await renderReactive();
    const after = () => {
      const list = target.querySelector('section.blocks .blocks-list')!;
      expect(list.compareDocumentPosition(addLine()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(list.contains(addLine()!)).toBe(false);
    };
    after();
    expect(target.querySelector('button[aria-label="New block"]')).toBeNull();   // the T1 interim + is gone
    props.blockId = '10';
    await settle();
    expect(target.querySelector('.canvas.d1')).not.toBeNull();
    after();
    props.sequenceId = '20';
    await settle();
    expect(target.querySelector('.canvas.d2')).not.toBeNull();   // a real depth 2, not a stale-id fallback
    after();
  });

  it('Enter on + Add right after a create opens the form (VR-B)', async () => {
    let hold = false;
    let releaseTree!: () => void;
    serve((url) => (hold && url.endsWith('/admin-tree')
      ? new Promise<void>((r) => { releaseTree = r; }).then(() => jres(structuredClone(tree)))
      : undefined));
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    hold = true;
    addInput()!.form!.requestSubmit(); await settle();
    expect(document.activeElement).toBe(addLine());
    addLine()!.click(); await settle();          // the reload is still held
    expect(addInput()).not.toBeNull();
    expect(addInput()!.readOnly).toBe(false);
    const ok = () => target.querySelector<HTMLButtonElement>('button[aria-label="Create block"]')!;
    expect(target.querySelector<HTMLButtonElement>('button[aria-label="Cancel new block"]')!.disabled).toBe(false);
    expect(ok().disabled).toBe(true);               // empty: a truly disabled ✓ never takes focus
    typeTitle('Second');
    expect(ok().title).toBe('Wait for the request to finish');
    addInput()!.form!.requestSubmit(); await settle();
    const posts = () => fetchSpy.mock.calls.filter(([u, i]) => String(u) === '/api/versions/1/blocks' && (i as RequestInit)?.method === 'POST');
    expect(posts()).toHaveLength(1);              // ✓ waits for the reload
    expect(ok().getAttribute('aria-disabled')).toBe('true');
    releaseTree(); await settle();
    expect(addInput()!.value).toBe('Second');
    expect(ok().hasAttribute('aria-disabled')).toBe(false);
    expect(ok().title).toBe('Create');
  });

  it('a create whose reload lands after the author left the reopened form does not pull focus back (VR-B)', async () => {
    let hold = false;
    let releaseTree!: () => void;
    serve((url) => (hold && url.endsWith('/admin-tree')
      ? new Promise<void>((r) => { releaseTree = r; }).then(() => jres(structuredClone(tree)))
      : undefined));
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    hold = true;
    addInput()!.form!.requestSubmit(); await settle();
    addLine()!.click(); await settle();
    (document.activeElement as HTMLElement).blur();
    releaseTree(); await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('+ Add is blocked while a create from a discarded form still posts (VR-B)', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: 'boom' }, 500))
      : undefined));
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    addInput()!.form!.requestSubmit(); await settle();
    const nav = navigate('/courses/c/edit/v/1/blocks/10');   // the guard asks; Discard closes the form
    await settle();
    pageBtn('confirm')!.click();
    await nav; await settle();
    expect(addInput()).toBeNull();
    expect(addLine()!.getAttribute('aria-disabled')).toBe('true');
    expect(addLine()!.title).toBe('Wait for the request to finish');
    addLine()!.click(); await settle();
    expect(addInput()).toBeNull();
    release(); await settle();
    expect(addLine()!.hasAttribute('aria-disabled')).toBe(false);
    expect(addLine()!.hasAttribute('title')).toBe(false);
  });

  it('✕ closes a form reopened while the create\'s reload is held (VR-B)', async () => {
    let hold = false;
    let releaseTree!: () => void;
    serve((url) => (hold && url.endsWith('/admin-tree')
      ? new Promise<void>((r) => { releaseTree = r; }).then(() => jres(structuredClone(tree)))
      : undefined));
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    hold = true;
    addInput()!.form!.requestSubmit(); await settle();
    addLine()!.click(); await settle();
    target.querySelector<HTMLButtonElement>('button[aria-label="Cancel new block"]')!.click(); await settle();
    expect(addInput()).toBeNull();
    releaseTree(); await settle();
  });

  it('an IME-commit Escape (keyCode 229) keeps the add row (VR-B)', async () => {
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    addInput()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: false, bubbles: true, cancelable: true }));
    await settle();
    expect(addInput()!.value).toBe('Matrices');
  });

  it('the add row centres ✓ and ✕ in one wrapper; ✕ rings gray (VR-B)', async () => {
    await render();
    addLine()!.click(); await settle();
    const acts = target.querySelector('.add-row .add-acts')!;
    expect([...acts.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Create block', 'Cancel new block']);
    expect(acts.querySelector('button[aria-label="Cancel new block"]')!.classList.contains('cancel')).toBe(true);
  });

  it('an open row is not closed by a depth change (the line is not tied to the focus)', async () => {
    // Empty row: a typed one would go through the guard prompt on a real navigate.
    const props = await renderReactive();
    addLine()!.click();
    await settle();
    props.blockId = '10';
    await settle();
    expect(addInput()).not.toBeNull();
  });

  it('after a create, focus returns to the line for the next one', async () => {
    await render();
    addLine()!.click();
    await settle();
    typeTitle('Matrices');
    addInput()!.form!.requestSubmit();
    await settle();
    expect(document.activeElement).toBe(addLine());
  });

  // F2 (C7 point 1): the ✓ is blocked, not disabled, while the create is in flight.
  it('a failed create from a clicked ✓ keeps focus on the ✓ (aria-disabled while busy)', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: 'boom' }, 500))
      : undefined));
    await render();
    addLine()!.click();
    await settle();
    typeTitle('Matrices');
    const ok = () => target.querySelector<HTMLButtonElement>('button[aria-label="Create block"]')!;
    ok().focus();
    ok().click();
    await settle();
    expect(ok().disabled).toBe(false);
    expect(ok().getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(ok());
    ok().click();   // blocked: the form's guard stops a second POST
    await settle();
    expect(fetchSpy.mock.calls.filter(([u, i]) => String(u) === '/api/versions/1/blocks' && (i as RequestInit)?.method === 'POST')).toHaveLength(1);
    release();
    await settle();
    expect(ok().hasAttribute('aria-disabled')).toBe(false);
    expect(document.activeElement).toBe(ok());
  });

  it('a create that fails after a discard toasts the field and the unmapped parts (VR-B)', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: [
        { loc: ['body', 'title'], msg: 'Too long' }, { loc: ['body', 'slug'], msg: 'Bad slug' }] }, 422))
      : undefined));
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    addInput()!.form!.requestSubmit(); await settle();
    const nav = navigate('/courses/c/edit/v/1/blocks/10');
    await settle();
    pageBtn('confirm')!.click();
    await nav; await settle();
    release(); await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Too long; Bad slug', 'error']]);
  });

  it('a rejected create frees the field and ✕ again (VR-B)', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: 'boom' }, 500))
      : undefined));
    await render();
    addLine()!.click(); await settle();
    typeTitle('Matrices');
    addInput()!.form!.requestSubmit(); await settle();
    const cancel = () => target.querySelector<HTMLButtonElement>('button[aria-label="Cancel new block"]')!;
    expect(addInput()!.readOnly).toBe(true);
    expect(cancel().disabled).toBe(true);
    release(); await settle();
    expect(addInput()!.readOnly).toBe(false);
    expect(cancel().disabled).toBe(false);
    cancel().click(); await settle();
    expect(addInput()).toBeNull();
  });

  it('a failed create repairs a focus the browser dropped from the disabled × (review r2)', async () => {
    let release!: () => void;
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: 'boom' }, 500))
      : undefined));
    await render();
    addLine()!.click();
    await settle();
    typeTitle('Matrices');
    addInput()!.form!.requestSubmit();
    await settle();
    const stand = document.createElement('button');
    target.append(stand); stand.focus(); stand.remove();
    release();
    await settle();
    expect(document.activeElement).toBe(target.querySelector('button[aria-label="Create block"]'));
  });

  it('a published version offers Add block', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB })];
    await render();
    expect(addLine()).not.toBeUndefined();
  });

  it('an archived version offers no Add block', async () => {
    tree.version = mkVersion({ state: 'archived' });
    await render();
    expect(addLine()).toBeUndefined();
  });

  it('the line opens a focused title row; submit POSTs {title} only — no info (D7)', async () => {
    await render();
    addLine()!.click();
    await settle();
    expect(document.activeElement).toBe(addInput());
    typeTitle('Matrices');
    addInput()!.form!.requestSubmit();
    await settle();
    const post = fetchSpy.mock.calls.find(([u, i]) => String(u) === '/api/versions/1/blocks' && (i as RequestInit)?.method === 'POST')!;
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({ title: 'Matrices' });   // no info (D7)
    expect(addInput()).toBeNull();
  });

  it('Esc closes the row without a request and returns focus to the line', async () => {
    await render();
    addLine()!.click();
    await settle();
    typeTitle('x');
    const calls = fetchSpy.mock.calls.length;
    addInput()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(addInput()).toBeNull();
    expect(fetchSpy.mock.calls.length).toBe(calls);
    expect(document.activeElement).toBe(addLine());
  });

  it('a server error shows under the row', async () => {
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? jres({ detail: [{ loc: ['body', 'title'], msg: 'Too long' }] }, 422)
      : undefined));
    await render();
    addLine()!.click();
    await settle();
    typeTitle('x');
    addInput()!.form!.requestSubmit();
    await settle();
    const err = target.querySelector('section.blocks .add-err')!;
    expect(err.textContent).toContain('Too long');
    expect(addInput()!.getAttribute('aria-invalid')).toBe('true');
    expect(addInput()!.getAttribute('aria-describedby')).toBe(err.id);
    expect(err.id).not.toBe('');
  });

  it('a failure that is not about the title shows under the row but leaves the title valid (review t5-r1)', async () => {
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? jres({ detail: 'Server exploded' }, 500)
      : undefined));
    await render();
    addLine()!.click();
    await settle();
    typeTitle('x');
    addInput()!.form!.requestSubmit();
    await settle();
    const err = target.querySelector('section.blocks .add-err')!;
    expect(err.textContent).toContain('Server exploded');
    expect(addInput()!.hasAttribute('aria-invalid')).toBe(false);
    expect(addInput()!.getAttribute('aria-describedby')).toBe(err.id);
  });

  it('the line is not blocked by an open draft (D3)', async () => {
    await render();
    await makeDirty();
    expect(addLine()!.disabled).toBe(false);
  });

  it('a typed title is guard-dirty; Discard on the page question drops it', async () => {
    await render();
    addLine()!.click();
    await settle();
    typeTitle('New block');
    const nav = navigate('/courses/c/edit/v/1/blocks/10');
    await settle();
    expect(pageRow()!.querySelector('.warning')!.textContent!.trim()).toBe('Discard unsaved changes and continue?');
    pageBtn('confirm')!.click();
    await nav;
    await settle();
    expect(addInput()).toBeNull();
    await navigate('/courses/c/edit/v/1');
    await settle();
    expect(pageRow()).toBeNull();
  });

  it('a create failure after a confirmed discard toasts and leaves no stale error for the next open', async () => {
    clearToasts();
    let release!: () => void;
    serve((url, init) => (url === '/api/versions/1/blocks' && init?.method === 'POST'
      ? new Promise<void>((r) => { release = r; }).then(() => jres({ detail: 'Title already taken' }, 409))
      : undefined));
    await render();
    addLine()!.click();
    await settle();
    typeTitle('Intro');
    addInput()!.form!.requestSubmit();
    await settle();
    const nav = navigate('/courses/c/edit/v/1/blocks/10');
    await settle();
    pageBtn('confirm')!.click();
    await nav;
    await settle();
    expect(addInput()).toBeNull();
    release();
    await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Title already taken', 'error']]);
    await navigate('/courses/c/edit/v/1');
    await settle();
    addLine()!.click();
    await settle();
    expect(addInput()!.value).toBe('');
    expect(target.querySelector('section.blocks .add-err')).toBeNull();
  });

  it('empty: "No blocks yet" where blocks can be added, "This version has no blocks." otherwise', async () => {
    tree.blocks = [];
    await render();
    expect(target.querySelector('section.blocks .empty-state .title')!.textContent).toBe('No blocks yet');
    unmount(component!);
    component = null;
    tree.version = mkVersion({ state: 'published' });
    clearEditorVersion();
    await render();
    expect(target.querySelector('section.blocks .empty-state .title')!.textContent).toBe('No blocks yet');
    unmount(component!);
    component = null;
    tree.version = mkVersion({ state: 'archived' });
    clearEditorVersion();
    await render();
    expect(target.querySelector('section.blocks .empty-state .title')!.textContent).toBe('This version has no blocks.');
  });
});

describe('VersionEditPage — state bar (T4)', () => {
  const labels = () => [...target.querySelectorAll('.state-actions button')].map((b) => [b.textContent?.trim(), (b as HTMLElement).dataset.variant]);
  // Polish 1 #20, #21: the question in place of the whole bar.
  const barBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.state-actions .inline-confirm button.${k}`)!;
  const barWarning = () => target.querySelector('.state-actions .inline-confirm .warning')!.textContent!.trim();
  const trigger = (action: string) => target.querySelector<HTMLButtonElement>(`.state-actions [data-action="version-${action}"]`);

  it('the bar has no Publish or Revert', async () => {
    await render();
    expect(labels()).toEqual([['Disable', 'secondary'], ['Delete', 'danger']]);
    expect(trigger('publish')).toBeNull();
    unmount(component!); component = null;
    tree.version = mkVersion({ state: 'published' });
    await render();
    expect(labels()).toEqual([['Archive', 'secondary'], ['Disable', 'secondary']]);
    expect(trigger('revert')).toBeNull();
  });

  it('the archive confirm names unpublished blocks and runs', async () => {
    tree.version = mkVersion({ state: 'published', run_count: 2 });
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11), mkBlock(12)];
    await render();
    trigger('archive')!.click();
    await settle();
    expect(barWarning()).toBe('Archive version 1? Blocks 2 and 3 are not published and never will be in this version. 2 runs use it.');
  });

  it('the archive confirm of a fully published version says nothing more', async () => {
    tree.version = mkVersion({ state: 'published', run_count: 1 });
    tree.blocks = [mkBlock(10, { published_at: PUB })];
    await render();
    trigger('archive')!.click();
    await settle();
    expect(barWarning()).toBe('Archive version 1?');
  });

  it('disabled created: Enable (secondary, D45) only', async () => {
    tree.version = mkVersion({ is_disabled: true });
    await render();
    expect(labels()).toEqual([['Enable', 'secondary']]);
  });

  it('#20: an archive refreshes the page to the new state; focus goes to the first button of the new bar', async () => {
    tree.version = mkVersion({ state: 'published' });
    await render();
    tree.version = mkVersion({ state: 'archived' }); // the server's state after the POST
    trigger('archive')!.click();
    await settle();
    barBtn('confirm').click();
    await settle();
    await settle();
    expect(target.querySelector('.editor-heading .vbadge')!.textContent).toBe('Archived');
    expect(target.querySelector('.state-actions .inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(trigger('disable'));
  });

  it('an offline archive toasts OFFLINE_MESSAGE (fix-pass review)', async () => {
    tree.version = mkVersion({ state: 'published' });
    serve((url, init) => (url === '/api/versions/1/archive' && init?.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : undefined));
    await render();
    trigger('archive')!.click();
    await settle();
    barBtn('confirm').click();
    await settle();
    expect(toasts.list.map((t) => t.message)).toContain('Could not reach server. Check your connection.');
  });

  it('#20: a failed archive returns focus to the trigger', async () => {
    tree.version = mkVersion({ state: 'published' });
    serve((url, init) => (url === '/api/versions/1/archive' && init?.method === 'POST' ? jres({ detail: 'Conflict' }, 409) : undefined));
    await render();
    trigger('archive')!.click();
    await settle();
    barBtn('confirm').click();
    await settle();
    await settle();
    expect(target.querySelector('.state-actions .inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(trigger('archive'));
  });

  it('archive and disable warn when dirty — one question at a time, Cancel back to its trigger', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB })];
    await render();
    hoisted.registry!.register({ isDirty: true });
    const ask = async (action: string, text: string, verb: string) => {
      trigger(action)!.click();
      await settle();
      expect(barWarning()).toBe(text);
      expect(barBtn('confirm').textContent!.trim()).toBe(verb);
      barBtn('cancel').click();
      await settle();
      expect(document.activeElement).toBe(trigger(action));
    };
    await ask('archive', 'Archive version 1? Unsaved edits may be lost.', 'Archive');
    await ask('disable', 'Disable version 1? Unsaved edits may be lost.', 'Disable');
    expect(posts()).toEqual([]);
  });

  it('#20, #21: Cancel while a block reorder disables the bar lands on the course link, never <body> (whole-branch review)', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
    let release: () => void = () => {};
    serve((url, init) => (url.endsWith('/blocks/reorder') && init?.method === 'POST'
      ? new Promise<Response>((r) => { release = () => r(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })); })
      : undefined));
    await render();
    for (const action of ['disable', 'delete']) {
      trigger(action)!.click();
      await settle();
      target.querySelector<HTMLButtonElement>('[aria-label^="Move block down"]:not([disabled])')!.click();
      await settle();
      expect(trigger(action)).toBeNull();          // the question stands in place of the bar
      barBtn('cancel').click();
      await settle();
      expect(trigger(action)!.hasAttribute('disabled')).toBe(true);
      expect([action, document.activeElement]).toEqual([action, target.querySelector('h1 a')]);
      release();
      await settle();
    }
  });

  it('enable never carries the suffix', async () => {
    tree.version = mkVersion({ is_disabled: true });
    await render();
    hoisted.registry!.register({ isDirty: true }); // dirty, so a suffix would show
    trigger('enable')!.click();
    await settle();
    expect(barWarning()).toBe('Enable version 1?');
  });

  it('a clean page asks without the suffix', async () => {
    await render();
    trigger('disable')!.click();
    await settle();
    expect(barWarning()).toBe('Disable version 1?');
  });

  it('#21: delete-version warns when dirty and navigates with force (one question only)', async () => {
    await render();
    await makeDirty();
    trigger('delete')!.click();
    await settle();
    expect(barWarning()).toBe('Delete version v1? This cannot be undone. Unsaved edits may be lost.');
    expect(barBtn('confirm').textContent!.trim()).toBe('Delete');
    expect(barBtn('confirm').classList.contains('danger')).toBe(true);
    barBtn('confirm').click();
    await settle();
    expect(fetchSpy.mock.calls.filter(([u, init]) => String(u) === '/api/versions/1' && (init as RequestInit).method === 'DELETE')).toHaveLength(1);
    expect(currentRoute.path).toBe('/courses/c/edit');
  });

  it('delete-version sends the whole-version number of the tree on screen when the confirm opened', async () => {
    tree.version = mkVersion({ tree_change: mark(4) });
    await render();
    trigger('delete')!.click();
    await settle();
    tree.version = mkVersion({ tree_change: mark(9) });   // a reload under the open confirm
    await loadAdminTree(1, { force: true });
    await settle();
    barBtn('confirm').click();
    await settle();
    const sent = fetchSpy.mock.calls.find(([u, init]) => String(u) === '/api/versions/1' && (init as RequestInit).method === 'DELETE');
    expect(new Headers((sent![1] as RequestInit).headers).get('X-Mathion-Base')).toBe('4');
  });

  it('delete-version replaces the history entry, so Back skips the deleted version', async () => {
    await render();
    const replaceSpy = vi.spyOn(history, 'replaceState');
    trigger('delete')!.click();
    await settle();
    barBtn('confirm').click();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit');
    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/courses/c/edit');
  });

  it('R49: a version switch withdraws the bar question', async () => {
    serve((url) => (url.endsWith('/versions/2/admin-tree')
      ? jres({ ...structuredClone(tree), version: mkVersion({ id: 2, label: 'Second' }) })
      : undefined));
    const props = await renderReactive();
    trigger('disable')!.click();
    await settle();
    props.versionId = '2';
    await settle();
    expect(target.querySelector('.state-actions .inline-confirm')).toBeNull();
    expect(posts()).toEqual([]);
  });
});

describe('VersionEditPage — the bar for a co-admin (co-admins R5)', () => {
  const TIP = 'Only the main admin can do this';
  const bar = () => [...target.querySelectorAll<HTMLButtonElement>('.state-actions button')].map((b) => [b.textContent?.trim(), b.disabled, b.title]);
  const trigger = (action: string) => target.querySelector<HTMLButtonElement>(`.state-actions [data-action="version-${action}"]`);
  const barBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.state-actions .inline-confirm button.${k}`)!;
  const question = () => target.querySelector('.state-actions .inline-confirm');
  const deletes = () => fetchSpy.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE').map(([u]) => String(u));
  const STATES: [string, Partial<AdminTreeVersion>, [string, boolean][]][] = [
    ['created', {}, [['Disable', true], ['Delete', true]]],
    ['published', { state: 'published' }, [['Archive', true], ['Disable', true]]],
    ['archived', { state: 'archived' }, [['Disable', true]]],
    ['disabled', { is_disabled: true }, [['Enable', true]]],
  ];
  beforeEach(() => { tree.course.is_main_admin = false; });

  it.each(STATES)('greys Archive, Disable, Enable and Delete for a co-admin, each in the state that shows it (%s)', async (_name, over, want) => {
    tree.version = mkVersion(over);
    await render();
    expect(bar()).toEqual(want.map(([label, grey]) => [label, grey, grey ? TIP : '']));
  });

  it.each(STATES)("the main admin's bar has the same buttons, live and without the tip (%s)", async (_name, over, want) => {
    tree.course.is_main_admin = true;
    tree.version = mkVersion(over);
    await render();
    expect(bar()).toEqual(want.map(([label]) => [label, false, '']));
  });

  it.each([
    ['published', { state: 'published' }, ['archive', 'disable']],
    ['disabled', { is_disabled: true }, ['enable']],
    ['created', {}, ['disable', 'delete']],
  ] as [string, Partial<AdminTreeVersion>, string[]][])('a forced click on a greyed button asks nothing and sends nothing (%s)', async (_name, over, actions) => {
    tree.version = mkVersion(over);
    await render();
    for (const action of actions) {
      trigger(action)!.disabled = false;
      trigger(action)!.click();
      await settle();
      expect([action, question()]).toEqual([action, null]);
    }
    expect(posts()).toEqual([]);
    expect(deletes()).toEqual([]);
  });

  it.each([
    ['archive', { state: 'published' }],
    ['delete', {}],
  ] as [string, Partial<AdminTreeVersion>][])('R49: a %s question open when the role is lost goes without acting', async (action, over) => {
    tree.course.is_main_admin = true;
    tree.version = mkVersion(over);
    await render();
    trigger(action)!.click();
    await settle();
    expect(question()).not.toBeNull();
    tree.course.is_main_admin = false;
    await loadAdminTree(1, { force: true });
    await settle();
    barBtn('confirm').click();
    await settle();
    expect(question()).toBeNull();
    expect(posts()).toEqual([]);
    expect(deletes()).toEqual([]);
    expect([trigger(action)!.disabled, trigger(action)!.title]).toEqual([true, TIP]);
  });

  it.each([
    ['archive', { state: 'published' }, '/api/versions/1/archive', 'POST', 'h1 a'],
    ['delete', {}, '/api/versions/1', 'DELETE', 'h1 a'],
  ] as [string, Partial<AdminTreeVersion>, string, string, string][])('a main admin made a co-admin meanwhile: the refused %s reloads the bar, greyed, focus on the first usable', async (action, over, url, method, focus) => {
    tree.course.is_main_admin = true;
    tree.version = mkVersion(over);
    serve((u, init) => {
      if (!u.endsWith(url) || init?.method !== method) return undefined;
      tree.course.is_main_admin = false;   // made a co-admin before this request
      return jres({ detail: TIP }, 403);
    });
    await render();
    trigger(action)!.click();
    await settle();
    barBtn('confirm').click();
    await settle();
    await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([[TIP, 'error']]);
    expect([trigger(action)!.disabled, trigger(action)!.title]).toEqual([true, TIP]);
    expect(document.activeElement).toBe(target.querySelector(focus));
  });

  it('another refusal leaves the bar as it was', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.course.is_main_admin = true;
    serve((u, init) => (u.endsWith('/archive') && init?.method === 'POST' ? jres({ detail: 'Something else' }, 409) : undefined));
    await render();
    const trees = () => fetchSpy.mock.calls.filter(([u]) => String(u).endsWith('/admin-tree')).length;
    const before = trees();
    trigger('archive')!.click();
    await settle();
    barBtn('confirm').click();
    await settle();
    await settle();
    expect(trees()).toBe(before);
    expect(trigger('archive')!.disabled).toBe(false);
  });
});

describe('VersionEditPage — a late transition / delete after a version switch (Review Focus 4)', () => {
  function holdOn(match: (url: string, init?: RequestInit) => boolean) {
    let release!: () => void;
    const held = new Promise<Response>((r) => { release = () => r(jres({}) as unknown as Response); });
    serve((url, init) => {
      if (match(url, init)) return held.then(() => jres({}));
      if (url.endsWith('/versions/2/admin-tree')) {
        return jres({ ...structuredClone(tree), version: mkVersion({ id: 2, label: 'Second' }) });
      }
      return undefined;
    });
    return () => release();
  }

  it('a disable that lands after switching to v2 does not reload v1 over it', async () => {
    const release = holdOn((u) => u === '/api/versions/1/disable');
    const props = await renderReactive();
    btnByText('Disable')!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('.state-actions .inline-confirm button.confirm')!.click();
    await settle();
    props.versionId = '2';
    await settle();
    expect(target.querySelector('.editor-heading .hchip')!.textContent).toBe('v. 2');
    release();
    await settle();
    expect(target.querySelector('.skeleton')).toBeNull();
    expect(target.querySelector('.editor-heading .hchip')!.textContent).toBe('v. 2');
    expect(fetchSpy.mock.calls.filter(([u]) => String(u) === '/api/versions/1/admin-tree')).toHaveLength(1);
  });

  it('a delete that lands after switching to v2 does not navigate away', async () => {
    const release = holdOn((u, init) => u === '/api/versions/1' && init?.method === 'DELETE');
    const props = await renderReactive();
    btnByText('Delete')!.click();
    await settle();
    target.querySelector<HTMLButtonElement>('.state-actions .inline-confirm button.confirm')!.click();
    await settle();
    props.versionId = '2';
    await settle();
    release();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    expect(target.querySelector('.editor-heading .hchip')!.textContent).toBe('v. 2');
  });
});

// Router-driven props, as App.svelte supplies them: getters over the live
// route, so the page follows the accordions' own navigate() calls.
async function renderRouted() {
  const param = (k: string) => matchRoute(routes, currentRoute.path)?.params[k];
  component = mount(VersionEditPage, {
    target,
    props: {
      get courseSlug() { return param('courseSlug') ?? ''; },
      get versionId() { return param('versionId') ?? ''; },
      get blockId() { return param('blockId'); },
      get sequenceId() { return param('sequenceId'); },
      get itemId() { return param('itemId'); },
    },
  });
  await settle();
}

describe('VersionEditPage — a create-sequence draft and a confirmed collapse (D3)', () => {
  it('collapse with Discard on the page question drops the draft; re-expanding, + opens an empty form without a question', async () => {
    await navigate('/courses/c/edit/v/1/blocks/10', { force: true });
    await renderRouted();
    const plus = () => [...target.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add sequence'))!;
    const title = () => target.querySelector<HTMLInputElement>('input[aria-label="New sequence title"]');
    plus().click();
    await settle();
    title()!.value = 'Draft';
    title()!.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const nav = navigate('/courses/c/edit/v/1'); // collapse the block: the page question asks under the title
    await settle();
    expect(pageRow()).not.toBeNull();
    pageBtn('confirm')!.click();
    await nav;
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    // 5c: a collapsed block carries no "+ Add sequence" — expand it, then open the row.
    target.querySelector<HTMLButtonElement>('#block-10-header')!.click();
    await settle();
    plus().click();
    await settle();
    expect(pageRow()).toBeNull();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/10');
    expect(title()!.value).toBe('');
  });
});

describe('VersionEditPage — tree deletes (T5b, Polish 1 #3, #5)', () => {
  const seq20: AdminTreeSequence = { id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [], change: mark() };

  it('deleting the expanded block lands on the version with no "Block not found."; focus ends on "+ Add block"', async () => {
    serve((url, init) => {
      if (url === '/api/blocks/10' && init?.method === 'DELETE') { tree.blocks = []; return jres({}); }
      return undefined;
    });
    await navigate('/courses/c/edit/v/1/blocks/10', { force: true });
    await renderRouted();
    target.querySelector<HTMLButtonElement>('button[aria-label="Delete block Block 10"]')!.click();
    await settle();
    expect(target.querySelector('.block-card > .tree-ask .warning')!.textContent!.trim())
      .toBe('Delete block "Block 10"? This cannot be undone.');
    treeBtn('confirm')!.click();
    await settle();
    await settle();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    expect(target.querySelector('#block-10-header')).toBeNull();
    expect(toasts.list.map((t) => t.message)).not.toContain('Block not found.');
    expect(document.activeElement).toBe(target.querySelector('[data-action="add-block"]'));
  });

  it('#5: with another block left, focus goes to its header', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
    serve((url, init) => {
      if (url === '/api/blocks/10' && init?.method === 'DELETE') { tree.blocks = [mkBlock(11)]; return jres({}); }
      return undefined;
    });
    await navigate('/courses/c/edit/v/1/blocks/10', { force: true });
    await renderRouted();
    target.querySelector<HTMLButtonElement>('button[aria-label="Delete block Block 10"]')!.click();
    await settle();
    treeBtn('confirm')!.click();
    await settle();
    await settle();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    expect(document.activeElement).toBe(target.querySelector('#block-11-header'));
  });

  it('deleting the expanded sequence lands on its block with no "Sequence not found."; focus on the block header', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq20] })];
    serve((url, init) => {
      if (url === '/api/sequences/20' && init?.method === 'DELETE') { tree.blocks[0].sequences = []; return jres({}); }
      return undefined;
    });
    await navigate('/courses/c/edit/v/1/blocks/10/sequences/20', { force: true });
    await renderRouted();
    target.querySelector<HTMLButtonElement>('button[aria-label="Delete sequence Seq 20"]')!.click();
    await settle();
    treeBtn('confirm')!.click();
    await settle();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/10');
    expect(target.querySelector('#seq-20-header')).toBeNull();
    expect(toasts.list.map((t) => t.message)).not.toContain('Sequence not found.');
    expect(document.activeElement).toBe(target.querySelector('#block-10-header'));
  });

  it('a tree question goes when the route moves on (R49), and sends nothing', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq20] })];
    await navigate('/courses/c/edit/v/1/blocks/10/sequences/20', { force: true });
    await renderRouted();
    target.querySelector<HTMLButtonElement>('button[aria-label="Delete sequence Seq 20"]')!.click();
    await settle();
    expect(treeBtn('cancel')).not.toBeNull();
    target.querySelector<HTMLButtonElement>('#seq-20-header')!.click();     // collapse the sequence
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/10');
    expect(target.querySelector('.tree-ask')).toBeNull();
    expect(fetchSpy.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'DELETE')).toBe(false);
  });
});

// ---- Slice-5b T3b: the item modal hosted on the item route ----
function mkItem(id: number, over: Partial<AdminTreeItem> = {}): AdminTreeItem {
  return {
    id, sequence_id: 20, title: `Item ${id}`, slug: `i${id}`, order: id, type: 'static_page',
    content_md: `body ${id}`, content_html: '', video_url: null, script_url: null, questions_count: 0, change: mark(), ...over,
  };
}
const SEQ = '/courses/c/edit/v/1/blocks/10/sequences/20';
const ITEM = (id: number) => `${SEQ}/items/${id}`;
// jsdom fires popstate for history.back() on the SECOND macrotask after the
// call (probed: one setTimeout(0) is not enough), so wait two timer hops.
const tick0 = () => new Promise((r) => setTimeout(r, 0));
async function waitPop() { await tick0(); await tick0(); await settle(); await settle(); }
const modal = () => document.querySelector<HTMLElement>('section.modal-panel');
const xBtn = () => modal()!.querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!;
const trashBtn = () => modal()!.querySelector<HTMLButtonElement>('button[aria-label="Delete item"]')!;
const pencil = (id: number) => document.getElementById(`item-${id}-open`) as HTMLButtonElement | null;
const titleField = () => modal()!.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
const msgs = () => toasts.list.map((t) => t.message);
function typeInto(el: HTMLInputElement, v: string) {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
const esc = (init: KeyboardEventInit = {}) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }));
// A DELETE /api/items/{id} held until release(); release() also drops the item from the served tree.
function holdDelete(id: number) {
  let release!: () => void;
  serve((url, init) => {
    if (url === `/api/items/${id}` && init?.method === 'DELETE') {
      return new Promise<Response>((r) => {
        release = () => {
          const s = tree.blocks[0].sequences[0];
          s.items = s.items.filter((x) => x.id !== id);
          void jres({}).then(r);
        };
      });
    }
    return undefined;
  });
  return () => release();
}

describe('VersionEditPage — the item modal (Slice-5b T3b)', () => {
  beforeEach(() => {
    tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [mkItem(30), mkItem(31)], change: mark() }] })];
  });
  async function openFromPage(id = 30) {
    await navigate(SEQ, { force: true });
    await renderRouted();
    pencil(id)!.focus();
    pencil(id)!.click();
    await settle();
  }

  it('Open, then ×: the modal closes, the sequence stays open, focus is back on the pencil', async () => {
    await openFromPage();
    expect(currentRoute.path).toBe(ITEM(30));
    expect(modal()!.querySelector('h2.item-name')!.textContent).toBe('Item 30');
    expect(modal()!.querySelector('.item-ctx')!.textContent).toBe('Block 10 › Seq 20 · item 1 of 2');   // 5c D11: the path
    xBtn().click();
    await waitPop();
    expect(currentRoute.path).toBe(SEQ);
    expect(modal()).toBeNull();
    expect(document.activeElement).toBe(pencil(30));
  });

  it('restore beats fallback: focus returns to what had it when the item opened', async () => {
    await navigate(SEQ, { force: true });
    await renderRouted();
    const header = target.querySelector<HTMLElement>('#seq-20-header')!;
    header.focus();
    await navigate(ITEM(30));
    await settle();
    expect(modal()).not.toBeNull();
    xBtn().click();
    await waitPop();
    expect(document.activeElement).toBe(header);
  });

  it('in-page open: ×, × and Escape call history.back() once and stop on the sequence', async () => {
    await openFromPage();
    const back = vi.spyOn(history, 'back');
    xBtn().click();
    xBtn().click();
    esc();
    expect(back).toHaveBeenCalledTimes(1);
    await waitPop();
    expect(currentRoute.path).toBe(SEQ);
  });

  it('Escape closes; an auto-repeat Escape does not', async () => {
    await openFromPage();
    const back = vi.spyOn(history, 'back');
    esc({ repeat: true });
    expect(back).not.toHaveBeenCalled();
    esc();
    expect(back).toHaveBeenCalledTimes(1);
    await waitPop();
    expect(modal()).toBeNull();
  });

  it('× with a draft asks in the item modal\'s footer (R46); Cancel re-arms × and focuses it; Discard closes', async () => {
    await openFromPage();
    typeInto(titleField(), 'Draft');
    const back = vi.spyOn(history, 'back');
    xBtn().click();
    await waitPop();
    expect(modal()!.querySelector('footer.modal-foot .inline-confirm .warning')!.textContent!.trim())
      .toBe('Discard unsaved changes and continue?');
    expect(document.activeElement).toBe(footAskBtn('cancel'));
    expect(modal()!.querySelector('div.body-rest')!.hasAttribute('inert')).toBe(true);
    expect(pageRow()).toBeNull();
    footAskBtn('cancel')!.click();
    await waitPop();
    expect(currentRoute.path).toBe(ITEM(30));
    expect(titleField().value).toBe('Draft');
    expect(document.activeElement).toBe(xBtn());
    xBtn().click();
    await waitPop();
    footAskBtn('confirm')!.click();
    await waitPop();
    expect(back).toHaveBeenCalledTimes(2);
    expect(currentRoute.path).toBe(SEQ);
    expect(modal()).toBeNull();
  });

  it('deep link, then ×: the address is replaced with the sequence; history.back() is never used', async () => {
    await navigate(ITEM(30), { force: true });
    await renderRouted();
    const back = vi.spyOn(history, 'back');
    const replace = vi.spyOn(history, 'replaceState');
    xBtn().click();
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(null, '', SEQ);
    expect(currentRoute.path).toBe(SEQ);
    expect(modal()).toBeNull();
  });

  it('deep link with a draft: × asks, Cancel keeps the draft and re-arms; Escape asks again', async () => {
    await navigate(ITEM(30), { force: true });
    await renderRouted();
    typeInto(titleField(), 'Draft');
    xBtn().click();
    await settle();
    expect(footAskBtn('cancel')).not.toBeNull();
    footAskBtn('cancel')!.click();
    await settle();
    expect(currentRoute.path).toBe(ITEM(30));
    expect(titleField().value).toBe('Draft');
    esc();
    await settle();
    expect(footAskBtn('cancel')).not.toBeNull();
    expect(titleField().value).toBe('Draft');
  });

  it('browser Back and the course link ask while the modal has a draft; Cancel keeps it', async () => {
    await openFromPage();
    typeInto(titleField(), 'Draft');
    history.back();
    await waitPop();
    expect(footAskBtn('cancel')).not.toBeNull();
    footAskBtn('cancel')!.click();
    await waitPop();
    expect(modal()).not.toBeNull();
    target.querySelector<HTMLAnchorElement>('h1 a')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(footAskBtn('cancel')).not.toBeNull();
    footAskBtn('cancel')!.click();
    await settle();
    expect(currentRoute.path).toBe(ITEM(30));
    expect(titleField().value).toBe('Draft');
  });

  it('a stale item address toasts "Item not found." and replaces the address with the sequence', async () => {
    await navigate(ITEM(999), { force: true });
    await renderRouted();
    await settle();
    expect(msgs()).toContain('Item not found.');
    expect(currentRoute.path).toBe(SEQ);
    expect(modal()).toBeNull();
  });

  it('delete: one question, frozen in flight, one replace+force close after which the reload lands, then toast and header focus', async () => {
    const release = holdDelete(30);
    let modalAtReload: boolean | null = null;
    const inner = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).endsWith('/admin-tree') && modalAtReload === false) modalAtReload = modal() !== null;
      return inner(url, init);
    });
    await openFromPage();
    const back = vi.spyOn(history, 'back');
    const replace = vi.spyOn(history, 'replaceState');
    trashBtn().click();
    await settle();
    expect(modal()!.querySelector('.modal-body > .ask-slot .warning')!.textContent!.trim())
      .toBe('Delete item "Item 30"? This cannot be undone.');
    bodyAskBtn('confirm')!.click();
    await settle();
    expect(document.activeElement).toBe(bodyAskBtn('confirm'));      // R54: the busy confirm holds focus
    expect(modal()!.querySelector('div.body-rest')!.hasAttribute('inert')).toBe(true);
    xBtn().click();
    esc();
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(currentRoute.path).toBe(ITEM(30));
    modalAtReload = false;           // arm: record the modal's presence at the next tree GET
    release();
    await settle();
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(null, '', SEQ);
    expect(currentRoute.path).toBe(SEQ);
    expect(modal()).toBeNull();
    expect(modalAtReload).toBe(false);   // the reload ran after the modal unmounted
    expect(pencil(30)).toBeNull();
    expect(msgs()).toContain('Item deleted');
    expect(msgs()).not.toContain('Item not found.');
    expect(document.activeElement).toBe(target.querySelector('#seq-20-header'));
  });

  it('a failed DELETE keeps the modal open and unfrozen, with focus on the trash', async () => {
    serve((url, init) => (url === '/api/items/30' && init?.method === 'DELETE' ? jres({ detail: 'Nope' }, 409) : undefined));
    await openFromPage();
    trashBtn().click();
    await settle();
    bodyAskBtn('confirm')!.click();
    await settle();
    await settle();
    expect(msgs()).toContain('Nope');
    expect(currentRoute.path).toBe(ITEM(30));
    expect(modal()!.querySelector('div.body-rest')!.hasAttribute('inert')).toBe(false);
    expect(xBtn().disabled).toBe(false);
    expect(bodyAskBtn('confirm')).toBeNull();
    expect(document.activeElement).toBe(trashBtn());
  });

  it('browser Back during the DELETE, then another item: not frozen, × works, and the late success never navigates', async () => {
    const release = holdDelete(30);
    await openFromPage(30);
    trashBtn().click();
    await settle();
    bodyAskBtn('confirm')!.click();
    await settle();
    history.back();
    await waitPop();
    expect(currentRoute.path).toBe(SEQ);
    pencil(31)!.focus();
    pencil(31)!.click();
    await settle();
    expect(modal()!.querySelector('h2.item-name')!.textContent).toBe('Item 31');
    expect(modal()!.querySelector('div.body-rest')!.hasAttribute('inert')).toBe(false);
    expect(xBtn().disabled).toBe(false);
    const back = vi.spyOn(history, 'back');
    release();
    await settle();
    await settle();
    expect(currentRoute.path).toBe(ITEM(31));
    expect(back).not.toHaveBeenCalled();
    xBtn().click();
    await waitPop();
    expect(back).toHaveBeenCalledTimes(1);
    expect(currentRoute.path).toBe(SEQ);
  });

  it('a late DELETE success does not steal focus from where the author moved it (VR-B)', async () => {
    const release = holdDelete(30);
    await openFromPage(30);
    trashBtn().click();
    await settle();
    bodyAskBtn('confirm')!.click();
    await settle();
    history.back();
    await waitPop();
    expect(currentRoute.path).toBe(SEQ);
    pencil(31)!.focus();
    release();
    await settle();
    await settle();
    expect(msgs()).toContain('Item deleted');
    expect(document.activeElement).toBe(pencil(31));
  });

  it("B's trash is disabled while A's DELETE runs, with a reason title (VR-B)", async () => {
    const release = holdDelete(30);
    await openFromPage(30);
    trashBtn().click();
    await settle();
    bodyAskBtn('confirm')!.click();
    await settle();
    history.back();
    await waitPop();
    pencil(31)!.focus();
    pencil(31)!.click();
    await settle();
    expect(trashBtn().disabled).toBe(true);
    expect(trashBtn().title).toBe('Wait for the request to finish');
    release();
    await settle();
    await settle();
    expect(trashBtn().disabled).toBe(false);
    expect(trashBtn().title).toBe('Delete this item');
  });

  it('a DELETE that lands after a version switch still toasts Item deleted (VR-B)', async () => {
    let release!: () => void;
    serve((url, init) => {
      if (url === '/api/items/30' && init?.method === 'DELETE') return new Promise<Response>((r) => { release = () => void jres({}).then(r); });
      if (url.endsWith('/versions/2/admin-tree')) return jres({ ...structuredClone(tree), version: mkVersion({ id: 2, label: 'Second' }) });
      return undefined;
    });
    await openFromPage(30);
    trashBtn().click();
    await settle();
    bodyAskBtn('confirm')!.click();
    await settle();
    await navigate('/courses/c/edit/v/2', { force: true });
    await settle();
    release();
    await settle();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/2');
    expect(toasts.list.map((t) => [t.message, t.kind])).toContainEqual(['Item deleted', 'success']);
  });

  it('the page behind cannot take focus while the modal is open', async () => {
    await openFromPage();
    target.querySelector<HTMLElement>('#seq-20-header')!.focus();
    expect(modal()!.contains(document.activeElement)).toBe(true);
  });

  it('after creating an item (New item modal, 5c D10) the editor opens on it; × goes Back (R1 push) and lands focus on its Open pencil', async () => {
    serve((url, init) => {
      if (url === '/api/sequences/20/items' && init?.method === 'POST') {
        tree.blocks[0].sequences[0].items.push(mkItem(99, { title: 'Fresh' }));
        return jres({ id: 99 });
      }
      return undefined;
    });
    await navigate(SEQ, { force: true });
    await renderRouted();
    const line = [...target.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add item'))!;
    line.focus();   // Chrome focuses a clicked button: it becomes the New item modal's opener
    line.click();
    await settle();
    expect(modal()!.querySelector('h2')!.textContent).toBe('New item');
    const t = modal()!.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    typeInto(t, 'Fresh');
    const before = history.length;
    const create = [...modal()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Create')!;
    create.focus();
    create.click();
    await settle();
    await settle();
    expect(currentRoute.path).toBe(ITEM(99));
    expect(history.length).toBe(before + 1);   // R1: a push, so the item's × is Back
    expect(modal()!.querySelector('h2.item-name')!.textContent).toBe('Fresh');
    xBtn().click();
    await waitPop();
    expect(currentRoute.path).toBe(SEQ);
    expect(document.activeElement).toBe(pencil(99));
  });

  it('after creating an item in Safari (a click does not focus the line) × still lands focus on its Open pencil (5c D10 / 5b D18)', async () => {
    serve((url, init) => {
      if (url === '/api/sequences/20/items' && init?.method === 'POST') {
        tree.blocks[0].sequences[0].items.push(mkItem(99, { title: 'Fresh' }));
        return jres({ id: 99 });
      }
      return undefined;
    });
    await navigate(SEQ, { force: true });
    await renderRouted();
    // Safari model: focus sits elsewhere (here the sequence header's ✎) and the click leaves it there,
    // so that control becomes the New item modal's opener.
    const other = target.querySelector<HTMLButtonElement>('button[aria-label="Edit the sequence title"]')!;
    other.focus();
    expect(document.activeElement).toBe(other);
    [...target.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add item'))!.click();
    await settle();
    typeInto(modal()!.querySelector<HTMLInputElement>('input[aria-label="Title"]')!, 'Fresh');
    [...modal()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Create')!.click();
    await settle();
    await settle();
    expect(currentRoute.path).toBe(ITEM(99));
    xBtn().click();
    await waitPop();
    expect(currentRoute.path).toBe(SEQ);
    expect(document.activeElement).toBe(pencil(99));
  });

  it("after a deep-link close, focus lands on the closed item's Open pencil", async () => {
    await navigate(ITEM(31), { force: true });
    await renderRouted();
    xBtn().click();
    await settle();
    await settle();
    expect(currentRoute.path).toBe(SEQ);
    expect(document.activeElement).toBe(pencil(31));
  });

  it('a tree reload with focus on body does not move focus', async () => {
    await navigate(SEQ, { force: true });
    await renderRouted();
    (document.activeElement as HTMLElement | null)?.blur();
    target.querySelector<HTMLButtonElement>('button[aria-label="Move item down: Item 30"]')!.click();
    await settle();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('the item is deleted elsewhere while its modal is open: the reload closes it with "Item not found.", no error', async () => {
    await openFromPage();
    const errors: unknown[] = [];
    const onErr = (e: ErrorEvent) => { errors.push(e.error ?? e.message); };
    window.addEventListener('error', onErr);
    tree.blocks[0].sequences[0].items = [mkItem(31)];
    await loadAdminTree(1, { force: true });
    await settle();
    await settle();
    window.removeEventListener('error', onErr);
    expect(errors).toEqual([]);
    expect(msgs()).toContain('Item not found.');
    expect(currentRoute.path).toBe(SEQ);
    expect(modal()).toBeNull();
  });

  it('× while the page question is open in the item modal focuses its Cancel and never navigates twice; × works again after Cancel', async () => {
    await openFromPage();
    typeInto(titleField(), 'Draft');
    const back = vi.spyOn(history, 'back');
    xBtn().click();
    await waitPop();
    xBtn().focus();
    xBtn().click();
    esc();
    await waitPop();
    expect(back).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(footAskBtn('cancel'));
    footAskBtn('cancel')!.click();
    await waitPop();
    expect(document.activeElement).toBe(xBtn());
    xBtn().click();
    await waitPop();
    expect(back).toHaveBeenCalledTimes(2);
    expect(footAskBtn('cancel')).not.toBeNull();
  });

  it('R53: with the delete question open, Back with a draft elsewhere is refused; focus goes to its Cancel', async () => {
    await openFromPage();
    await makeDirty();               // a draft elsewhere on the page; the item itself is clean, so its trash is live
    trashBtn().click();
    await settle();
    xBtn().focus();
    history.back();
    await waitPop();
    expect(currentRoute.path).toBe(ITEM(30));
    expect(location.pathname).toBe(ITEM(30));
    expect(document.activeElement).toBe(bodyAskBtn('cancel'));
    expect(modal()!.querySelectorAll('.inline-confirm')).toHaveLength(1);
  });
});

// ---- Slice-5c T1: focus by depth ----
describe('VersionEditPage — focus by depth (Slice-5c T1)', () => {
  const seq20: AdminTreeSequence = { id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [], change: mark() };
  const canvas = () => target.querySelector('.canvas')!;
  const depthOf = () => ['d0', 'd1', 'd2'].filter((c) => canvas().classList.contains(c));

  it('depth classes follow navigation: d0 → d1 → d2 → d1 → d0 (Back included)', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq20] })];
    await renderRouted();
    expect(depthOf()).toEqual(['d0']);
    await navigate('/courses/c/edit/v/1/blocks/10'); await settle();
    expect(depthOf()).toEqual(['d1']);
    await navigate('/courses/c/edit/v/1/blocks/10/sequences/20'); await settle();
    expect(depthOf()).toEqual(['d2']);
    history.back(); await waitPop();
    expect(depthOf()).toEqual(['d1']);
    history.back(); await waitPop();
    expect(depthOf()).toEqual(['d0']);
    history.forward(); await waitPop();
    expect(depthOf()).toEqual(['d1']);
  });

  it('closed blocks are white rows only at the focus level (5c T5, user): all with nothing open, none once a block is open', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
    await navigate('/courses/c/edit/v/1', { force: true });
    await renderRouted();
    expect(target.querySelectorAll('.block-card.at-focus').length).toBe(2);
    await navigate('/courses/c/edit/v/1/blocks/10'); await settle();
    expect(target.querySelectorAll('.block-card.at-focus').length).toBe(0);   // 11 is outside: the page's shade
  });

  it('sequence rows are tinted only at the focus level (5c T5, user): all with the block open, none once a sequence is open', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq20, { ...seq20, id: 21, title: 'Seq 21', slug: 's21', order: 2 }] })];
    await navigate('/courses/c/edit/v/1/blocks/10', { force: true });
    await renderRouted();
    expect(target.querySelectorAll('.seq-card.at-focus').length).toBe(2);
    await navigate('/courses/c/edit/v/1/blocks/10/sequences/20'); await settle();
    expect(target.querySelectorAll('.seq-card.at-focus').length).toBe(0);   // 21 is outside: the block's shade
  });

  it('exactly one container is the focus at every depth', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq20] }), mkBlock(11)];
    await navigate('/courses/c/edit/v/1/blocks/10/sequences/20', { force: true });
    await renderRouted();
    expect(target.querySelectorAll('.focus').length).toBe(1);
    expect(target.querySelector('.seq-card.focus')).not.toBeNull();
    expect(target.querySelectorAll('.block-card.parent').length).toBe(1);
    await navigate('/courses/c/edit/v/1/blocks/10'); await settle();
    expect(target.querySelectorAll('.focus').length).toBe(1);
    expect(target.querySelector('.block-card.focus')).not.toBeNull();
    expect(target.querySelector('.block-card.parent')).toBeNull();
    await navigate('/courses/c/edit/v/1'); await settle();
    expect(target.querySelectorAll('.focus, .parent').length).toBe(0);
  });

  it('an h2 named Blocks (visually hidden) labels section.blocks, so block h3s keep their parent level', async () => {
    await render();
    const sec = target.querySelector<HTMLElement>('section.blocks')!;
    const h2 = document.getElementById(sec.getAttribute('aria-labelledby')!)!;
    expect(h2.tagName).toBe('H2');
    expect(h2.textContent).toBe('Blocks');
    expect(h2.classList.contains('sr-only')).toBe(true);
    expect(sec.firstElementChild).toBe(h2);
  });

  it('a stale sequence id falls back to its block: d1, the block is the one focus', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq20] })];
    await navigate('/courses/c/edit/v/1/blocks/10/sequences/999', { force: true });
    await renderRouted();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1/blocks/10');
    expect(depthOf()).toEqual(['d1']);
    expect(target.querySelectorAll('.focus').length).toBe(1);
    expect(target.querySelector('.block-card.focus')).not.toBeNull();
  });

  it('the Blocks card head and its fold are gone', async () => {
    await render();
    expect(target.querySelector('.blocks-card')).toBeNull();
    expect(target.querySelector('button[aria-label="Collapse blocks"]')).toBeNull();
    expect(target.querySelector('section.blocks .blocks-list')).not.toBeNull();
  });

  it('a stale block id falls back and the canvas returns to d0', async () => {
    await navigate('/courses/c/edit/v/1/blocks/999', { force: true });
    await renderRouted();
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    expect(depthOf()).toEqual(['d0']);
  });
});

describe('VersionEditPage — the page question (Polish 1 D38, R46–R48)', () => {
  beforeEach(() => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
  });
  const courseLink = () => target.querySelector<HTMLAnchorElement>('h1 a')!;
  const gearBtn = () => target.querySelector<HTMLButtonElement>('.editor-heading button[aria-label="Version settings"]')!;

  it('Enter on a block header with a draft elsewhere asks under the title; the page below freezes; Cancel returns to that header', async () => {
    await navigate('/courses/c/edit/v/1', { force: true });
    await renderRouted();
    await makeDirty();
    const header = target.querySelector<HTMLButtonElement>('#block-10-header')!;
    header.focus();
    header.click();                                    // keyboard activation: detail 0
    await settle();
    expect(pageRow()!.querySelector('.warning')!.textContent!.trim()).toBe('Discard unsaved changes and continue?');
    expect(pageBtn('confirm')!.textContent!.trim()).toBe('Discard');
    expect(document.activeElement).toBe(pageBtn('cancel'));
    expect(target.querySelector('section.blocks')!.hasAttribute('inert')).toBe(true);
    expect(target.querySelector('.state-actions')!.hasAttribute('inert')).toBe(true);
    expect(courseLink().closest('[inert]')).toBeNull();
    expect(gearBtn().getAttribute('aria-disabled')).toBe('true');
    expect(gearBtn().title).toBe('Answer the question first');
    gearBtn().click();
    await settle();
    expect(document.querySelector('section.modal-panel')).toBeNull();
    pageBtn('cancel')!.click();
    await settle();
    expect(pageRow()).toBeNull();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    expect(target.querySelector('section.blocks')!.hasAttribute('inert')).toBe(false);
    expect(gearBtn().getAttribute('aria-disabled')).toBeNull();
    expect(document.activeElement).toBe(header);
  });

  it('a mouse-style trigger (nothing focused): Cancel scrolls back to where it was and focuses the course link', async () => {
    await navigate('/courses/c/edit/v/1', { force: true });
    await renderRouted();
    await makeDirty();
    (document.activeElement as HTMLElement | null)?.blur();
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true });
    const scrollTo = vi.spyOn(window, 'scrollTo');
    void navigate('/courses/c/edit/v/1/blocks/10');
    await settle();
    pageBtn('cancel')!.click();
    await settle();
    expect(scrollTo).toHaveBeenCalledWith({ top: 240 });
    expect(document.activeElement).toBe(courseLink());
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  });

  it('Discard with focus left on <body>: one check focuses the course link, and only once', async () => {
    await navigate('/courses/c/edit/v/1', { force: true });
    await renderRouted();
    await makeDraft();
    (document.activeElement as HTMLElement | null)?.blur();
    const nav = navigate('/courses/c/edit/v/1?tab=x');
    await settle();
    pageBtn('confirm')!.click();
    await nav;
    await settle();
    await tick0();
    expect(currentRoute.search).toBe('?tab=x');
    expect(document.activeElement).toBe(courseLink());
    courseLink().blur();
    await navigate('/courses/c/edit/v/1?tab=y');
    await tick0();
    expect(document.activeElement).toBe(document.body);
  });

  it('a read-only Version settings + a navigation asks at the top of its body; Cancel → its ×', async () => {
    tree.version = mkVersion({ state: 'published' });
    await navigate('/courses/c/edit/v/1', { force: true });
    await renderRouted();
    await makeDirty();
    gearBtn().click();
    await settle();
    expect(modal()!.querySelector('footer.modal-foot')).toBeNull();
    const nav = navigate('/courses/c/edit/v/1/blocks/10');
    await settle();
    expect(pageRow()).toBeNull();
    expect(bodyAskBtn('cancel')).not.toBeNull();
    expect(modal()!.querySelector('.modal-body > .ask-slot .warning')!.textContent!.trim()).toBe('Discard unsaved changes and continue?');
    expect(document.activeElement).toBe(bodyAskBtn('cancel'));
    bodyAskBtn('cancel')!.click();
    await nav;
    await settle();
    expect(currentRoute.path).toBe('/courses/c/edit/v/1');
    expect(document.activeElement).toBe(xBtn());
  });
});

describe('VersionEditPage — the item window rebuild (overwrite protection P4)', () => {
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  const refusal = (no: number) => jres({ detail: 'Someone else changed this meanwhile.', error_code: 'changed_elsewhere', unit: 'item', by: 'Lars Holm', at, no }, 412);
  // A refused Save asks in the footer (owner, 2026-12-07).
  const ask = (cls: 'alt' | 'confirm' | 'cancel') =>
    document.querySelector<HTMLButtonElement>(`section.modal-panel footer.modal-foot .ask-slot .inline-confirm button.${cls}`);
  const topAsk = (cls: 'alt' | 'confirm' | 'cancel') =>
    document.querySelector<HTMLButtonElement>(`section.modal-panel .modal-body > .ask-slot .inline-confirm button.${cls}`);
  const area = () => modal()!.querySelector<HTMLTextAreaElement>('textarea')!;
  const save = () => [...modal()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!;
  const discard = () => [...modal()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Discard')!;
  const patches = () => fetchSpy.mock.calls.filter(([u, i]) => String(u) === '/api/items/30' && (i as RequestInit | undefined)?.method === 'PATCH');
  const patchBases = () => patches().map(([, i]) => new Headers((i as RequestInit).headers).get('X-Mathion-Base'));
  const treeGets = () => fetchSpy.mock.calls.filter(([u]) => String(u).endsWith('/admin-tree')).length;
  function typeArea(v: string) {
    area().value = v;
    area().dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }
  const setItem = (over: Partial<AdminTreeItem>) => {
    tree.blocks[0].sequences[0].items[0] = { ...tree.blocks[0].sequences[0].items[0], ...over };
  };
  // The first PATCH of item 30 is refused with number 8; later ones succeed and the served tree moves to `after`.
  function refuseOnce(after: Partial<AdminTreeItem> = { change: mark(9) }) {
    let n = 0;
    return (url: string, init?: RequestInit) => {
      if (url === '/api/items/30' && init?.method === 'PATCH') {
        if (n++ === 0) return refusal(8);
        setItem({ ...JSON.parse(String(init.body)), ...after });
        return jres({ ...tree.blocks[0].sequences[0].items[0] });
      }
      return undefined;
    };
  }
  beforeEach(() => {
    tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [mkItem(30, { change: mark(4) }), mkItem(31)], change: mark() }] })];
  });
  async function open(id = 30) {
    await navigate(ITEM(id), { force: true });
    await renderRouted();
    await settle();
  }

  it('Keep mine rebuilds the window (a new mount); the next save sends the new number and asks nothing', async () => {
    serve(refuseOnce());
    await open();
    const first = modal();
    typeArea('# Mine');
    save().click();
    await settle();
    ask('confirm')!.click();
    await settle();
    await settle();
    expect(patchBases()).toEqual(['4', '8']);
    expect(modal()).not.toBe(first);
    expect(first!.isConnected).toBe(false);
    expect(area().value).toBe('# Mine');
    typeArea('# Mine again');
    save().click();
    await settle();
    expect(patchBases()).toEqual(['4', '8', '9']);
    expect(ask('cancel')).toBeNull();
  });

  it('a rebuild load whose tree no longer has the open item, while a field is dirty: nothing is stored, the window and its text stay', async () => {
    let release!: () => void;
    const refuse = refuseOnce();
    serve((url, init) => {
      const r = refuse(url, init);
      if (r) return r;
      if (url.endsWith('/admin-tree') && patches().length >= 2) {
        return new Promise<Response>((done) => {
          release = () => {
            const gone = structuredClone(tree);
            gone.blocks[0].sequences[0].items = gone.blocks[0].sequences[0].items.filter((i) => i.id !== 30);
            void jres(gone).then(done);
          };
        });
      }
      return undefined;
    });
    await open();
    const win = modal();
    typeArea('# Mine');
    save().click();
    await settle();
    ask('confirm')!.click();
    await settle();
    typeArea('# Typed while it loads');
    release();
    await settle();
    await settle();
    expect(modal()).toBe(win);
    expect(area().value).toBe('# Typed while it loads');
    expect(target.querySelector('#item-30-open')).not.toBeNull();   // the stored tree still has it
  });

  it('Keep mine while a text is unsaved: discarding that text rebuilds the window, and the next write sends the new number', async () => {
    const APP = { id: 5, version_id: 1, filename: 'new.js', file_size: 3, mime_type: 'application/javascript', uploaded_at: '', uploaded_by: 1, is_referenced: false };
    tree.blocks[0].sequences[0].items[0] = mkItem(30, { type: 'interactive_app', content_md: null, change: mark(4) });
    const refuse = refuseOnce();
    serve((url, init) => (url === '/api/versions/1/assets' && init?.method === 'POST' ? jres(APP) : refuse(url, init)));
    await open();
    const first = modal();
    typeInto(titleField(), 'Unsaved title');
    const input = modal()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(["getElementById('app-root')"], 'new.js', { type: 'application/javascript' })], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20 && !topAsk('confirm'); i++) await settle();
    topAsk('confirm')!.click();   // the upload started in the body: the body-top row
    for (let i = 0; i < 20 && patches().length < 2; i++) await settle();
    await settle();
    expect(modal()).toBe(first);                     // the unsaved title holds the rebuild
    discard().click();
    await settle();
    await settle();
    expect(modal()).not.toBe(first);
    typeInto(titleField(), 'Now saved');
    save().click();
    await settle();
    expect(patchBases()).toEqual(['4', '8', '9']);
  });

  it('Keep mine on an app upload while the title is unsaved: the app row shows the new file at once; the title stays', async () => {
    const APP = { id: 5, version_id: 1, filename: 'new.js', file_size: 3, mime_type: 'application/javascript', uploaded_at: '', uploaded_by: 1, is_referenced: false };
    tree.blocks[0].sequences[0].items[0] = mkItem(30, { type: 'interactive_app', content_md: null, change: mark(4) });
    const refuse = refuseOnce();
    serve((url, init) => (url === '/api/versions/1/assets' && init?.method === 'POST' ? jres(APP) : refuse(url, init)));
    await open();
    const first = modal();
    typeInto(titleField(), 'Unsaved title');
    const input = modal()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(["getElementById('app-root')"], 'new.js', { type: 'application/javascript' })], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20 && !topAsk('confirm'); i++) await settle();
    topAsk('confirm')!.click();
    for (let i = 0; i < 20 && patches().length < 2; i++) await settle();
    await settle(); await settle();
    expect(modal()).toBe(first);                     // the unsaved title still holds the rebuild
    expect(modal()!.querySelector('.script-name')!.textContent!.trim()).toBe('new.js');
    expect(titleField().value).toBe('Unsaved title');
  });

  it('a refused app upload whose clean-up failed: Keep mine removes the left file before uploading again', async () => {
    const APP = { id: 5, version_id: 1, filename: 'new.js', file_size: 3, mime_type: 'application/javascript', uploaded_at: '', uploaded_by: 1, is_referenced: false };
    tree.blocks[0].sequences[0].items[0] = mkItem(30, { type: 'interactive_app', content_md: null, change: mark(4) });
    const refuse = refuseOnce();
    let deletes = 0;
    serve((url, init) => {
      if (url === '/api/versions/1/assets' && init?.method === 'POST') return jres(APP);
      if (url === '/api/assets/5' && init?.method === 'DELETE') return deletes++ === 0 ? jres({ detail: 'Server error' }, 500) : jres({});
      return refuse(url, init);
    });
    await open();
    const input = modal()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(["getElementById('app-root')"], 'new.js', { type: 'application/javascript' })], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 20 && !topAsk('confirm'); i++) await settle();
    topAsk('confirm')!.click();
    for (let i = 0; i < 20 && patches().length < 2; i++) await settle();
    const order = (fetchSpy.mock.calls as [string, RequestInit | undefined][])
      .filter(([u, i]) => (u === '/api/versions/1/assets' && i?.method === 'POST') || u === '/api/assets/5')
      .map(([, i]) => i!.method);
    expect(order).toEqual(['POST', 'DELETE', 'DELETE', 'POST']);
  });

  it('R53: while a refused save asks in the footer, Back is refused; focus goes to its Cancel', async () => {
    serve(refuseOnce());
    await open();
    typeArea('# Mine');
    save().click();
    await settle();
    expect(ask('cancel')).not.toBeNull();
    ask('alt')!.focus();
    history.back();
    await waitPop();
    expect(currentRoute.path).toBe(ITEM(30));
    expect(document.activeElement).toBe(ask('cancel'));
    expect(modal()!.querySelectorAll('.inline-confirm')).toHaveLength(1);
  });

  it('Keep mine on the quiz title rebuilds the window: a fresh GET of the questions', async () => {
    tree.blocks[0].sequences[0].items[0] = mkItem(30, { type: 'quiz', content_md: null, change: mark(4) });
    const refuse = refuseOnce();
    serve((url, init) => (url.endsWith('/items/30/questions') ? jres([]) : refuse(url, init)));
    await open();
    const qGets = () => fetchSpy.mock.calls.filter(([u, i]) => String(u).endsWith('/items/30/questions') && ((i as RequestInit | undefined)?.method ?? 'GET') === 'GET').length;
    expect(qGets()).toBe(1);
    modal()!.querySelector<HTMLButtonElement>('button[aria-label="Edit title"]')!.click();
    await settle();
    const field = modal()!.querySelector<HTMLInputElement>('input.title-input')!;
    typeInto(field, 'Mine');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    topAsk('confirm')!.click();   // a quiz has no footer: the body-top row
    await settle(); await settle();
    expect(patchBases()).toEqual(['4', '8']);
    expect(qGets()).toBe(2);
    expect(modal()!.querySelector('h2.item-name')!.textContent).toBe('Mine');
  });

  it('a Reload in the window whose tree load fails says so; the window and its text stay', async () => {
    const refuse = refuseOnce();
    serve((url, init) => {
      const r = refuse(url, init);
      if (r) return r;
      if (url.endsWith('/admin-tree') && patches().length >= 1) return jres({ detail: 'Boom' }, 500);
      return undefined;
    });
    await open();
    const first = modal();
    typeArea('# Mine');
    save().click();
    await settle();
    ask('alt')!.click();
    await settle(); await settle();
    expect(modal()).toBe(first);
    expect(area().value).toBe('# Mine');
    expect(msgs()).toContain('Could not load the latest version.');
  });

  it('a save into an item deleted meanwhile (404): today\'s message, the window stays; the tree loads once it closes', async () => {
    serve((url, init) => (url === '/api/items/30' && init?.method === 'PATCH' ? jres({ detail: 'Item not found' }, 404) : undefined));
    await open();
    typeArea('# Mine');
    save().click();
    await settle();
    expect(msgs()).toContain('Item not found');
    expect(modal()).not.toBeNull();
    const before = treeGets();
    discard().click();
    await settle();
    xBtn().click();
    await settle();
    await settle();
    expect(modal()).toBeNull();
    expect(treeGets()).toBe(before + 1);
  });

  it('the tree load after a 404 close that removes the focused arrow puts focus back on the page (Codex, Task 16)', async () => {
    let release: ((t: AdminTree) => void) | null = null;
    let holdTree = false;
    serve((url, init) => {
      if (url === '/api/items/30' && init?.method === 'PATCH') return jres({ detail: 'Item not found' }, 404);
      if (url.endsWith('/admin-tree') && holdTree) {
        holdTree = false;
        return new Promise<Response>((done) => { release = (t) => void jres(t).then(done); });
      }
      return undefined;
    });
    await open();
    typeArea('# Mine');
    save().click();
    await settle();
    holdTree = true;
    discard().click();
    await settle();
    xBtn().click();
    await settle(); await settle();
    expect(modal()).toBeNull();
    const arrow = target.querySelector<HTMLButtonElement>('button[aria-label="Move item up: Item 31"]')!;
    arrow.focus();
    expect(document.activeElement).toBe(arrow);
    // Item 30 is gone on the server: item 31 alone can move neither way.
    const t = structuredClone(tree);
    t.blocks[0].sequences[0].items = t.blocks[0].sequences[0].items.filter((i) => i.id !== 30);
    release!(t);
    await settle();
    await until(() => document.activeElement !== document.body);
    expect(target.querySelector('button[aria-label="Move item up: Item 31"]')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(target.contains(document.activeElement)).toBe(true);
  });
});

describe('VersionEditPage — Delete version and the confirm sentence (overwrite protection P4)', () => {
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  const twoMin = new Date(Date.now() - 2 * 60_000).toISOString();
  const LARS = (no: number, at: string | null = hourAgo) => mark(no, { by_id: 2, by: 'Lars Holm', at });
  const ME = (no: number) => mark(no, { by_id: 1, by: 'Me', at: new Date().toISOString() });
  const refusal = (unit: string, no: number) =>
    jres({ detail: 'Someone else changed this meanwhile.', error_code: 'changed_elsewhere', unit, by: 'Lars Holm', at: twoMin, no }, 412);
  const barBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.state-actions .inline-confirm button.${k}`)!;
  const barWarning = () => target.querySelector('.state-actions .inline-confirm .warning')!.textContent!.trim();
  const trigger = (action: string) => target.querySelector<HTMLButtonElement>(`.state-actions [data-action="version-${action}"]`);
  const treeWarning = () => target.querySelector('.tree-ask .inline-confirm .warning')!.textContent!.trim();
  const bases = (path: string, method: string) => fetchSpy.mock.calls
    .filter(([u, i]) => String(u) === path && (i as RequestInit | undefined)?.method === method)
    .map(([, i]) => new Headers((i as RequestInit).headers).get('X-Mathion-Base'));
  const treeGets = (vid = 1) => fetchSpy.mock.calls.filter(([u]) => String(u) === `/api/versions/${vid}/admin-tree`).length;
  const noQuestion = () => document.querySelector('[data-action="keep-mine"], [data-action="delete-anyway"]') === null;
  beforeEach(() => {
    session.user = {
      id: 1, email: 'me@example.org', full_name: 'Me', is_superuser: false, is_disabled: false,
      photo_url: null, has_course_admin: true, has_main_admin: true, has_run_teacher: false,
    };
  });
  afterEach(() => { session.user = null; });
  // The server's delete: the first `refused` answers are refusals naming 8, then `after`.
  function refuse(path: string, method: string, refused = 1, after: () => Promise<Response> = () => jres({})) {
    let n = 0;
    serve((url, init) => (url === path && init?.method === method ? (n++ < refused ? refusal('version', 8) : after()) : undefined));
  }

  describe('the confirm sentence', () => {
    it('Delete version ends with the last other writer of the version', async () => {
      tree.version = mkVersion({ tree_change: LARS(4) });
      await render();
      trigger('delete')!.click();
      await settle();
      expect(barWarning()).toBe('Delete version v1? This cannot be undone. Lars Holm changed it 1 hour ago.');
    });

    it('a version created or copied by someone else that nobody changed names them', async () => {
      tree.version = mkVersion({ tree_change: LARS(1) });
      await render();
      trigger('delete')!.click();
      await settle();
      expect(barWarning()).toContain('Lars Holm changed it 1 hour ago.');
    });

    it('no sentence when I changed it last, or when the time is unknown', async () => {
      tree.version = mkVersion({ tree_change: ME(4) });
      await render();
      trigger('delete')!.click();
      await settle();
      expect(barWarning()).toBe('Delete version v1? This cannot be undone.');
      barBtn('cancel').click();
      await settle();
      tree.version = mkVersion({ tree_change: LARS(4, null) });
      await loadAdminTree(1, { force: true });
      await settle();
      trigger('delete')!.click();
      await settle();
      expect(barWarning()).toBe('Delete version v1? This cannot be undone.');
    });
  });

  describe('Delete version refused', () => {
    it('Delete version: Cancel reloads the tree; Delete anyway sends the named number and leaves the version', async () => {
      tree.version = mkVersion({ tree_change: mark(4) });
      refuse('/api/versions/1', 'DELETE', 2);
      await render();
      trigger('delete')!.click();
      await settle();
      barBtn('confirm').click();
      await settle();
      expect(barWarning()).toBe('Lars Holm changed this version 2 minutes ago. Delete anyway?');
      const before = treeGets();
      barBtn('cancel').click();
      await settle(); await settle();
      expect(treeGets()).toBe(before + 1);
      trigger('delete')!.click();
      await settle();
      barBtn('confirm').click();
      await settle();
      expect(barBtn('confirm').textContent!.trim()).toBe('Delete anyway');
      barBtn('confirm').click();
      await settle(); await settle();
      expect(bases('/api/versions/1', 'DELETE')).toEqual(['4', '4', '8']);
      expect(currentRoute.path).toBe('/courses/c/edit');
    });

    for (const action of ['delete'] as const) {
      it('a version switch under "… Delete anyway?" moves no focus onto the new version\'s bar', async () => {
        tree.version = mkVersion({ tree_change: mark(4) });
        const other: AdminTree = { ...structuredClone(tree), version: mkVersion({ id: 2, label: 'Spring' }) };
        let n = 0;
        const path = '/api/versions/1';
        const method = 'DELETE';
        serve((url, init) => (url === '/api/versions/2/admin-tree' ? jres(structuredClone(other))
          : url === path && init?.method === method && n++ === 0 ? refusal('version', 8) : undefined));
        await navigate('/courses/c/edit/v/1', { force: true });
        await renderRouted();
        trigger(action)!.click();
        await settle();
        barBtn('confirm').click();
        await settle();
        expect(target.querySelector('.state-actions .inline-confirm')).not.toBeNull();
        const before = treeGets(1);
        await navigate('/courses/c/edit/v/2', { force: true });
        await settle(); await settle(); await settle();
        expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra · Spring');
        expect(treeGets(1)).toBe(before);
        expect(document.activeElement).not.toBe(trigger(action));
      });
    }

    it('a 403 "main admin only" on Delete anyway: today\'s message, and the tree reloads', async () => {
      tree.version = mkVersion({ tree_change: mark(4) });
      refuse('/api/versions/1', 'DELETE', 1, () => jres({ detail: MAIN_ADMIN_ONLY }, 403));
      await render();
      trigger('delete')!.click();
      await settle();
      barBtn('confirm').click();
      await settle();
      const before = treeGets();
      barBtn('confirm').click();
      await settle(); await settle();
      expect(msgs()).toContain(MAIN_ADMIN_ONLY);
      expect(treeGets()).toBe(before + 1);
      expect(target.querySelector('.state-actions .inline-confirm')).toBeNull();
    });

    it('a 409 on Delete anyway: today\'s message', async () => {
      tree.version = mkVersion({ tree_change: mark(4) });
      refuse('/api/versions/1', 'DELETE', 1, () => jres({ detail: 'Runs use this version, so it cannot be deleted.' }, 409));
      await render();
      trigger('delete')!.click();
      await settle();
      barBtn('confirm').click();
      await settle();
      barBtn('confirm').click();
      await settle(); await settle();
      expect(msgs()).toContain('Runs use this version, so it cannot be deleted.');
      expect(document.activeElement).toBe(trigger('delete'));
    });
  });

  describe('closing an item window after a quiz write', () => {
    const question = { id: 1, item_id: 30, text_md: 'Q1', text_html: '<p>Q1</p>', type: 'single_choice', order: 1,
      explanation_md: null, explanation_html: null, correct_numeric: null, precision: null, correct_text: null };
    let options: { id: number; question_id: number; text: string; text_html: string; is_correct: boolean; order: number }[];
    const item = (id: number) => tree.blocks[0].sequences[0].items.find((i) => i.id === id);
    // My own write: the item and the version move on, with me as the writer.
    function bump() {
      const it = item(30)!;
      it.change = ME(it.change.no + 1);
      tree.version.tree_change = ME(tree.version.tree_change.no + 1);
    }
    let holdTree: ((t: AdminTree) => void) | null = null;
    let holdNext = false;
    let refuseMark = 0;
    let holdMark: Promise<void> | null = null;
    function quiz(url: string, init?: RequestInit): Promise<Response> | undefined {
      const method = init?.method ?? 'GET';
      if (url === '/api/items/30/questions') return jres([question]);
      if (url === '/api/questions/1/options') return jres(structuredClone(options));
      let m: RegExpExecArray | null;
      if ((m = /^\/api\/options\/(\d+)$/.exec(url)) && method === 'PATCH') {
        if (refuseMark > 0) { refuseMark--; return refusal('item', 8); }
        if (holdMark) { const gate = holdMark; holdMark = null; return gate.then(() => quiz(url, init)!); }
        const body = JSON.parse(String(init!.body));
        for (const o of options) if (body.is_correct) o.is_correct = o.id === Number(m[1]);
        bump();
        return jres(options.find((o) => o.id === Number(m![1])));
      }
      if (url === '/api/items/30' && method === 'DELETE') {
        tree.blocks[0].sequences[0].items = tree.blocks[0].sequences[0].items.filter((i) => i.id !== 30);
        return jres({});
      }
      if (url === '/api/versions/1/admin-tree' && holdNext) {
        holdNext = false;
        return new Promise<Response>((done) => { holdTree = (t) => void jres(t).then(done); });
      }
      return undefined;
    }
    beforeEach(() => {
      options = [
        { id: 11, question_id: 1, text: 'A', text_html: 'A', is_correct: true, order: 1 },
        { id: 12, question_id: 1, text: 'B', text_html: 'B', is_correct: false, order: 2 },
      ];
      holdTree = null; holdNext = false; refuseMark = 0;
      tree.version = mkVersion({ tree_change: LARS(4) });
      tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1,
        items: [mkItem(30, { type: 'quiz', content_md: null, change: LARS(4) }), mkItem(31)], change: mark() }] })];
      serve(quiz);
    });
    async function open(id: number, first = true) {
      if (first) { await navigate(ITEM(id), { force: true }); await renderRouted(); }
      else pencil(id)!.click();
      await settle(); await settle();
    }
    const markAnswer = async (n: number) => {
      modal()!.querySelectorAll<HTMLButtonElement>('button.ans-mark')[n]!.click();
      await settle(); await settle();
    };
    async function close() { xBtn().click(); await waitPop(); }

    it('reloads the tree quietly; the row confirm then names nobody', async () => {
      await open(30);
      await markAnswer(1);
      const before = treeGets();
      let sawLoading = false;
      const stop = $effect.root(() => { $effect(() => { if (currentEditorVersion.loading) sawLoading = true; }); });
      await close();
      stop();
      expect(treeGets()).toBe(before + 1);
      expect(sawLoading).toBe(false);
      target.querySelector<HTMLButtonElement>('button[aria-label="Delete Item 30"]')!.click();
      await settle();
      expect(treeWarning()).toBe('Delete "Item 30"? This cannot be undone.');
    });

    it('a close reload that removes the focused arrow puts focus back on the page (Codex, Task 16)', async () => {
      await open(30);
      await markAnswer(1);
      holdNext = true;
      await close();
      const arrow = target.querySelector<HTMLButtonElement>('button[aria-label="Move item up: Item 31"]')!;
      arrow.focus();
      expect(document.activeElement).toBe(arrow);
      // Another admin deleted item 30 meanwhile: item 31 alone can move neither way.
      const t = structuredClone(tree);
      t.blocks[0].sequences[0].items = t.blocks[0].sequences[0].items.filter((i) => i.id !== 30);
      holdTree!(t);
      await settle();
      await until(() => document.activeElement !== document.body);
      expect(target.querySelector('button[aria-label="Move item up: Item 31"]')).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(target.contains(document.activeElement)).toBe(true);
    });

    it('a quiz write that lands after its window closed still reloads the tree', async () => {
      let release!: () => void;
      holdMark = new Promise<void>((r) => { release = r; });
      await open(30);
      modal()!.querySelectorAll<HTMLButtonElement>('button.ans-mark')[1]!.click();
      await settle();
      const before = treeGets();
      await close();
      expect(treeGets()).toBe(before);
      release();
      await settle(); await settle();
      expect(treeGets()).toBe(before + 1);
      target.querySelector<HTMLButtonElement>('button[aria-label="Delete Item 30"]')!.click();
      await settle();
      expect(treeWarning()).toBe('Delete "Item 30"? This cannot be undone.');
    });

    it('closing without a quiz write reloads nothing', async () => {
      await open(30);
      const before = treeGets();
      await close();
      expect(treeGets()).toBe(before);
    });

    it('after a quiz write, going straight to another version reloads nothing of the old one; the new tree shows', async () => {
      const other: AdminTree = { ...structuredClone(tree), version: mkVersion({ id: 2, label: 'Spring' }), blocks: [] };
      serve((url, init) => (url === '/api/versions/2/admin-tree' ? jres(structuredClone(other)) : quiz(url, init)));
      await open(30);
      await markAnswer(1);
      const before = treeGets(1);
      await navigate('/courses/c/edit/v/2', { force: true });
      await settle(); await settle(); await settle();
      expect(treeGets(1)).toBe(before);
      expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra · Spring');
    });

    it('a Keep mine rebuild loads the tree once, not twice', async () => {
      refuseMark = 1;
      await open(30);
      await markAnswer(1);
      const before = treeGets();
      modal()!.querySelector<HTMLButtonElement>('[data-action="keep-mine"]')!.click();
      await settle(); await settle(); await settle();
      expect(bases('/api/options/12', 'PATCH')).toEqual(['4', '8']);
      expect(treeGets()).toBe(before + 1);
    });

    it('a close reload answered late, after another item was opened and typed in: nothing stored; the next close reloads again', async () => {
      await open(30);
      await markAnswer(1);
      holdNext = true;
      await close();
      expect(holdTree).not.toBeNull();
      await open(31, false);
      const area = modal()!.querySelector<HTMLTextAreaElement>('textarea')!;
      area.value = '# Typed';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
      const win = modal();
      const gone = structuredClone(tree);
      gone.blocks[0].sequences[0].items = gone.blocks[0].sequences[0].items.filter((i) => i.id !== 31);
      holdTree!(gone);
      await settle(); await settle();
      expect(modal()).toBe(win);
      expect(modal()!.querySelector('textarea')!.value).toBe('# Typed');
      expect(pencil(31)).not.toBeNull();
      const before = treeGets();
      [...modal()!.querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Discard')!.click();
      await settle();
      await close();
      expect(treeGets()).toBe(before + 1);
    });

    it('a person alone never gets a question: write, close, write again, close; then a row delete and Delete version send the numbers on screen', async () => {
      await open(30);
      await markAnswer(1);
      await close();
      await open(30, false);
      await markAnswer(0);
      await close();
      expect(item(30)!.change.no).toBe(6);
      expect(noQuestion()).toBe(true);
      target.querySelector<HTMLButtonElement>('button[aria-label="Delete Item 30"]')!.click();
      await settle();
      expect(treeWarning()).toBe('Delete "Item 30"? This cannot be undone.');
      target.querySelector<HTMLButtonElement>('.tree-ask .inline-confirm button.confirm')!.click();
      await settle(); await settle();
      expect(bases('/api/items/30', 'DELETE')).toEqual(['6']);
      trigger('delete')!.click();
      await settle();
      expect(barWarning()).toBe('Delete version v1? This cannot be undone.');
      barBtn('confirm').click();
      await settle(); await settle();
      expect(bases('/api/versions/1', 'DELETE')).toEqual([String(currentEditorVersion.value!.version.tree_change.no)]);
      expect(bases('/api/versions/1', 'DELETE')).toEqual(['6']);
      expect(noQuestion()).toBe(true);
    });
  });
});

describe('VersionEditPage — coming back to the tab (overwrite protection P5)', () => {
  let hidden = false;
  const treeGets = () => fetchSpy.mock.calls.filter(([u]) => String(u) === '/api/versions/1/admin-tree').length;
  function show(vis: boolean) {
    hidden = !vis;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  async function back() { show(false); show(true); await settle(); await settle(); }
  const blockShown = (t: string) => [...target.querySelectorAll('.acc-row.block h3.hd')].some((e) => e.textContent!.includes(t));
  let holdNext = false;
  let failNext = false;
  let release: ((t: AdminTree) => void) | null = null;
  function tab(url: string): Promise<Response> | undefined {
    if (url !== '/api/versions/1/admin-tree') return undefined;
    if (failNext) { failNext = false; return jres({ detail: 'down' }, 503); }
    if (holdNext) {
      holdNext = false;
      return new Promise<Response>((done) => { release = (t) => void jres(t).then(done); });
    }
    return undefined;
  }
  beforeEach(() => {
    hidden = false; holdNext = false; failNext = false; release = null;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    vi.useFakeTimers({ toFake: ['Date'] });
    tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1,
      items: [mkItem(30), mkItem(31)], change: mark() }] })];
    serve(tab);
  });
  afterEach(() => {
    delete (document as unknown as Record<string, unknown>).visibilityState;
    vi.useRealTimers();
  });

  it('reloads the tree quietly when nothing is open: no Skeleton, the new tree shows', async () => {
    await renderRouted();
    const before = treeGets();
    tree.blocks[0].title = 'Renamed elsewhere';
    let sawLoading = false;
    const stop = $effect.root(() => { $effect(() => { if (currentEditorVersion.loading) sawLoading = true; }); });
    await back();
    stop();
    expect(treeGets()).toBe(before + 1);
    expect(sawLoading).toBe(false);
    expect(blockShown('Renamed elsewhere')).toBe(true);
  });

  it('going hidden reloads nothing', async () => {
    await renderRouted();
    const before = treeGets();
    show(false);
    await settle();
    expect(treeGets()).toBe(before);
  });

  it('not twice within 10 s; after 10 s it reloads again', async () => {
    await renderRouted();
    const before = treeGets();
    await back();
    vi.setSystemTime(Date.now() + 9_000);
    await back();
    expect(treeGets()).toBe(before + 1);
    vi.setSystemTime(Date.now() + 1_500);
    await back();
    expect(treeGets()).toBe(before + 2);
  });

  it('a failed quiet reload shows no banner, keeps the tree, and does not start the pause', async () => {
    await renderRouted();
    const before = treeGets();
    failNext = true;
    await back();
    expect(treeGets()).toBe(before + 1);
    expect(target.querySelector('.refresh-err')).toBeNull();
    expect(currentEditorVersion.error).toBeNull();
    expect(blockShown('Block 10')).toBe(true);
    expect(toasts.list).toEqual([]);
    await back();
    expect(treeGets()).toBe(before + 2);
  });

  it('not with an item window open', async () => {
    await navigate(ITEM(30), { force: true });
    await renderRouted();
    await settle();
    expect(modal()).not.toBeNull();
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before);
  });

  it('not with the settings dialog open', async () => {
    await renderRouted();
    target.querySelector<HTMLButtonElement>('.editor-heading button[aria-label="Version settings"]')!.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before);
  });

  it('not with an in-place question open', async () => {
    await navigate(SEQ, { force: true });
    await renderRouted();
    target.querySelector<HTMLButtonElement>('button[aria-label="Delete Item 30"]')!.click();
    await settle();
    expect(target.querySelector('.inline-confirm')).not.toBeNull();
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before);
  });

  it('not with a title being renamed, even unchanged', async () => {
    await navigate(SEQ, { force: true });
    await renderRouted();
    target.querySelector<HTMLButtonElement>('button[aria-label="Edit the sequence title"]')!.click();
    await settle();
    expect(target.querySelector('.acc-row.renaming')).not.toBeNull();
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before);
  });

  it('not with the add-block field open, even empty', async () => {
    await renderRouted();
    [...target.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add block'))!.click();
    await settle();
    expect(target.querySelector('input[aria-label="New block title"]')).not.toBeNull();
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before);
  });

  it('not while a request is running; once it ends, a return reloads', async () => {
    await renderRouted();
    let done!: (r: Response) => void;
    serve((url) => (url === '/api/slow' ? new Promise<Response>((r) => { done = r; }) : tab(url)));
    const slow = api.get('/api/slow');
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before);
    void jres({}).then(done);
    await slow;
    await back();
    expect(treeGets()).toBe(before + 1);
  });

  it('a first load that failed is tried again on return; the tree then shows', async () => {
    failNext = true;
    await renderRouted();
    expect(target.textContent).toContain("Couldn't load");
    await back();
    expect(blockShown('Block 10')).toBe(true);
  });

  it('any dialog or in-place question in the document holds it, even one outside the page', async () => {
    await renderRouted();
    const before = treeGets();
    for (const html of ['<div role="dialog"></div>', '<div class="inline-confirm"></div>']) {
      const el = document.createElement('div');
      el.innerHTML = html;
      document.body.appendChild(el);
      await back();
      expect(treeGets()).toBe(before);
      el.remove();
    }
    await back();
    expect(treeGets()).toBe(before + 1);
  });

  it('a request that starts while the reload is on its way: nothing stored, no pause; a later return reloads', async () => {
    await renderRouted();
    holdNext = true;
    const before = treeGets();
    await back();
    let done!: (r: Response) => void;
    serve((url) => (url === '/api/slow' ? new Promise<Response>((r) => { done = r; }) : tab(url)));
    const slow = api.get('/api/slow');
    const moved = structuredClone(tree);
    moved.blocks[0].title = 'Moved elsewhere';
    release!(moved);
    await settle(); await settle();
    expect(blockShown('Block 10')).toBe(true);
    void jres({}).then(done);
    await slow;
    await back();
    expect(treeGets()).toBe(before + 2);
  });

  it('focus already on <body> stays there: the reload moves nothing', async () => {
    await navigate(SEQ, { force: true });
    await renderRouted();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    tree.blocks[0].title = 'Renamed elsewhere';
    await back();
    expect(blockShown('Renamed elsewhere')).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it('a reload that removes the focused control puts focus back on the page, not <body>', async () => {
    await navigate(SEQ, { force: true });
    await renderRouted();
    pencil(30)!.focus();
    expect(document.activeElement).toBe(pencil(30));
    tree.blocks[0].sequences[0].items = [mkItem(31)];
    await back();
    // The focus net runs a macrotask after the tree is stored.
    await until(() => document.activeElement !== document.body);
    expect(pencil(30)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(target.contains(document.activeElement)).toBe(true);
  });

  it('with a window open, the focus net aims at the window, not the page behind it', async () => {
    await navigate(ITEM(30), { force: true });
    await renderRouted();
    await settle(); await settle();
    const panel = modal()!;
    const inner = document.createElement('button');
    panel.appendChild(inner);
    inner.focus();
    expect(document.activeElement).toBe(inner);
    await loadAdminTree(1, { force: true });
    inner.remove();   // as a re-render inside the window would
    await until(() => document.activeElement !== document.body);
    expect(document.activeElement).toBe(panel);
  });

  it('a move whose reload removes the arrows puts focus on the item\'s Open button (Task 17)', async () => {
    serve((url, init) => {
      // Another admin deleted item 31 meanwhile: after the move item 30 is alone.
      if (url === '/api/sequences/20/items/reorder' && init?.method === 'POST') { tree.blocks[0].sequences[0].items = [mkItem(30)]; return jres({}); }
      return undefined;
    });
    await navigate(SEQ, { force: true });
    await renderRouted();
    const arrow = target.querySelector<HTMLButtonElement>('button[aria-label="Move item down: Item 30"]')!;
    arrow.focus();
    arrow.click();
    await settle();
    await until(() => document.activeElement !== document.body && target.querySelector('button[aria-label="Move item down: Item 30"]') === null);
    expect(document.activeElement).toBe(document.getElementById('item-30-open'));
  });

  it('a reload answered after the person opened an item and typed: nothing stored, the window and text stay; a later return reloads', async () => {
    await renderRouted();
    holdNext = true;
    const before = treeGets();
    await back();
    expect(treeGets()).toBe(before + 1);
    await navigate(ITEM(30), { force: true });
    await settle(); await settle();
    typeInto(titleField(), 'Item 30 edited');
    await settle();
    const gone = structuredClone(tree);
    gone.blocks[0].sequences[0].items = [mkItem(31)];
    release!(gone);
    await settle(); await settle();
    expect(modal()).not.toBeNull();
    expect(titleField().value).toBe('Item 30 edited');
    expect(currentEditorVersion.value!.blocks[0].sequences[0].items.map((i) => i.id)).toEqual([30, 31]);
    typeInto(titleField(), 'Item 30');
    await settle();
    xBtn().click();
    await waitPop();
    expect(modal()).toBeNull();
    const now = treeGets();
    await back();
    expect(treeGets()).toBe(now + 1);
  });
});

describe('VersionEditPage — rights by block (block publishing)', () => {
  const reorders = () => fetchSpy.mock.calls
    .filter(([u, i]) => String(u) === '/api/versions/1/blocks/reorder' && (i as RequestInit)?.method === 'POST')
    .map(([, i]) => JSON.parse((i as RequestInit).body as string));
  const up = (id: number) => target.querySelector<HTMLButtonElement>(`[aria-label="Move block up: Block ${id}"]`);
  const down = (id: number) => target.querySelector<HTMLButtonElement>(`[aria-label="Move block down: Block ${id}"]`);

  it('arrows move unpublished blocks only and send only them', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11), mkBlock(12)];
    await render();
    expect(up(10)).toBeNull();
    expect(down(10)).toBeNull();
    expect(up(11)!.disabled).toBe(true);
    down(11)!.click();
    await settle();
    expect(reorders()).toEqual([{ order: [{ id: 12, order: 1 }, { id: 11, order: 2 }] }]);
    up(12)!.click();
    await settle();
    expect(reorders()[1]).toEqual({ order: [{ id: 12, order: 1 }, { id: 11, order: 2 }] });
  });

  it('a forced click on the up arrow under a published block sends nothing', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11), mkBlock(12)];
    await render();
    up(11)!.disabled = false;
    up(11)!.click();
    await settle();
    expect(reorders()).toEqual([]);
  });

  it('a quiz in an unpublished block of a published version offers Add question', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [mkItem(30, { type: 'quiz' })], change: mark() }] })];
    serve((url) => (url === '/api/items/30/questions' ? jres([]) : undefined));
    await navigate(SEQ, { force: true });
    await renderRouted();
    pencil(30)!.click();
    await settle();
    expect([...modal()!.querySelectorAll('button')].some((b) => b.textContent!.includes('Add question'))).toBe(true);
  });

  it('a draft version sends every block', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
    await render();
    down(10)!.click();
    await settle();
    expect(reorders()).toEqual([{ order: [{ id: 11, order: 1 }, { id: 10, order: 2 }] }]);
  });

  it('an item in an unpublished block of a published version can be deleted', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [mkItem(30), mkItem(31)], change: mark() }] })];
    await navigate(SEQ, { force: true });
    await renderRouted();
    pencil(30)!.click();
    await settle();
    expect(trashBtn().disabled).toBe(false);
    trashBtn().click();
    await settle();
    bodyAskBtn('confirm')!.click();
    await settle(); await settle();
    expect(fetchSpy.mock.calls.filter(([u, i]) => String(u) === '/api/items/30' && (i as RequestInit)?.method === 'DELETE')).toHaveLength(1);
  });

  it('an item in a published block cannot be deleted, and says why', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB, sequences: [{ id: 20, block_id: 10, title: 'Seq 20', slug: 's20', order: 1, items: [mkItem(30)], change: mark() }] })];
    await navigate(SEQ, { force: true });
    await renderRouted();
    pencil(30)!.click();
    await settle();
    expect(trashBtn().disabled).toBe(true);
    expect(trashBtn().title).toBe('This block is published: it can only be corrected, not restructured.');
  });
});

describe('VersionEditPage — publishing a block (block publishing)', () => {
  const twoMin = new Date(Date.now() - 2 * 60_000).toISOString();
  const strip = (id: number) => target.querySelector(`#block-${id}-header`)!.closest('.block-card')!;
  const pubBtn = (id: number) => strip(id).querySelector<HTMLButtonElement>('[data-action="block-publish"]');
  const unpubBtn = (id: number) => strip(id).querySelector<HTMLButtonElement>('[data-action="block-unpublish"]');
  const qBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.block-card .inline-confirm button.${k}`)!;
  const treeGets = (vid = 1) => fetchSpy.mock.calls.filter(([u]) => String(u) === `/api/versions/${vid}/admin-tree`).length;

  it('the next block offers Publish block N, the last published Unpublish, on the header row (Task 15)', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11, { published_at: PUB }), mkBlock(12), mkBlock(13)];
    await render();
    expect([10, 11, 12, 13].map((id) => [pubBtn(id)?.getAttribute('aria-label') ?? null, unpubBtn(id) !== null])).toEqual([
      [null, false], [null, true], ['Publish block 3', false], [null, false],
    ]);
    const row = strip(12).querySelector('.acc-row')!;
    expect(row.querySelector('#block-12-header .pub-pill')!.textContent!.trim()).toBe('Draft');
    expect(pubBtn(12)!.nextElementSibling!.getAttribute('data-glyph')).toBe('up');
    expect(strip(12).querySelector('.pub-strip')).toBeNull();
  });

  it('Publish block N publishes it, sends the first block\'s settings number and reloads the tree', async () => {
    tree.version = mkVersion({ change: mark(2) });
    tree.blocks = [mkBlock(10, { tree_change: mark(4) }), mkBlock(11)];
    await render();
    const before = treeGets();
    pubBtn(10)!.click();
    await settle();
    expect(target.querySelector('.block-card .inline-confirm .warning')!.textContent!.trim()).toContain('This version can then be chosen for new runs.');
    qBtn('confirm').click();
    await settle(); await settle();
    const sent = fetchSpy.mock.calls.find(([u, i]) => String(u) === '/api/blocks/10/publish' && (i as RequestInit).method === 'POST')!;
    const h = new Headers((sent[1] as RequestInit).headers);
    expect([h.get('X-Mathion-Base'), h.get('X-Mathion-Settings-Base')]).toEqual(['4', '2']);
    expect(treeGets()).toBe(before + 1);
  });

  it('a co-admin: Publish live, Unpublish greyed with the main-admin tip', async () => {
    tree.course.is_main_admin = false;
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11)];
    await render();
    expect([pubBtn(11)!.disabled, unpubBtn(10)!.disabled, unpubBtn(10)!.title]).toEqual([false, true, 'Only the main admin can do this']);
  });

  it('with a block open, the other rows show their state without buttons', async () => {
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11)];
    await navigate('/courses/c/edit/v/1/blocks/10', { force: true });
    await renderRouted();
    expect([unpubBtn(10) !== null, pubBtn(11), strip(11).querySelector('.pub-pill')!.textContent!.trim()]).toEqual([true, null, 'Draft']);
    await navigate('/courses/c/edit/v/1', { force: true });
    await settle();
    expect(pubBtn(11)).not.toBeNull();
  });

  it('Publish is greyed while the block creates a sequence', async () => {
    tree.blocks = [mkBlock(10)];
    serve((url, init) => (url === '/api/blocks/10/sequences' && init?.method === 'POST' ? new Promise<Response>(() => {}) : undefined));
    await navigate('/courses/c/edit/v/1/blocks/10', { force: true });
    await renderRouted();
    expect(pubBtn(10)!.disabled).toBe(false);
    [...target.querySelectorAll<HTMLButtonElement>('button.add-line')].find((b) => b.textContent!.includes('Add sequence'))!.click();
    await settle();
    const t = target.querySelector<HTMLInputElement>('input[aria-label="New sequence title"]')!;
    t.value = 'Basics';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    t.form!.requestSubmit();
    await settle();
    expect(pubBtn(10)!.disabled).toBe(true);
  });

  it('a version switch under "Publish anyway?" moves no focus onto the new version', async () => {
    const other: AdminTree = { ...structuredClone(tree), version: mkVersion({ id: 2, label: 'Spring' }) };
    serve((url, init) => (url === '/api/versions/2/admin-tree' ? jres(structuredClone(other))
      : url === '/api/blocks/10/publish' && init?.method === 'POST'
        ? jres({ detail: 'Someone else changed this meanwhile.', error_code: 'changed_elsewhere', unit: 'block', by: 'Lars Holm', at: twoMin, no: 8 }, 412)
        : undefined));
    await navigate('/courses/c/edit/v/1', { force: true });
    await renderRouted();
    pubBtn(10)!.click();
    await settle();
    qBtn('confirm').click();
    await settle();
    expect(target.querySelector('.block-card .inline-confirm .warning')!.textContent).toContain('Publish anyway?');
    const before = treeGets(1);
    await navigate('/courses/c/edit/v/2', { force: true });
    await settle(); await settle(); await settle();
    expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra · Spring');
    expect(target.querySelector('.block-card .inline-confirm')).toBeNull();
    expect(treeGets(1)).toBe(before);
    expect(document.activeElement).toBe(document.body);   // nothing moves it
  });
});

describe('VersionEditPage — the heading counts published blocks (block publishing)', () => {
  it('a version with some blocks published reads "2 of 3 blocks published"', async () => {
    tree.version = mkVersion({ state: 'published' });
    tree.blocks = [mkBlock(10, { published_at: PUB }), mkBlock(11, { published_at: PUB }), mkBlock(12)];
    await render();
    expect(target.querySelector('.editor-heading .vbadge')!.textContent).toBe('2 of 3 blocks published');
  });
});

describe('VersionEditPage — focus stays on a moved row (Task 17)', () => {
  // Applies a reorder body to a list, as the server would.
  const reorder = <T extends { id: number; order: number }>(list: T[], init?: RequestInit) => {
    const at = new Map((JSON.parse(init!.body as string).order as { id: number; order: number }[]).map((o) => [o.id, o.order]));
    for (const x of list) x.order = at.get(x.id) ?? x.order;
    list.sort((a, b) => a.order - b.order);
  };
  const seq = (id: number, order: number, items = [mkItem(30)]) =>
    ({ id, block_id: 10, title: `Seq ${id}`, slug: `s${id}`, order, items, change: mark() });
  const byId = (id: string) => document.getElementById(id);
  // Press an arrow by keyboard; the blur stands for Chrome dropping focus when the keyed move re-inserts the row.
  const press = (el: HTMLElement | null) => { el!.focus(); el!.click(); el!.blur(); };

  it('a block moved down keeps focus on its down arrow', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11), mkBlock(12)];
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (reorder(tree.blocks, init), jres({})) : undefined));
    await render();
    press(byId('block-10-header-down'));
    await until(() => document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('block-10-header-down'));
  });

  it('a block moved to the end of the list: focus on its other arrow', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11), mkBlock(12)];
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (reorder(tree.blocks, init), jres({})) : undefined));
    await render();
    press(byId('block-11-header-down'));
    await until(() => document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('block-11-header-up'));
  });

  it('focus still on a pressed arrow that can no longer move goes to the other arrow', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (reorder(tree.blocks, init), jres({})) : undefined));
    await render();
    const down = byId('block-10-header-down')!;
    down.focus();
    down.click();
    await until(() => document.activeElement !== down);
    expect(document.activeElement).toBe(byId('block-10-header-up'));
  });

  it('focus the person moved elsewhere during the move stays there', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11), mkBlock(12)];
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (reorder(tree.blocks, init), jres({})) : undefined));
    await render();
    const down = byId('block-10-header-down')!;
    down.focus();
    down.click();
    const other = byId('block-12-header-up')!;
    other.focus();
    await settle(); await settle(); await settle();
    expect(document.activeElement).toBe(other);
  });

  it('a block move whose reload removes its arrows puts focus on the block header', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11)];
    // Another admin deleted block 11 meanwhile: after the move block 10 is alone.
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (tree.blocks = [mkBlock(10)], jres({})) : undefined));
    await render();
    const down = byId('block-10-header-down')!;
    down.focus();
    down.click();
    await until(() => byId('block-10-header-down') === null && document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('block-10-header'));
  });

  it('a sequence move whose reload removes its arrows puts focus on the sequence header', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq(20, 1), seq(21, 2, [mkItem(31)])] })];
    serve((url, init) => (url === '/api/blocks/10/sequences/reorder' && init?.method === 'POST' ? (tree.blocks[0].sequences = [seq(20, 1)], jres({})) : undefined));
    await navigate(SEQ, { force: true });
    await renderRouted();
    const down = byId('seq-20-header-down')!;
    down.focus();
    down.click();
    await until(() => byId('seq-20-header-down') === null && document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('seq-20-header'));
  });

  it('focus moved to a row the move shifts, then dropped by the browser, returns to that row (Codex, Task 17)', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11), mkBlock(12)];
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (reorder(tree.blocks, init), jres({})) : undefined));
    await render();
    const up = byId('block-11-header-up')!;
    up.focus();
    up.click();
    const chosen = byId('block-10-header-down')!;
    chosen.focus();
    chosen.blur();   // Chrome drops it when the keyed move re-inserts block 10
    await settle(); await settle(); await settle();
    expect(document.activeElement).toBe(byId('block-10-header-down'));
  });

  it('a click that never focused the arrow (Safari mouse) leaves focus on the page', async () => {
    tree.blocks = [mkBlock(10), mkBlock(11), mkBlock(12)];
    serve((url, init) => (url === '/api/versions/1/blocks/reorder' && init?.method === 'POST' ? (reorder(tree.blocks, init), jres({})) : undefined));
    await render();
    (document.activeElement as HTMLElement | null)?.blur();
    byId('block-10-header-down')!.click();
    await settle(); await settle(); await settle();
    expect(tree.blocks.map((b) => b.id)).toEqual([11, 10, 12]);
    expect(document.activeElement).toBe(document.body);
  });

  it('a sequence moved to the end of the list: focus on its other arrow', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq(20, 1), seq(21, 2, [mkItem(31)])] })];
    serve((url, init) => (url === '/api/blocks/10/sequences/reorder' && init?.method === 'POST' ? (reorder(tree.blocks[0].sequences, init), jres({})) : undefined));
    await navigate(SEQ, { force: true });
    await renderRouted();
    press(byId('seq-20-header-down'));
    await until(() => document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('seq-20-header-up'));
  });

  it('an item moved down keeps focus on its down arrow; at the end, on its up arrow', async () => {
    tree.blocks = [mkBlock(10, { sequences: [seq(20, 1, [mkItem(30), mkItem(31), mkItem(32)])] })];
    serve((url, init) => (url === '/api/sequences/20/items/reorder' && init?.method === 'POST' ? (reorder(tree.blocks[0].sequences[0].items, init), jres({})) : undefined));
    await navigate(SEQ, { force: true });
    await renderRouted();
    press(byId('item-30-down'));
    await until(() => document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('item-30-down'));
    press(byId('item-30-down'));
    await until(() => document.activeElement !== document.body);
    expect(document.activeElement).toBe(byId('item-30-up'));
  });
});
