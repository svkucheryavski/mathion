import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import RunOverviewTab, { type Readiness } from '../components/runs/RunOverviewTab.svelte';
import RunGroupsTab from '../components/runs/RunGroupsTab.svelte';
import RunRosterTab from '../components/runs/RunRosterTab.svelte';
import type { Course, RunResponse, Version } from '../lib/types';
import { clearToasts, toasts } from '../stores/toasts.svelte';
import { settle } from './support/settle';

const OFF = "This run's course version is disabled.";
const fetchSpy = vi.fn();

beforeEach(() => {
  clearToasts();
  fetchSpy.mockReset();
  (globalThis as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch;
  document.body.innerHTML = '';
});

function res(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status < 400, status, json: () => Promise.resolve(body),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}
const refused = () => res({ detail: 'Run version is disabled' }, 403);

function place() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  return target;
}
const act = (t: HTMLElement, a: string) => t.querySelector(`[data-action="${a}"]`) as HTMLButtonElement | null;
const acts = (t: HTMLElement, a: string) => Array.from(t.querySelectorAll(`[data-action="${a}"]`)) as HTMLButtonElement[];

const course: Course = { id: 1, slug: 'c', name: 'C', description: '', is_admin: true, is_main_admin: true };
const run = (over: Partial<RunResponse> = {}): RunResponse => ({
  id: 10, course_id: 1, version_id: 99, title: 'Spring', start_date: '2026-06-01', end_date: '2026-06-30',
  is_published: false, groups_enabled: true, ...over,
} as RunResponse);
const version: Version = {
  id: 99, course_id: 1, state: 'published', is_disabled: true, info_md: '', info_html: '', max_quiz_attempts: 3,
  label: 'Spring 2026', created_at: '2026-01-01', published_at: '2026-01-02', archived_at: null,
  block_count: 1, published_block_count: 1,
} as Version;

function overview(over: Partial<RunResponse> = {}, extra: Record<string, unknown> = {}) {
  const target = place();
  const readiness: Readiness = { checks: [
    { id: 'teacher', label: 'At least one teacher assigned', state: 'violated', hint: 'Add a teacher — open Teachers', hintTab: 'teachers', reason: 'No teacher is assigned yet' },
    { id: 'version', label: 'Course version enabled', state: 'violated', hint: 'Re-enable it in the course editor', reason: 'The course version is disabled' },
  ] };
  const cmp = mount(RunOverviewTab, { target, props: {
    run: run(over), setRun: vi.fn(), pinned: version, isAdmin: true, readiness, publishing: false,
    writing: false, startWrite: () => () => {}, onNavigateTab: vi.fn(), onPublish: vi.fn(), onUnpublish: vi.fn(),
    onDatesRefused: () => true, onDeleteRun: vi.fn(), versionIsDisabled: true, onVersionOff: vi.fn(), ...extra,
  } });
  return { target, cmp };
}

describe('Overview on a disabled version', () => {
  it('disables the settings and Delete with the version reason', async () => {
    const { target, cmp } = overview();
    await settle();
    for (const a of ['edit-title', 'edit-start-date', 'edit-end-date', 'delete-run']) {
      expect(act(target, a)!.disabled, a).toBe(true);
      expect(act(target, a)!.getAttribute('title'), a).toBe(OFF);
    }
    const sw = target.querySelector('[role="switch"], input[type="checkbox"]') as HTMLInputElement;
    expect(sw.disabled || sw.getAttribute('aria-disabled') === 'true').toBe(true);
    expect(target.textContent).toContain(OFF);
    expect(target.textContent).not.toContain('Only while unpublished.');
    expect(act(target, 'publish')!.getAttribute('title')).toBe(OFF);
    expect(target.textContent).not.toContain('Fix the');
    unmount(cmp);
  });

  it('a published run: no access while disabled, and the unpublish confirm keeps progress', async () => {
    const { target, cmp } = overview({ is_published: true });
    await settle();
    expect(target.textContent).toContain('Published — students have no access while the version is disabled.');
    expect(target.textContent).not.toContain('Locked while the run is published');
    act(target, 'unpublish')!.click();
    flushSync();
    expect(target.textContent).toContain('Their progress is kept.');
    expect(target.textContent).not.toContain('Students lose access immediately');
    unmount(cmp);
  });

  it('a refused save calls onVersionOff for this run', async () => {
    const onVersionOff = vi.fn();
    fetchSpy.mockImplementation(() => refused());
    const { target, cmp } = overview({}, { versionIsDisabled: false, pinned: { ...version, is_disabled: false }, onVersionOff });
    await settle();
    act(target, 'edit-title')!.click();
    flushSync();
    const input = target.querySelector('input') as HTMLInputElement;
    input.value = 'New';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(onVersionOff).toHaveBeenCalledWith(10);
    unmount(cmp);
  });
});

