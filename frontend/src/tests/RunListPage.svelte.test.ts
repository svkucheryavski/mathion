import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import RunListPage from '../pages/runs/RunListPage.svelte';
import * as routerModule from '../lib/router.svelte';
import { expectRoutesInApp } from './support/routeClickProbe';
import { currentRoute, __resetGuardsForTests } from '../lib/router.svelte';
import { session } from '../stores/session.svelte';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import { settle } from './support/settle';
import { NOT_MAIN } from './support/notMain';

const fetchSpy = vi.fn();

beforeEach(() => {
  clearToasts();
  fetchSpy.mockReset();
  globalThis.fetch = fetchSpy as typeof globalThis.fetch;
  document.body.innerHTML = '';
  __resetGuardsForTests();
  history.replaceState(null, '', '/teaching/algebra');
  currentRoute.path = '/teaching/algebra';
  currentRoute.search = '';
  currentRoute.hash = '';
});

function ok(body: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}

const adminCourse = { id: 1, slug: 'algebra', name: 'Algebra', description: '', is_admin: true, is_main_admin: true };
const draftRun = { id: 10, course_id: 1, version_id: 99, title: 'Spring 2026', start_date: '2026-06-01', end_date: '2026-06-30', is_published: false, groups_enabled: false };
const pubRun = { id: 11, course_id: 1, version_id: 98, title: 'Fall 2026', start_date: '2026-09-01', end_date: '2026-12-15', is_published: true, groups_enabled: true };
const v99 = { id: 99, course_id: 1, state: 'published', label: 'Autumn', created_at: '2026-01-01', published_at: '2026-01-02', is_disabled: false, block_count: 2, published_block_count: 2 };
const v98 = { id: 98, course_id: 1, state: 'published', label: '', created_at: '2025-01-01', published_at: '2025-01-02', is_disabled: false, block_count: 2, published_block_count: 2 };
const NEW_RUN_REASON = 'Publish the first block of a course version before creating a run.';
// The server's run-versions: enabled, not archived, with a published block.
const runVersionsOf = (vs: unknown[]) => (vs as { published_at: string | null; is_disabled: boolean }[]).filter((v) => v.published_at !== null && !v.is_disabled);