const group = (id: number, name: string, student_count = 0) => ({ id, run_id: 10, name, student_count, is_disabled: false });

function groupsTab(extra: Record<string, unknown> = {}) {
  const target = place();
  const cmp = mount(RunGroupsTab, { target, props: {
    runId: 10, groups: [group(1, 'A'), group(2, 'B', 3)], groupsEnabled: true,
    onRefetchGroups: vi.fn().mockResolvedValue(undefined), onRefetchGroupsAndStudents: vi.fn().mockResolvedValue(undefined),
    course, runIsPublished: false, onGotoOverview: vi.fn(), versionIsDisabled: true, onVersionOff: vi.fn(), ...extra,
  } });
  return { target, cmp };
}

describe('Groups on a disabled version', () => {
  it('disables add, rename and delete with the version reason', async () => {
    const { target, cmp } = groupsTab();
    await settle();
    for (const b of [act(target, 'toggle-add-group')!, ...acts(target, 'rename-group'), ...acts(target, 'delete-group')]) {
      expect(b.disabled).toBe(true);
      expect(b.getAttribute('title')).toBe(OFF);
    }
    unmount(cmp);
  });

  it('leaves out the pointers to refused steps', async () => {
    const off = groupsTab({ groupsEnabled: false });
    await settle();
    expect(off.target.textContent).not.toContain('Enable in');
    expect(off.target.textContent).not.toContain('Unpublish in');
    unmount(off.cmp);
    const empty = groupsTab({ groups: [] });
    await settle();
    expect(empty.target.textContent).not.toContain('No groups yet.');
    unmount(empty.cmp);
  });

  it('a stale rename refused by the server calls onVersionOff', async () => {
    const onVersionOff = vi.fn();
    const { target, cmp } = groupsTab({ versionIsDisabled: false, onVersionOff });
    fetchSpy.mockImplementation(() => refused());
    await settle();
    acts(target, 'rename-group')[0]!.click();
    flushSync();
    const input = target.querySelector('input') as HTMLInputElement;
    input.value = 'A2';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(onVersionOff).toHaveBeenCalledWith(10);
    unmount(cmp);
  });
});

const student = (user_id: number, group_id: number | null = null) => ({
  id: user_id, run_id: 10, user_id, user_email: `s${user_id}@x`, user_full_name: null, user_is_disabled: false,
  photo: null, group_id, created_at: '2026-01-01',
});

function roster(extra: Record<string, unknown> = {}) {
  const target = place();
  const cmp = mount(RunRosterTab, { target, props: {
    runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
    students: [student(1, 1), student(2)], groups: [group(1, 'A', 1)], groupsEnabled: true, rosterPrefilter: null,
    onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: [], groups: [] }),
    onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
    versionIsDisabled: true, onVersionOff: vi.fn(), ...extra,
  } });
  return { target, cmp };
}

describe('Roster on a disabled version', () => {
  it('disables add, import, the group selects and remove with the version reason', async () => {
    const { target, cmp } = roster();
    await settle();
    const controls = [act(target, 'open-import')!, act(target, 'toggle-add-student')!, ...acts(target, 'delete-student'),
      ...(Array.from(target.querySelectorAll('td select')) as unknown as HTMLButtonElement[])];
    expect(controls.length).toBe(6);
    for (const c of controls) {
      expect(c.disabled).toBe(true);
      expect(c.getAttribute('title')).toBe(OFF);
    }
    unmount(cmp);
  });

  it('the empty roster\'s links are disabled; a draft run says nothing about publishing', async () => {
    const { target, cmp } = roster({ students: [], runIsPublished: false });
    await settle();
    for (const a of ['open-import-link', 'open-add-link']) {
      expect(act(target, a)!.disabled, a).toBe(true);
      expect(act(target, a)!.getAttribute('title'), a).toBe(OFF);
    }
    expect(target.textContent).not.toContain('Publish this run before adding students');
    expect(target.textContent).not.toContain('move or remove');
    unmount(cmp);
  });

  it('the bulk actions are disabled', async () => {
    const { target, cmp } = roster();
    await settle();
    const box = target.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    box.click();
    flushSync();
    const move = act(target, 'bulk-move-select') as unknown as HTMLSelectElement;
    expect(move.disabled).toBe(true);
    expect(move.getAttribute('title')).toBe(OFF);
    expect(act(target, 'bulk-delete')!.disabled).toBe(true);
    expect(act(target, 'bulk-delete')!.getAttribute('title')).toBe(OFF);
    unmount(cmp);
  });

  it('a stale remove refused by the server calls onVersionOff', async () => {
    const onVersionOff = vi.fn();
    const { target, cmp } = roster({ versionIsDisabled: false, onVersionOff });
    fetchSpy.mockImplementation(() => refused());
    await settle();
    acts(target, 'delete-student')[0]!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    expect(onVersionOff).toHaveBeenCalledWith(10);
    unmount(cmp);
  });
});

// The page's part, played by the test: a refusal turns the flag on.
// `shown: false` plays a page that has moved to another run: no flip, false back.
function flipping<T extends Record<string, unknown>>(base: T, shown = true) {
  const props = $state({ ...base, versionIsDisabled: false }) as T & { versionIsDisabled: boolean; onVersionOff: (rid: number) => boolean };
  const seen: number[] = [];
  props.onVersionOff = (rid: number) => { seen.push(rid); if (shown) props.versionIsDisabled = true; return shown; };
  return { props, seen };
}
const toastList = () => toasts.list.map((t) => [t.message, t.kind]);

function held() {
  let release!: (r: Response) => void;
  const p = new Promise<Response>((r) => { release = r; });
  return { p, release };
}
const refusedRes = () => ({
  ok: false, status: 403, json: () => Promise.resolve({ detail: 'Run version is disabled' }),
  headers: new Headers({ 'content-type': 'application/json' }),
} as unknown as Response);

describe('the flip keeps focus in the tab', () => {
  it('Roster: a refused add closes the add row and focus goes to search', async () => {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping({
      runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
      students: [student(1, 1)], groups: [group(1, 'A', 1)], groupsEnabled: true, rosterPrefilter: null,
      onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: [], groups: [] }),
      onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
    });
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    act(target, 'toggle-add-student')!.click();
    await settle();
    const email = target.querySelector('input[type="email"], input[name="email"], .ro-add input') as HTMLInputElement;
    email.value = 'new@x';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    email.focus();
    email.form!.requestSubmit();
    await settle();
    expect(props.versionIsDisabled).toBe(true);
    expect(target.querySelector('.ro-add input')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('input[name="roster-search"]'));
    // Enabled again: the add row opens clean, the toast had the words.
    props.versionIsDisabled = false;
    flushSync();
    act(target, 'toggle-add-student')!.click();
    await settle();
    expect(target.querySelector('.ro-add input')).not.toBeNull();
    expect(target.querySelector('.ro-err')).toBeNull();
    unmount(cmp);
  });

  it('Groups: a refused rename closes the editor and focus goes to the heading', async () => {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping({
      runId: 10, groups: [group(1, 'A')], groupsEnabled: true,
      onRefetchGroups: vi.fn().mockResolvedValue(undefined), onRefetchGroupsAndStudents: vi.fn().mockResolvedValue(undefined),
      course, runIsPublished: false,
    });
    const target = place();
    const cmp = mount(RunGroupsTab, { target, props });
    await settle();
    act(target, 'rename-group')!.click();
    flushSync();
    const input = target.querySelector('input') as HTMLInputElement;
    input.value = 'A2';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(target.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('h2'));
    unmount(cmp);
  });

  it('Overview: a refused title save closes the field and focus goes to the readiness heading', async () => {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping({
      run: run(), setRun: vi.fn(), pinned: { ...version, is_disabled: false }, isAdmin: true, readiness: { checks: [] },
      publishing: false, writing: false, startWrite: () => () => {}, onNavigateTab: vi.fn(), onPublish: vi.fn(),
      onUnpublish: vi.fn(), onDatesRefused: () => true, onDeleteRun: vi.fn(),
    });
    const target = place();
    const cmp = mount(RunOverviewTab, { target, props });
    await settle();
    act(target, 'edit-title')!.click();
    flushSync();
    const input = target.querySelector('.ov-edit input') as HTMLInputElement;
    input.value = 'New';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(target.querySelector('.ov-edit')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Publish readiness');
    unmount(cmp);
  });
});