function adminFetch(runs: unknown[], versions: unknown[] = [v99, v98], extra?: (url: string, init?: RequestInit) => Promise<Response> | null) {
  fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
    const hit = extra?.(url, init);
    if (hit) return hit;
    if (url.includes('/courses/by-slug/')) return ok(adminCourse);
    if (url.endsWith('/runs')) return ok(runs);
    if (url.endsWith('/run-versions')) return ok(runVersionsOf(versions));
    if (url.includes('/versions')) return ok(versions);
    return Promise.reject(new Error('unexpected ' + url));
  });
}
function err(status: number, detail: string) {
  return Promise.resolve({
    ok: false, status,
    json: () => Promise.resolve({ detail }),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}
function open() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const cmp = mount(RunListPage, { target, props: { courseSlug: 'algebra' } });
  return { target, cmp };
}
const trash = (t: HTMLElement) => Array.from(t.querySelectorAll('button[data-action="delete-run"]')) as HTMLButtonElement[];

describe('RunListPage', () => {
  it('renders empty state with Create-the-first-run CTA when no runs', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ok({ id: 1, slug: 'algebra', name: 'Algebra', description: '', is_admin: true, is_main_admin: true });
      if (url.includes('/runs')) return ok([]);
      if (url.endsWith('/run-versions')) return ok([]);
      if (url.includes('/versions')) return ok([]);
      return Promise.reject(new Error('unexpected ' + url));
    });

    const target = document.createElement('div');
    document.body.appendChild(target);
    const cmp = mount(RunListPage, { target, props: { courseSlug: 'algebra' } });
    await settle();

    expect(target.textContent).toContain('No runs yet');
    expect(target.textContent).toContain('Create the first run');
    unmount(cmp);
  });

  it('admin: breadcrumb, h1 "Runs" with a count, rows in backend order, no ✎ and no Open (D4, R6)', async () => {
    adminFetch([draftRun, pubRun]);
    const { target, cmp } = open();
    await settle();
    const nav = target.querySelector('nav[aria-label="Breadcrumb"]') as HTMLElement;
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('Algebra');
    expect(target.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Runs 2');
    expect(Array.from(target.querySelectorAll('thead th')).map((th) => th.textContent?.trim()))
      .toEqual(['Title', 'Status', 'Version', 'Start', 'End', 'Actions']);
    // The actions header is visually hidden text, as on the tabs, not an aria-label.
    const actionsTh = target.querySelectorAll('thead th')[5]!;
    expect(actionsTh.hasAttribute('aria-label')).toBe(false);
    expect(actionsTh.querySelector('span.vh')?.textContent).toBe('Actions');
    const rows = target.querySelectorAll('tbody tr');
    expect(rows[0]!.querySelector('a')?.getAttribute('href')).toBe('/teaching/algebra/runs/10');
    expect(rows[0]!.textContent).toContain('Spring 2026');
    expect(rows[1]!.textContent).toContain('Fall 2026');
    expect(target.querySelector('button[data-glyph="pencil"]')).toBeNull();
    expect(Array.from(target.querySelectorAll('a')).some((a) => a.textContent?.trim() === 'Open')).toBe(false);
    unmount(cmp);
  });

  it('Version column: "Label · v. N", or "v. N" alone for an empty label (R3)', async () => {
    adminFetch([draftRun, pubRun]);
    const { target, cmp } = open();
    await settle();
    const versionCells = Array.from(target.querySelectorAll('tbody tr')).map((tr) => tr.querySelectorAll('td')[2]!.textContent?.trim());
    expect(versionCells).toEqual(['Autumn · v. 99', 'v. 98']);
    expect(target.querySelector('tbody tr td:nth-child(3) .ver-id')?.textContent).toBe('v. 99');
    unmount(cmp);
  });

  it('🗑 on every row: enabled for a draft, disabled with its reason otherwise, named by the run', async () => {
    adminFetch([draftRun, pubRun]);
    const { target, cmp } = open();
    await settle();
    const [d, p] = trash(target);
    expect(d!.disabled).toBe(false);
    expect(d!.getAttribute('aria-label')).toBe('Delete run Spring 2026');
    expect(d!.getAttribute('title')).toBe('Delete');
    expect(p!.disabled).toBe(true);
    expect(p!.getAttribute('title')).toBe('Only a draft run can be deleted');
    expect(p!.getAttribute('aria-label')).toBe('Delete run Fall 2026');
    unmount(cmp);
  });

  it('🗑 → confirm takes focus on Cancel; Cancel returns focus to the 🗑', async () => {
    adminFetch([draftRun, pubRun]);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel');
    (document.activeElement as HTMLButtonElement).click();
    await settle();
    expect(document.activeElement).toBe(trash(target)[0]);
    unmount(cmp);
  });

  it('deleting the only draft run moves focus to + New run (Review Focus 3)', async () => {
    adminFetch([draftRun], [v99], (url, init) =>
      init?.method === 'DELETE' && url.endsWith('/api/runs/10')
        ? Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve(null), headers: new Headers() } as unknown as Response)
        : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    expect(target.querySelector('.inline-confirm[role="group"]')?.getAttribute('aria-label')).toBe('Delete run Spring 2026?');
    expect(target.querySelector('.inline-confirm .warning')?.textContent).toBe("Also deletes students' progress in this run.");
    (Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement).click();
    await settle();
    await settle();
    expect(target.querySelector('tbody')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('button[data-action="new-run"]'));
    unmount(cmp);
  });

  it('a double click on Confirm Delete sends one request', async () => {
    let release!: (r: Response) => void;
    let deletes = 0;
    adminFetch([draftRun, pubRun], [v99, v98], (_url, init) => {
      if (init?.method !== 'DELETE') return null;
      deletes++;
      return new Promise<Response>((r) => { release = r; });
    });
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    const del = Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement;
    del.click();
    del.click();
    await settle();
    expect(deletes).toBe(1);
    release({ ok: true, status: 204, json: () => Promise.resolve(null), headers: new Headers() } as unknown as Response);
    await settle();
    await settle();
    expect(deletes).toBe(1);
    unmount(cmp);
  });

  it('a failed delete returns focus to the 🗑', async () => {
    adminFetch([draftRun, pubRun], [v99, v98], (_url, init) =>
      init?.method === 'DELETE' ? err(409, 'Clear roster first') : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    (Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement).click();
    await settle();
    await settle();
    expect(document.activeElement).toBe(trash(target)[0]);
    unmount(cmp);
  });

  for (const outcome of ['succeeds', 'fails'] as const) {
    it(`a delete that ${outcome} after focus moved elsewhere leaves focus there`, async () => {
      let release!: (r: Response) => void;
      adminFetch([draftRun, pubRun], [v99, v98], (_url, init) =>
        init?.method === 'DELETE' ? new Promise<Response>((r) => { release = r; }) : null);
      const { target, cmp } = open();
      await settle();
      trash(target)[0]!.click();
      await settle();
      (Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement).click();
      await settle();
      const other = document.createElement('input');
      document.body.appendChild(other);
      other.focus();
      release(outcome === 'succeeds'
        ? { ok: true, status: 204, json: () => Promise.resolve(null), headers: new Headers() } as unknown as Response
        : await err(409, 'Clear roster first'));
      await settle();
      await settle();
      expect(document.activeElement).toBe(other);
      unmount(cmp);
    });
  }

  it('the confirm is busy while its DELETE runs: Cancel waits, so no second DELETE can start', async () => {
    let release!: (r: Response) => void;
    let deletes = 0;
    adminFetch([draftRun, pubRun], [v99, v98], (_url, init) => {
      if (init?.method !== 'DELETE') return null;
      deletes++;
      return new Promise<Response>((r) => { release = r; });
    });
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    const del = Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement;
    del.click();
    await settle();
    expect(del.getAttribute('aria-busy')).toBe('true');
    const cancel = target.querySelector('.inline-confirm button.cancel') as HTMLButtonElement;
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    cancel.click();
    await settle();
    expect(target.querySelector('.inline-confirm')).not.toBeNull();
    release({ ok: true, status: 204, json: () => Promise.resolve(null), headers: new Headers() } as unknown as Response);
    await settle();
    await settle();
    expect(deletes).toBe(1);
    unmount(cmp);
  });

  it('while one DELETE runs, the other rows\' 🗑 wait', async () => {
    let release!: (r: Response) => void;
    adminFetch([draftRun, { ...draftRun, id: 12, title: 'Summer 2026' }], [v99], (_url, init) =>
      init?.method === 'DELETE' ? new Promise<Response>((r) => { release = r; }) : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    (Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement).click();
    await settle();
    const other = target.querySelector('button[aria-label="Delete run Summer 2026"]') as HTMLButtonElement;
    expect(other.getAttribute('aria-disabled')).toBe('true');
    expect(other.title).toBe('Wait for the request to finish');
    other.click();
    await settle();
    expect(target.querySelectorAll('.inline-confirm')).toHaveLength(1);
    expect(target.querySelector('.inline-confirm')!.getAttribute('aria-label')).toBe('Delete run Spring 2026?');
    release({ ok: true, status: 204, json: () => Promise.resolve(null), headers: new Headers() } as unknown as Response);
    await settle();
    await settle();
    expect(other.getAttribute('aria-disabled')).toBeNull();
    expect(other.title).toBe('Delete');
    unmount(cmp);
  });

  it('the 🗑 that takes focus after a delete is no longer waiting', async () => {
    const seen: (string | null)[][] = [];
    // The confirm replaces its row's 🗑, so listen on the document.
    const onFocus = (e: FocusEvent) => {
      const b = e.target as HTMLElement;
      if (b.dataset?.action === 'delete-run') seen.push([b.getAttribute('aria-label'), b.getAttribute('aria-disabled'), b.title]);
    };
    document.addEventListener('focusin', onFocus);
    let fail = false;
    adminFetch([draftRun, { ...draftRun, id: 12, title: 'Summer 2026' }], [v99], (_url, init) =>
      init?.method === 'DELETE'
        ? (fail ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve(null), headers: new Headers() } as unknown as Response))
        : null);
    const { target, cmp } = open();
    await settle();
    const ask = async (b: HTMLButtonElement) => {
      b.click();
      await settle();
      (Array.from(target.querySelectorAll('button')).find((x) => x.textContent?.trim() === 'Delete') as HTMLButtonElement).click();
      await settle();
      await settle();
    };
    // Success: focus moves to the next row's 🗑.
    await ask(target.querySelector('button[aria-label="Delete run Spring 2026"]') as HTMLButtonElement);
    // Failure: focus returns to the row's own 🗑.
    fail = true;
    await ask(target.querySelector('button[aria-label="Delete run Summer 2026"]') as HTMLButtonElement);
    document.removeEventListener('focusin', onFocus);
    expect(seen).toEqual([['Delete run Summer 2026', null, 'Delete'], ['Delete run Summer 2026', null, 'Delete']]);
    unmount(cmp);
  });

  it('an offline delete toasts OFFLINE_MESSAGE', async () => {
    adminFetch([draftRun, pubRun], [v99, v98], (_url, init) =>
      init?.method === 'DELETE' ? Promise.reject(new TypeError('Failed to fetch')) : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    await settle();
    (Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete') as HTMLButtonElement).click();
    await settle();
    await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toContainEqual(['Could not reach server. Check your connection.', 'error']);
    expect(document.activeElement).toBe(trash(target)[0]);
    unmount(cmp);
  });

  it('+ New run is a 28px primary icon button titled "New run"', async () => {
    adminFetch([]);
    const { target, cmp } = open();
    await settle();
    const btn = target.querySelector('button[data-action="new-run"]') as HTMLButtonElement;
    expect(btn.getAttribute('data-glyph')).toBe('plus');
    expect(btn.classList.contains('primary')).toBe(true);
    expect(btn.classList.contains('md')).toBe(true);
    expect(btn.getAttribute('aria-label')).toBe('New run');
    expect(btn.getAttribute('title')).toBe('New run');
    unmount(cmp);
  });

  it.each(NOT_MAIN)('C6: the run title, the teacher row and the error page link route in-app; a ⌘-click is left to the browser (%s)', async (_who, flags) => {
    const at = (p: string) => {
      history.replaceState(null, '', p);
      Object.assign(routerModule.currentRoute, { path: p, search: '', hash: '' });
    };
    at('/teaching/algebra');
    adminFetch([draftRun, pubRun]);
    let { target, cmp } = open();
    await settle();
    await expectRoutesInApp(target.querySelector('tbody tr a')!, '/teaching/algebra/runs/10');
    unmount(cmp);

    at('/teaching/algebra');
    session.user = {
      id: 5, email: 't@x', full_name: 'T', is_superuser: false, is_disabled: false, photo: null,
      has_course_admin: false, has_main_admin: false, has_run_teacher: true,
    };
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ok({ ...adminCourse, ...flags });
      if (url.endsWith('/api/teaching/runs')) return ok([
        { run: { ...pubRun, created_at: '2026-01-01T00:00:00Z', updated_at: null }, course_id: 1, course_name: 'Algebra', course_slug: 'algebra', student_count: 7 },
      ]);
      return Promise.reject(new Error('unexpected ' + url));
    });
    ({ target, cmp } = open());
    await settle();
    await expectRoutesInApp(target.querySelector('tbody tr a')!, `/teaching/algebra/runs/${pubRun.id}`);
    unmount(cmp);

    at('/teaching/algebra');
    fetchSpy.mockImplementation((url: string) =>
      url.includes('/courses/by-slug/') ? err(404, 'Not found') : Promise.reject(new Error('unexpected ' + url)));
    ({ target, cmp } = open());
    await settle();
    await expectRoutesInApp(target.querySelector('.error-state.page a')!, '/teaching');
    unmount(cmp);
  });

  it.each(NOT_MAIN)('not the main admin: a read-only list of their runs of this course; no + and no 🗑 (R5) (%s)', async (_who, flags) => {
    session.user = {
      id: 5, email: 't@x', full_name: 'T', is_superuser: false, is_disabled: false, photo: null,
      has_course_admin: false, has_main_admin: false, has_run_teacher: true,
    };
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ok({ ...adminCourse, ...flags });
      if (url.endsWith('/api/teaching/runs')) return ok([
        { run: { ...pubRun, created_at: '2026-01-01T00:00:00Z', updated_at: null }, course_id: 1, course_name: 'Algebra', course_slug: 'algebra', student_count: 7 },
        { run: { ...draftRun, id: 77, course_id: 2, title: 'Other course', created_at: '2026-01-01T00:00:00Z', updated_at: null }, course_id: 2, course_name: 'Geo', course_slug: 'geo', student_count: 1 },
      ]);
      return Promise.reject(new Error('unexpected ' + url));
    });
    const { target, cmp } = open();
    await settle();
    expect(Array.from(target.querySelectorAll('thead th')).map((th) => th.textContent?.trim()))
      .toEqual(['Title', 'Status', 'Students', 'Start', 'End']);
    const rows = target.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain('Fall 2026');
    expect(rows[0]!.querySelectorAll('td')[2]!.textContent?.trim()).toBe('7');
    expect(target.querySelector('button[data-action="new-run"]')).toBeNull();
    expect(trash(target)).toHaveLength(0);
    unmount(cmp);
  });

  const teachingRow = (course_id: number, title: string) => ({
    run: { ...pubRun, id: course_id * 100, course_id, title, created_at: '2026-01-01T00:00:00Z', updated_at: null },
    course_id, course_name: 'C', course_slug: 'c', student_count: 3,
  });
  const coAdminCourse = { ...adminCourse, is_admin: true, is_main_admin: false };
  const urls = () => fetchSpy.mock.calls.map((c) => String(c[0]));

  it('a co-admin who teaches no run sees the no-access page and listRuns is not called', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ok(coAdminCourse);
      if (url.endsWith('/api/teaching/runs')) return ok([teachingRow(2, 'Other course')]);
      return Promise.reject(new Error('unexpected ' + url));
    });
    const { target, cmp } = open();
    await settle();
    const card = target.querySelector('.error-state.page') as HTMLElement;
    expect(card.querySelector('h1')?.textContent).toBe("You don't have access to this course's runs.");
    expect(card.querySelector('a')?.getAttribute('href')).toBe('/teaching');
    expect(target.querySelector('nav[aria-label="Breadcrumb"]')).toBeNull();
    expect(target.querySelector('table')).toBeNull();
    expect(urls().filter((u) => u.includes('/courses/1/'))).toEqual([]);
    unmount(cmp);
  });

  it('a co-admin who teaches one run sees it as a teacher, with no New run button', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ok(coAdminCourse);
      if (url.endsWith('/api/teaching/runs')) return ok([teachingRow(1, 'Fall 2026'), teachingRow(2, 'Other course')]);
      return Promise.reject(new Error('unexpected ' + url));
    });
    const { target, cmp } = open();
    await settle();
    expect(target.querySelector('.error-state')).toBeNull();
    expect(target.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Runs 1');
    expect(Array.from(target.querySelectorAll('thead th')).map((th) => th.textContent?.trim()))
      .toEqual(['Title', 'Status', 'Students', 'Start', 'End']);
    expect(Array.from(target.querySelectorAll('tbody tr td:first-child')).map((td) => td.textContent?.trim())).toEqual(['Fall 2026']);
    expect(target.querySelector('button[data-action="new-run"]')).toBeNull();
    expect(trash(target)).toHaveLength(0);
    expect(urls().filter((u) => u.includes('/courses/1/'))).toEqual([]);
    unmount(cmp);
  });

  it('the main admin sees every run and the New run button', async () => {
    adminFetch([draftRun, pubRun]);
    const { target, cmp } = open();
    await settle();
    expect(target.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Runs 2');
    expect(Array.from(target.querySelectorAll('tbody tr td:first-child')).map((td) => td.textContent?.trim())).toEqual(['Spring 2026', 'Fall 2026']);
    expect(target.querySelector('button[data-action="new-run"]')).not.toBeNull();
    expect(trash(target)).toHaveLength(2);
    expect(urls().some((u) => u.endsWith('/api/teaching/runs'))).toBe(false);
    unmount(cmp);
  });

  it('a teacher whose runs are all of other courses keeps the empty list', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ok({ ...adminCourse, is_admin: false, is_main_admin: false });
      if (url.endsWith('/api/teaching/runs')) return ok([teachingRow(2, 'Other course')]);
      return Promise.reject(new Error('unexpected ' + url));
    });
    const { target, cmp } = open();
    await settle();
    expect(target.querySelector('.error-state')).toBeNull();
    expect(target.textContent).toContain('No runs yet');
    unmount(cmp);
  });

  it("a run on a version past the first page of versions still shows the version's label", async () => {
    const newer = Array.from({ length: 100 }, (_, i) => ({ ...v99, id: 300 - i, label: '' }));
    adminFetch([draftRun], newer, (url) => (url.endsWith('/versions?limit=100&offset=100') ? ok([v99]) : null));
    const { target, cmp } = open();
    await settle(); await settle();
    expect(target.querySelector('tbody tr td:nth-child(3)')!.textContent).toBe('Autumn · v. 99');
    unmount(cmp);
  });

  it('New run is offered when run-versions is not empty, using the reason above otherwise', async () => {
    // A published version the server does not offer (e.g. its only published block was unpublished since).
    adminFetch([], [v99], (url) => (url.endsWith('/run-versions') ? ok([]) : null));
    let { target, cmp } = open();
    await settle();
    let btn = target.querySelector('button[data-action="create-first-run"]') as HTMLButtonElement;
    expect([btn.disabled, btn.title]).toEqual([true, NEW_RUN_REASON]);
    let plus = target.querySelector('button[data-action="new-run"]') as HTMLButtonElement;
    expect([plus.disabled, plus.title]).toEqual([true, NEW_RUN_REASON]);
    unmount(cmp);
    document.body.innerHTML = '';
    adminFetch([], [], (url) => (url.endsWith('/run-versions') ? ok([v99]) : null));
    ({ target, cmp } = open());
    await settle();
    btn = target.querySelector('button[data-action="create-first-run"]') as HTMLButtonElement;
    expect([btn.disabled, btn.title]).toEqual([false, '']);
    plus = target.querySelector('button[data-action="new-run"]') as HTMLButtonElement;
    expect([plus.disabled, plus.title]).toEqual([false, 'New run']);
    btn.click();
    await settle();
    expect(document.querySelector<HTMLSelectElement>('select[name="version_id"]')!.value).toBe('99');
    unmount(cmp);
  });

  it('403 → ErrorState "You don\'t have access to this course\'s runs." with a link to /teaching, no breadcrumb', async () => {
    fetchSpy.mockImplementation((url: string) =>
      url.includes('/courses/by-slug/') ? err(403, 'Access denied') : Promise.reject(new Error('unexpected ' + url)));
    const navigateSpy = vi.spyOn(routerModule, 'navigate');
    const { target, cmp } = open();
    await settle();
    expect(navigateSpy).not.toHaveBeenCalled();
    const card = target.querySelector('.error-state.page') as HTMLElement;
    expect(card.querySelector('h1')?.textContent).toBe("You don't have access to this course's runs.");
    expect(card.querySelector('a')?.getAttribute('href')).toBe('/teaching');
    expect(target.querySelector('nav[aria-label="Breadcrumb"]')).toBeNull();
    navigateSpy.mockRestore();
    unmount(cmp);
  });

  it('404 → ErrorState "Course not found." with a link to /teaching', async () => {
    fetchSpy.mockImplementation((url: string) =>
      url.includes('/courses/by-slug/') ? err(404, 'Not found') : Promise.reject(new Error('unexpected ' + url)));
    const { target, cmp } = open();
    await settle();
    const card = target.querySelector('.error-state.page') as HTMLElement;
    expect(card.querySelector('h1')?.textContent).toBe('Course not found.');
    expect(card.querySelector('a')?.getAttribute('href')).toBe('/teaching');
    unmount(cmp);
  });

  it('another load error → inline ErrorState with "Try again", which reloads', async () => {
    let calls = 0;
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/courses/by-slug/')) return ++calls === 1 ? err(500, 'Boom') : ok(adminCourse);
      if (url.endsWith('/runs')) return ok([]);
      if (url.endsWith('/run-versions')) return ok([v99]);
      if (url.includes('/versions')) return ok([v99]);
      return Promise.reject(new Error('unexpected ' + url));
    });
    const { target, cmp } = open();
    await settle();
    const retry = Array.from(target.querySelectorAll('.error-state.inline button')).find((b) => b.textContent?.trim() === 'Try again') as HTMLButtonElement;
    retry.click();
    await settle();
    expect(target.textContent).toContain('Create the first run');
    unmount(cmp);
  });
});

// ---- Polish 3 Task 7 — one loading look (D86) ----
describe('RunListPage (Polish 3 — loading)', () => {
  it('the first load shows the Skeleton', () => {
    fetchSpy.mockImplementation(() => new Promise<Response>(() => {}));
    const { target, cmp } = open();
    flushSync();
    const sk = target.querySelector('.skeleton');
    expect(sk).not.toBeNull();
    expect(sk!.getAttribute('role')).toBe('status');
    expect(sk!.querySelectorAll('.row')).toHaveLength(3);
    expect(sk!.textContent).toContain('Loading runs…');
    unmount(cmp);
  });
});

describe('RunListPage on a disabled version', () => {
  it('disables a draft run\'s Delete with the version reason', async () => {
    adminFetch([draftRun], [{ ...v99, is_disabled: true }, v98]);
    const { target, cmp } = open();
    await settle();
    const t = trash(target)[0]!;
    expect(t.disabled).toBe(true);
    expect(t.getAttribute('title')).toBe("This run's course version is disabled.");
    unmount(cmp);
  });

  it('shows the server\'s words when a Delete is refused', async () => {
    adminFetch([draftRun], [v99, v98], (_url, init) => init?.method === 'DELETE' ? err(403, 'Run version is disabled') : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    expect(toasts.list.some((x) => x.message.includes('Run version is disabled'))).toBe(true);
    const t = trash(target)[0]!;
    expect(t.disabled).toBe(true);
    expect(t.getAttribute('title')).toBe("This run's course version is disabled.");
    unmount(cmp);
  });

  it('a Delete refused for the version leaves that version out of New run', async () => {
    adminFetch([draftRun], [v99, v98], (_url, init) => init?.method === 'DELETE' ? err(403, 'Run version is disabled') : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    (target.querySelector('[data-action="new-run"]') as HTMLButtonElement).click();
    await settle();
    const ids = Array.from(target.querySelectorAll('select[name="version_id"] option')).map((o) => (o as HTMLOptionElement).value);
    expect(ids).toEqual(['98']);
    unmount(cmp);
  });

  it('a Delete refused for the last offered version says so on New run, not the first-block advice', async () => {
    adminFetch([draftRun], [v99], (_url, init) => init?.method === 'DELETE' ? err(403, 'Run version is disabled') : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    const newRun = target.querySelector('[data-action="new-run"]') as HTMLButtonElement;
    expect(newRun.disabled).toBe(true);
    expect(newRun.title).toBe('v. 99 is now disabled: no version is left to choose.');
    unmount(cmp);
  });

  it('closing New run after its last version went puts focus on the heading', async () => {
    let answer!: (r: Response) => void;
    adminFetch([draftRun], [v99], (_url, init) =>
      init?.method === 'DELETE' ? new Promise<Response>((r) => { answer = r; }) : null);
    const { target, cmp } = open();
    await settle();
    trash(target)[0]!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    const newRun = target.querySelector('[data-action="new-run"]') as HTMLButtonElement;
    newRun.focus();
    newRun.click();
    await settle();
    answer(await err(403, 'Run version is disabled'));
    await settle();
    expect(newRun.disabled).toBe(true);
    (document.querySelector('section.modal-panel button[aria-label="Close"]') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('section.modal-panel')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('h1'));
    unmount(cmp);
  });
});