describe('the refusal words reach a toast while the page shows the run', () => {
  const overviewBase = () => ({
    run: run(), setRun: vi.fn(), pinned: { ...version, is_disabled: false }, isAdmin: true, readiness: { checks: [] },
    publishing: false, writing: false, startWrite: () => () => {}, onNavigateTab: vi.fn(), onPublish: vi.fn(),
    onUnpublish: vi.fn(), onDatesRefused: () => true, onDeleteRun: vi.fn(),
  });
  async function saveTitle(shown: boolean) {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping(overviewBase(), shown);
    const target = place();
    const cmp = mount(RunOverviewTab, { target, props });
    await settle();
    act(target, 'edit-title')!.click();
    flushSync();
    const input = target.querySelector('.ov-edit input') as HTMLInputElement;
    input.value = 'New';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    return { target, cmp };
  }
  async function flipSwitch(shown: boolean) {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping({ ...overviewBase(), run: run({ is_published: false }) }, shown);
    const target = place();
    const cmp = mount(RunOverviewTab, { target, props });
    await settle();
    (target.querySelector('[role="switch"]') as HTMLElement).click();
    await settle();
    return { target, cmp };
  }

  it('Overview: a refused title save', async () => {
    const { cmp } = await saveTitle(true);
    expect(toastList()).toContainEqual(['Could not save the title: Run version is disabled', 'error']);
    unmount(cmp);
  });
  it('Overview: no toast once the page shows another run', async () => {
    const { cmp } = await saveTitle(false);
    expect(toastList()).toEqual([]);
    unmount(cmp);
  });
  it.each([[true, 1], [false, 0]])('Overview: a save refused after the tab is left toasts only while the run is shown (%s)', async (shown, count) => {
    const save = held();
    fetchSpy.mockImplementation(() => save.p);
    const { props } = flipping(overviewBase(), shown);
    const target = place();
    const cmp = mount(RunOverviewTab, { target, props });
    await settle();
    act(target, 'edit-title')!.click();
    flushSync();
    const input = target.querySelector('.ov-edit input') as HTMLInputElement;
    input.value = 'New';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    unmount(cmp);
    save.release(refusedRes());
    await settle();
    expect(toastList().filter(([m]) => m === 'Could not save the title: Run version is disabled')).toHaveLength(count);
  });
  it('Overview: the groups switch toasts only while the run is shown', async () => {
    const a = await flipSwitch(true);
    expect(toastList()).toContainEqual(['Could not update setting: Run version is disabled', 'error']);
    unmount(a.cmp);
    clearToasts();
    const b = await flipSwitch(false);
    expect(toastList()).toEqual([]);
    unmount(b.cmp);
  });

  async function groupsTabFlipping(shown = true) {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping({
      runId: 10, groups: [group(1, 'A')], groupsEnabled: true,
      onRefetchGroups: vi.fn().mockResolvedValue(undefined), onRefetchGroupsAndStudents: vi.fn().mockResolvedValue(undefined),
      course, runIsPublished: false,
    }, shown);
    const target = place();
    const cmp = mount(RunGroupsTab, { target, props });
    await settle();
    return { target, cmp };
  }
  const typeEnter = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  };

  it('Groups: a refused add', async () => {
    const { target, cmp } = await groupsTabFlipping();
    act(target, 'toggle-add-group')!.click();
    flushSync();
    typeEnter(target.querySelector('.g-add input') as HTMLInputElement, 'B');
    await settle();
    expect(toastList()).toContainEqual(['Could not add the group: Run version is disabled', 'error']);
    unmount(cmp);
  });
  it('Groups: a refused rename', async () => {
    const { target, cmp } = await groupsTabFlipping();
    act(target, 'rename-group')!.click();
    flushSync();
    typeEnter(target.querySelector('input') as HTMLInputElement, 'A2');
    await settle();
    expect(toastList()).toContainEqual(['Could not rename the group: Run version is disabled', 'error']);
    unmount(cmp);
  });
  it('Groups: no toast once the page shows another run', async () => {
    const { target, cmp } = await groupsTabFlipping(false);
    act(target, 'rename-group')!.click();
    flushSync();
    typeEnter(target.querySelector('input') as HTMLInputElement, 'A2');
    await settle();
    expect(toastList()).toEqual([]);
    unmount(cmp);
  });

  async function rosterAdd(shown: boolean) {
    fetchSpy.mockImplementation(() => refused());
    const { props } = flipping({
      runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
      students: [student(1, 1)], groups: [group(1, 'A', 1)], groupsEnabled: true, rosterPrefilter: null,
      onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: [], groups: [] }),
      onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
    }, shown);
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    act(target, 'toggle-add-student')!.click();
    await settle();
    const email = target.querySelector('.ro-add input') as HTMLInputElement;
    email.value = 'new@x';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    email.form!.requestSubmit();
    await settle();
    return cmp;
  }
  it('Roster: a refused add', async () => {
    const cmp = await rosterAdd(true);
    expect(toastList()).toContainEqual(['Could not add the student: Run version is disabled', 'error']);
    unmount(cmp);
  });
  it('Roster: no toast once the page shows another run', async () => {
    const cmp = await rosterAdd(false);
    expect(toastList()).toEqual([]);
    unmount(cmp);
  });
});

describe('a bulk action stops when the tab is gone', () => {
  it('Roster: the second chunk of a bulk delete is not sent after the tab unmounts, and the page still refreshes', async () => {
    let release!: (r: Response) => void;
    const first = new Promise<Response>((r) => { release = r; });
    let bulkCalls = 0;
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/students/bulk-delete')) { bulkCalls++; return first; }
      return res({ students: [], groups: [] });
    });
    const many = Array.from({ length: 201 }, (_, i) => student(i + 1));
    const onRefetchRosterData = vi.fn().mockResolvedValue({ students: [], groups: [] });
    const { target, cmp } = roster({ versionIsDisabled: false, students: many, groupsEnabled: false, groups: [], onRefetchRosterData });
    await settle();
    (target.querySelector('input[aria-label="Select all visible students"]') as HTMLInputElement).click();
    flushSync();
    act(target, 'bulk-delete')!.click();
    flushSync();
    act(target, 'confirm-bulk-delete')!.click();
    await settle();
    expect(bulkCalls).toBe(1);
    unmount(cmp);
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    release({
      ok: true, status: 207, json: () => Promise.resolve({ results: ids.map((user_id) => ({ user_id, status: 'ok' })) }),
      headers: new Headers({ 'content-type': 'application/json' }),
    } as unknown as Response);
    await settle();
    expect(bulkCalls).toBe(1);
    // The first chunk changed the roster: the page's copy is refreshed.
    expect(onRefetchRosterData).toHaveBeenCalledTimes(1);
  });
});

describe('a refusal names the run it was for', () => {
  it('Roster: a remove refused after the tab moved to another run reports the first run', async () => {
    const answer = held();
    fetchSpy.mockImplementation(() => answer.p);
    const { props, seen } = flipping({
      runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
      students: [student(1, 1)], groups: [group(1, 'A', 1)], groupsEnabled: true, rosterPrefilter: null,
      onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: [], groups: [] }),
      onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
    });
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    act(target, 'delete-student')!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    props.runId = 11;
    flushSync();
    answer.release(refusedRes());
    await settle();
    expect(seen).toEqual([10]);
    unmount(cmp);
  });
});

describe('Codex round: races and lost focus', () => {
  it('Roster: a bulk move stops sending chunks once the version turns off', async () => {
    const first = held();
    let calls = 0;
    fetchSpy.mockImplementation(() => { calls += 1; return first.p; });
    const many = Array.from({ length: 250 }, (_, i) => student(i + 1));
    const { props } = flipping({
      runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
      students: many, groups: [group(1, 'A', 0)], groupsEnabled: true, rosterPrefilter: null,
      onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: many, groups: [] }),
      onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
    });
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    (target.querySelector('thead input[type="checkbox"]') as HTMLInputElement).click();
    flushSync();
    const sel = act(target, 'bulk-move-select') as unknown as HTMLSelectElement;
    sel.value = '1';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(calls).toBe(1);
    props.versionIsDisabled = true;
    flushSync();
    first.release({
      ok: true, status: 207, json: () => Promise.resolve({ results: many.slice(0, 200).map((s) => ({ user_id: s.user_id, status: 'ok' })) }),
      headers: new Headers({ 'content-type': 'application/json' }),
    } as unknown as Response);
    await settle();
    expect(calls).toBe(1);
    expect(target.textContent).toContain('Run version is disabled');
    const retry = target.querySelector('[data-action="retry-cancelled"]') as HTMLSelectElement;
    expect(retry.disabled).toBe(true);
    expect(retry.getAttribute('title')).toBe(OFF);
    unmount(cmp);
  });

  it('Groups: focus lost to <body> before the refusal still goes to the heading', async () => {
    const answer = held();
    fetchSpy.mockImplementation(() => answer.p);
    const { props } = flipping({
      runId: 10, groups: [group(1, 'A')], groupsEnabled: true,
      onRefetchGroups: vi.fn().mockResolvedValue(undefined), onRefetchGroupsAndStudents: vi.fn().mockResolvedValue(undefined),
      course, runIsPublished: false,
    });
    const target = place();
    const cmp = mount(RunGroupsTab, { target, props });
    await settle();
    act(target, 'rename-group')!.click();
    flushSync();
    const input = target.querySelector('input') as HTMLInputElement;
    input.value = 'A2';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    answer.release(refusedRes());
    await settle();
    expect(document.activeElement).toBe(target.querySelector('h2'));
    unmount(cmp);
  });

  it('a tab mounted on a disabled version leaves focus where it was', async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const { target, cmp } = roster();
    await settle();
    expect(document.activeElement).toBe(document.body);
    void target;
    unmount(cmp);
  });
});

describe('late version refusals toast only while the page shows that run', () => {
  const rosterBase = () => ({
    runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
    students: [student(1, 1)], groups: [group(1, 'A', 1), group(2, 'B')], groupsEnabled: true, rosterPrefilter: null,
    onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: [], groups: [] }),
    onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
  });
  const offToasts = () => toasts.list.filter((t) => t.message.includes('Run version is disabled')).length;

  it.each([[true, 1], [false, 0]])('Roster remove (shown: %s)', async (shown, count) => {
    fetchSpy.mockImplementation(() => refused());
    clearToasts();
    const { props } = flipping(rosterBase(), shown);
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    act(target, 'delete-student')!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    expect(offToasts()).toBe(count);
    unmount(cmp);
  });

  it.each([[true, 1], [false, 0]])('Roster move (shown: %s)', async (shown, count) => {
    fetchSpy.mockImplementation(() => refused());
    clearToasts();
    const { props } = flipping(rosterBase(), shown);
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    const sel = target.querySelector('select[aria-label^="Group for"]') as HTMLSelectElement;
    sel.value = '2';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(offToasts()).toBe(count);
    unmount(cmp);
  });

  it.each([[true, 1], [false, 0]])('Groups delete (shown: %s)', async (shown, count) => {
    fetchSpy.mockImplementation(() => refused());
    clearToasts();
    const { props } = flipping({
      runId: 10, groups: [group(1, 'A')], groupsEnabled: true,
      onRefetchGroups: vi.fn().mockResolvedValue(undefined), onRefetchGroupsAndStudents: vi.fn().mockResolvedValue(undefined),
      course, runIsPublished: false,
    }, shown);
    const target = place();
    const cmp = mount(RunGroupsTab, { target, props });
    await settle();
    act(target, 'delete-group')!.click();
    flushSync();
    (target.querySelector('button.ic-btn.confirm') as HTMLButtonElement).click();
    await settle();
    expect(offToasts()).toBe(count);
    unmount(cmp);
  });
});

describe('a Roster bulk action refused after the tab closed', () => {
  it.each([[true, 1], [false, 0]])('toasts its words only while the page shows the run (%s)', async (shown, count) => {
    const answer = held();
    fetchSpy.mockImplementation((url: string) => url.includes('/students/bulk-delete') ? answer.p : res({ students: [], groups: [] }));
    clearToasts();
    const { props } = flipping({
      runId: 10, runIsPublished: true, isAdmin: true, courseSlug: 'c', onNavigateToTab: vi.fn(),
      students: [student(1), student(2)], groups: [], groupsEnabled: false, rosterPrefilter: null,
      onPrefilterClear: vi.fn(), onRefetchRosterData: vi.fn().mockResolvedValue({ students: [], groups: [] }),
      onRefetchGroupsOnly: vi.fn().mockResolvedValue(undefined), onOpenImport: vi.fn(),
    }, shown);
    const target = place();
    const cmp = mount(RunRosterTab, { target, props });
    await settle();
    (target.querySelector('input[aria-label="Select all visible students"]') as HTMLInputElement).click();
    flushSync();
    act(target, 'bulk-delete')!.click();
    flushSync();
    act(target, 'confirm-bulk-delete')!.click();
    await settle();
    unmount(cmp);
    answer.release(refusedRes());
    await settle();
    expect(toasts.list.filter((t) => t.message === 'Could not remove the students: Run version is disabled')).toHaveLength(count);
  });
});
