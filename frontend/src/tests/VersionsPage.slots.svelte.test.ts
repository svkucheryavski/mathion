import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

// Same hoisted-mock idiom as VersionsPage.duplicate.svelte.test.ts.
vi.mock('../lib/router.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/router.svelte')>();
  return { ...real, navigate: vi.fn() };
});
vi.mock('../lib/versionsPageLoader.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/versionsPageLoader.svelte')>();
  return { ...real, loadVersionsPage: vi.fn().mockResolvedValue(undefined) };
});
vi.mock('../lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/api')>();
  return { ...real, api: { ...real.api, post: vi.fn(), delete: vi.fn(), get: vi.fn() } };
});

import { navigate } from '../lib/router.svelte';
import { api, ApiError } from '../lib/api';
import { loadVersionsPage } from '../lib/versionsPageLoader.svelte';
import { mark } from './support/mark';
import { versionsPageState } from '../lib/versionsPageLoader.svelte';
import VersionsPage from '../pages/editor/VersionsPage.svelte';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import type { Version } from '../lib/types';
import { settle } from './support/settle';
import { session } from '../stores/session.svelte';
import { routeImpact } from './support/disableImpact';
import { MAIN_ADMIN_ONLY } from '../lib/editorReasons';
const realGet = (await vi.importActual<typeof import('../lib/api')>('../lib/api')).api.get;
beforeEach(() => routeImpact(realGet));

const navigateMock = vi.mocked(navigate);

function mkVersion(over: Partial<Version> = {}): Version {
  return {
    id: 1, course_id: 1, state: 'created', is_disabled: false,
    info_md: '', info_html: '', max_quiz_attempts: 3, label: '',
    created_at: '2026-01-01T00:00:00Z', published_at: null, archived_at: null, block_count: 0, published_block_count: 0,
    ...over,
  };
}

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  navigateMock.mockReset();
  versionsPageState.course = { id: 1, slug: 'c', name: 'Applied Linear Algebra', description: '', is_admin: true, is_main_admin: true };
  versionsPageState.versions = [];
  versionsPageState.loading = false;
  versionsPageState.error = null;
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(() => {
  if (component) { unmount(component); component = null; }
  if (target.parentNode) target.parentNode.removeChild(target);
});

async function render() {
  component = mount(VersionsPage, { target, props: { courseSlug: 'c' } });
  await settle();
}
const byLabel = (l: string) => target.querySelector<HTMLButtonElement>(`button[aria-label="${l}"]`);
const slots = (id: number) => {
  const row = byLabel(`Open v${id}`)!.closest('li')!;
  return [...row.querySelectorAll<HTMLButtonElement>('.slots button')];
};

describe('VersionsPage — heading (3a)', () => {
  it('h1 is the course name only, with a round back button', async () => {
    await render();
    expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra');
    const back = byLabel('Back to courses')!;
    expect(back.classList.contains('round')).toBe(true);
    expect(back.getAttribute('data-glyph')).toBe('back');
    back.click();
    expect(navigateMock).toHaveBeenCalledWith('/courses');
  });

  // 5c follow-up (user, 2026-10-08): the count is a heading chip, as the version
  // page's "max N quiz attempts"; the Versions row (h2 + count + "+") is gone.
  it('the version count is a chip after the course name; "Versions" stays as a hidden h2', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 5 })];
    await render();
    const chips = [...target.querySelectorAll('.heading .hchip')];
    expect(chips.map((c) => c.textContent)).toEqual(['2 versions']);
    const h2 = target.querySelector('h2')!;
    expect(h2.textContent).toBe('Versions');
    expect(h2.classList.contains('sr-only')).toBe(true);
    expect(target.querySelector('.versions-head')).toBeNull();
    expect(byLabel('New version')).toBeNull();
  });

  it('the chip is singular for one version', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    expect(target.querySelector('.heading .hchip')!.textContent).toBe('1 version');
  });
});

describe('VersionsPage — five fixed slots (§5.4, Download added)', () => {
  it('a created, enabled version: all five enabled with plain titles', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    const s = slots(7);
    expect(s.map((b) => b.getAttribute('data-glyph'))).toEqual(['pencil', 'duplicate', 'download', 'disable', 'trash']);
    expect(s.map((b) => b.title)).toEqual(['Open', 'Duplicate', 'Download', 'Disable', 'Delete']);
    expect(s.every((b) => !b.disabled)).toBe(true);
    expect(s[4].classList.contains('danger')).toBe(true);
  });

  it('a published version: Delete disabled with its reason', async () => {
    versionsPageState.versions = [mkVersion({ id: 5, state: 'published' })];
    await render();
    const del = byLabel('Delete v5')!;
    expect(del.disabled).toBe(true);
    expect(del.title).toBe('Delete — only for a draft');
    expect(byLabel('Duplicate v5')!.disabled).toBe(false);
  });

  it('an archived + disabled version (ref 1498): Enable slot, Duplicate and Delete disabled with reasons', async () => {
    versionsPageState.versions = [mkVersion({ id: 3, state: 'archived', is_disabled: true })];
    await render();
    const s = slots(3);
    expect(s.map((b) => b.getAttribute('data-glyph'))).toEqual(['pencil', 'duplicate', 'download', 'enable', 'trash']);
    expect(s[1].disabled).toBe(true);
    expect(s[1].title).toBe('Duplicate — enable the version first');
    expect(s[2].disabled).toBe(false);
    expect(s[3].disabled).toBe(false);
    expect(s[4].title).toBe('Delete — only for a draft');
  });

  it('a created + disabled version: Delete says "enable the version first"', async () => {
    versionsPageState.versions = [mkVersion({ id: 9, is_disabled: true })];
    await render();
    expect(byLabel('Delete v9')!.title).toBe('Delete — enable the version first');
  });

  // 5c follow-up (user, 2026-10-08): the row reads like a block row — the label
  // as the title (a button that opens the version), then the id as a chip.
  it('a row is: the label as a title link, then a v{id} chip, then the state badge', async () => {
    versionsPageState.versions = [mkVersion({ id: 11, label: 'Draft B' })];
    await render();
    const row = byLabel('Open v11')!.closest('li')!;
    const title = row.querySelector<HTMLAnchorElement>('a.vtitle')!;
    expect(title.textContent).toBe('Draft B');
    const chip = row.querySelector('.hchip')!;
    expect(chip.textContent).toBe('v. 11'); // "v. N" (user, 2026-10-08)
    const badge = row.querySelector('.vbadge')!;
    const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(title, chip) && follows(chip, badge)).toBe(true);
    expect(row.querySelector('.vnum')).toBeNull();
  });

  it('the state reads Draft, "2 of 4 blocks published", Published or Archived (block publishing)', async () => {
    versionsPageState.versions = [
      mkVersion({ id: 11, label: 'A' }),
      mkVersion({ id: 12, label: 'B', state: 'published', block_count: 4, published_block_count: 2 }),
      mkVersion({ id: 13, label: 'C', state: 'published', block_count: 4, published_block_count: 4 }),
      mkVersion({ id: 14, label: 'D', state: 'archived', block_count: 4, published_block_count: 2 }),
    ];
    await render();
    const state = (id: number) => byLabel(`Open v${id}`)!.closest('li')!.querySelector('.vbadge')!.textContent;
    expect([11, 12, 13, 14].map(state)).toEqual(['Draft', '2 of 4 blocks published', 'Published', 'Archived']);
  });

  it('clicking the title opens the version, as the pencil does', async () => {
    versionsPageState.versions = [mkVersion({ id: 11, label: 'Draft B' })];
    await render();
    target.querySelector<HTMLAnchorElement>('a.vtitle')!.click();
    expect(navigateMock).toHaveBeenCalledWith('/courses/c/edit/v/11');
  });

  // Two versions may share a label ("Copy of …"): the title's name carries the id
  // so a screen reader can tell them apart (review, both lanes).
  it("the title's accessible name carries the id", async () => {
    versionsPageState.versions = [mkVersion({ id: 11, label: 'Fall' }), mkVersion({ id: 12, label: 'Fall' })];
    await render();
    expect([...target.querySelectorAll('a.vtitle')].map((b) => b.getAttribute('aria-label'))).toEqual(['Fall (v11)', 'Fall (v12)']);
  });

  // The label is mandatory and the migration names old versions "Version <id>";
  // an empty one can't arrive, but must not render an empty button if it does.
  it('an empty label falls back to "Version <id>", the migration\'s name', async () => {
    versionsPageState.versions = [mkVersion({ id: 10, label: '' })];
    await render();
    const title = target.querySelector<HTMLAnchorElement>('a.vtitle')!;
    expect(title.textContent).toBe('Version 10');
    expect(title.getAttribute('aria-label')).toBe('Version 10 (v10)');
  });

  it('a disabled version title takes the muted hook (D5)', async () => {
    versionsPageState.versions = [mkVersion({ id: 3, label: 'A', is_disabled: true }), mkVersion({ id: 4, label: 'B' })];
    await render();
    const titles = [...target.querySelectorAll('a.vtitle')];
    expect(titles[0].classList.contains('off')).toBe(true);
    expect(titles[1].classList.contains('off')).toBe(false);
    expect([...target.querySelectorAll('.vrow .hchip')].map((c) => c.textContent)).toEqual(['v. 3', 'v. 4']);
  });

  it('Open navigates to the editor', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Open v7')!.click();
    expect(navigateMock).toHaveBeenCalledWith('/courses/c/edit/v/7');
  });
});

// 5c follow-up (user, 2026-10-08): "+ Add version" is a quiet line UNDER the
// list, as "+ Add block" / "+ Add sequence"; the form opens in its place.
const addLine = () => target.querySelector<HTMLButtonElement>('button.add-line');
const after = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
describe('VersionsPage — "+ Add version" line (5c follow-up)', () => {
  it('sits after the list; opens the form in its place with Label focused', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    expect(target.querySelector('form.create')).toBeNull();
    const line = addLine()!;
    expect(line.textContent).toBe('+ Add version');
    expect(after(target.querySelector('ul.vlist')!, line)).toBe(true);
    line.click();
    await settle();
    const form = target.querySelector('form.create')!;
    expect(after(target.querySelector('ul.vlist')!, form)).toBe(true);
    expect(addLine()).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('input.new-label'));
  });

  it('C8: Cancel on a clean create form closes it and focuses the line', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    addLine()!.click();
    await settle();
    [...target.querySelectorAll<HTMLButtonElement>('form.create button')].find((b) => b.textContent?.trim() === 'Cancel')!.click();
    await settle();
    expect(target.querySelector('form.create')).toBeNull();
    expect(target.querySelector('.inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(addLine());
  });

  it('C8: Cancel on a dirty create form asks DISCARD_ASK; Cancel returns to Cancel; Discard closes and resets', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    addLine()!.click();
    await settle();
    const label = target.querySelector<HTMLInputElement>('input.new-label')!;
    label.value = 'Draft';
    label.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const submit = () => target.querySelector<HTMLElement>('form.create .submit')!;
    const cancelBtn = () => [...submit().querySelectorAll<HTMLButtonElement>(':scope > button')].find((b) => b.textContent?.trim() === 'Cancel');
    cancelBtn()!.focus();
    cancelBtn()!.click();
    await settle();
    expect(submit().querySelector('.inline-confirm .warning')!.textContent!.trim()).toBe('Discard unsaved changes?');
    expect([...submit().querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Discard', 'Cancel']);
    expect(document.activeElement).toBe(submit().querySelector('button.cancel'));
    submit().querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(target.querySelector<HTMLInputElement>('input.new-label')!.value).toBe('Draft');
    expect(document.activeElement).toBe(cancelBtn());
    cancelBtn()!.click();
    await settle();
    submit().querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    expect(target.querySelector('form.create')).toBeNull();
    expect(document.activeElement).toBe(addLine());
    addLine()!.click();
    await settle();
    expect(target.querySelector<HTMLInputElement>('input.new-label')!.value).toBe('');
  });

  // C8 (review r1 m1): a successful Create closes the form before it navigates.
  it('a successful Create closes and resets the form before navigate()', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    vi.mocked(api.post).mockReset().mockResolvedValueOnce(mkVersion({ id: 9, label: 'Spring' }));
    let formAtNav: boolean | null = null;
    navigateMock.mockImplementation(() => { flushSync(); formAtNav = target.querySelector('form.create') !== null; return Promise.resolve(true); });
    await render();
    addLine()!.click();
    await settle();
    const label = target.querySelector<HTMLInputElement>('input.new-label')!;
    label.value = 'Spring';
    label.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    target.querySelector<HTMLFormElement>('form.create')!.requestSubmit();
    await settle();
    expect(navigateMock).toHaveBeenCalledWith('/courses/c/edit/v/9');
    expect(formAtNav).toBe(false);
    addLine()!.click();
    await settle();
    expect(target.querySelector<HTMLInputElement>('input.new-label')!.value).toBe('');
  });

  // The label is mandatory (user, 2026-10-08).
  it('the Label field is required: Create stays disabled until it has text', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    addLine()!.click();
    await settle();
    const form = target.querySelector('form.create')!;
    const label = form.querySelector<HTMLInputElement>('input.new-label')!;
    expect(label.closest('label')!.firstChild!.textContent!.trim()).toBe('Label');
    expect(label.required).toBe(true);
    const create = [...form.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Create')!;
    expect(create.disabled).toBe(true);
    label.value = '   ';
    label.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(create.disabled).toBe(true);
    label.value = 'Spring';
    label.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(create.disabled).toBe(false);
  });

  it('Escape in the form cancels it', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    addLine()!.click();
    await settle();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    target.querySelector('input.new-label')!.dispatchEvent(ev);
    await settle();
    expect(target.querySelector('form.create')).toBeNull();
    expect(document.activeElement).toBe(addLine());
  });

  it('#16: Escape with typed input asks in place of Cancel/Create; Cancel keeps the text and returns to the field; Discard closes', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    addLine()!.click();
    await settle();
    const info = target.querySelector<HTMLTextAreaElement>('form.create textarea')!;
    info.value = 'A long paragraph';
    info.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    info.focus();
    const esc = () => info.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const submit = () => target.querySelector<HTMLElement>('form.create .submit')!;
    esc();
    await settle();
    expect(submit().querySelector('.inline-confirm .warning')!.textContent!.trim()).toBe('Discard unsaved changes?');
    expect([...submit().querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Discard', 'Cancel']);
    expect(submit().querySelector('button.confirm')!.classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(submit().querySelector('button.cancel'));
    submit().querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(target.querySelector<HTMLTextAreaElement>('form.create textarea')!.value).toBe('A long paragraph');
    expect(document.activeElement).toBe(info);
    esc();
    await settle();
    submit().querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    expect(target.querySelector('form.create')).toBeNull();
    expect(document.activeElement).toBe(addLine());
  });
});

describe('VersionsPage — states (9d)', () => {
  it('initial loading (no course yet) renders a page Skeleton', async () => {
    versionsPageState.course = null;
    versionsPageState.loading = true;
    await render();
    expect(target.querySelector('.skeleton')).not.toBeNull();
    expect(target.querySelector('h1')).toBeNull();
  });

  it('a reload keeps the heading and header; the Skeleton takes the list position (spec §2)', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    versionsPageState.loading = true;
    await render();
    expect(target.querySelector('h1')!.textContent).toBe('Applied Linear Algebra');
    expect(target.querySelector('.heading .hchip')).not.toBeNull();
    expect(addLine()).not.toBeNull();
    expect(target.querySelector('.skeleton')).not.toBeNull();
    expect(byLabel('Open v7')).toBeNull();
  });

  it('a stale course from another slug is not shown while the new slug loads', async () => {
    versionsPageState.course = { id: 2, slug: 'other', name: 'Other Course', description: '', is_admin: true, is_main_admin: true };
    versionsPageState.loading = true;
    await render();
    expect(target.querySelector('h1')).toBeNull();
    expect(target.querySelector('.skeleton')).not.toBeNull();
  });

  it('error renders a page ErrorState with Back to courses', async () => {
    versionsPageState.error = { status: 500, message: 'Server down' };
    await render();
    const es = target.querySelector('.error-state.page')!;
    expect(es.querySelector('h1')!.textContent).toBe("Couldn't load");
    expect(es.textContent).toContain('Server down');
    const back = [...es.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Back to courses')!;
    back.click();
    expect(navigateMock).toHaveBeenCalledWith('/courses');
  });

  it('empty renders an EmptyState (no button of its own) with "+ Add version" under it', async () => {
    await render();
    expect(target.querySelector('.heading .hchip')!.textContent).toBe('0 versions');
    const es = target.querySelector('.empty-state')!;
    expect(es.querySelector('.title')!.textContent).toBe('No versions yet');
    expect(es.querySelector('.tile')).not.toBeNull();
    expect(es.querySelector('.hint')!.textContent).toMatch(/^A version holds the blocks/);
    expect(es.querySelector('button')).toBeNull();
    expect(after(es, addLine()!)).toBe(true);
    addLine()!.click();
    await settle();
    expect(target.querySelector('form.create')).not.toBeNull();
  });
});

describe('VersionsPage — row actions through the slots', () => {
  const postMock = vi.mocked(api.post);
  const deleteMock = vi.mocked(api.delete);
  const loadMock = vi.mocked(loadVersionsPage);
  // Polish 1 #17, #18 (D43): the row's question, inside its box under the row line.
  const askRow = () => target.querySelector<HTMLElement>('li.vrow > .ask-row');
  const rowBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`li.vrow > .ask-row .inline-confirm button.${k}`)!;
  // A reload the test releases, landing `next` as the new list.
  function holdLoad(next: Version[]) {
    let release!: () => void;
    loadMock.mockImplementationOnce(() => new Promise<undefined>((r) => {
      release = () => { versionsPageState.versions = next; r(undefined); };
    }));
    return () => release();
  }
  beforeEach(() => {
    postMock.mockReset().mockResolvedValue(undefined);
    deleteMock.mockReset().mockResolvedValue(undefined);
    loadMock.mockClear();
  });

  it('Disable POSTs /disable then reloads', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    loadMock.mockClear();
    byLabel('Disable v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(postMock).toHaveBeenCalledWith('/api/versions/7/disable');
    expect(deleteMock).not.toHaveBeenCalled();
    expect(loadMock).toHaveBeenCalledWith('c');
  });

  it('Disable asks in red with who loses access', async () => {
    routeImpact(realGet, () => Promise.resolve({ students: 34, runs: 3, ended_runs: 3 }));
    versionsPageState.versions = [mkVersion({ id: 7, state: 'archived' })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    expect(vi.mocked(api.get)).toHaveBeenCalledWith('/api/versions/7/disable-impact');
    expect(askRow()!.querySelector('.warning')!.textContent!.trim())
      .toBe('This will suspend access for 34 students. Its 3 runs have ended. Teachers can still read them but can no longer grade or change them. Disable version 7?');
    expect(rowBtn('confirm').classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(rowBtn('cancel'));
  });

  it('Enable keeps its plain question and asks for no counts', async () => {
    versionsPageState.versions = [mkVersion({ id: 3, state: 'archived', is_disabled: true })];
    await render();
    byLabel('Enable v3')!.click();
    await settle();
    expect(askRow()!.querySelector('.warning')!.textContent!.trim()).toBe('Enable version 3?');
    expect(rowBtn('confirm').classList.contains('primary')).toBe(true);
    expect(vi.mocked(api.get)).not.toHaveBeenCalledWith('/api/versions/3/disable-impact');
  });

  it('counts that cannot load: an error toast, no question, nothing sent', async () => {
    clearToasts();
    routeImpact(realGet, () => Promise.reject(new TypeError('Failed to fetch')));
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    expect(askRow()).toBeNull();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Could not reach server. Check your connection.', 'error']]);
    expect(postMock).not.toHaveBeenCalled();
  });

  it('another question opened while the counts load: the disable question does not take its place', async () => {
    let release!: () => void;
    routeImpact(realGet, () => new Promise((r) => { release = () => r({ students: 1, runs: 1, ended_runs: 1 }); }));
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    byLabel('Delete v8')!.click();
    await settle();
    release();
    await settle();
    expect(target.querySelectorAll('.ask-row')).toHaveLength(1);
    expect(askRow()!.querySelector('.warning')!.textContent!.trim()).toBe('Delete draft version 8? This cannot be undone.');
  });

  it('a second Disable click while the counts load asks once, with the newest counts', async () => {
    const answers: Array<() => void> = [];
    let n = 0;
    routeImpact(realGet, () => new Promise((r) => { const k = ++n; answers.push(() => r({ students: k, runs: 0, ended_runs: 0 })); }));
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Disable v7')!.click();
    byLabel('Disable v7')!.click();
    await settle();
    answers[0]();                     // the older answer first: it opens nothing
    await settle();
    expect(askRow()).toBeNull();
    answers[1]();
    await settle();
    expect(target.querySelectorAll('.ask-row')).toHaveLength(1);
    expect(askRow()!.querySelector('.warning')!.textContent!.trim()).toBe('This will suspend access for 2 students. Disable version 7?');
  });

  it('Disable again while its question is open brings it back without asking the server again', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    byLabel('Disable v7')!.focus();
    const calls = vi.mocked(api.get).mock.calls.length;
    byLabel('Disable v7')!.click();
    await settle();
    expect(vi.mocked(api.get).mock.calls.length).toBe(calls);
    expect(document.activeElement).toBe(rowBtn('cancel'));
  });

  it('focus moved elsewhere while the counts load (an open form): no question', async () => {
    let release!: () => void;
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    byLabel('Duplicate v8')!.click();       // a form already open
    await settle();
    const field = document.activeElement as HTMLInputElement;
    routeImpact(realGet, () => new Promise((r) => { release = () => r({ students: 1, runs: 0, ended_runs: 0 }); }));
    byLabel('Disable v7')!.focus();
    byLabel('Disable v7')!.click();
    await settle();
    field.focus();                          // back to typing the label
    release();
    await settle();
    expect(askRow()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('a refused count reload keeps focus where the person moved it', async () => {
    let refuse!: (e: unknown) => void;
    routeImpact(realGet, () => new Promise((_, rej) => { refuse = rej; }));
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    loadMock.mockClear();
    loadMock.mockImplementationOnce(async () => {
      versionsPageState.loading = true;          // the Skeleton replaces the rows
      flushSync();
      versionsPageState.loading = false;
    });
    clearToasts();
    byLabel('Disable v7')!.click();
    await settle();
    document.getElementById('v-8-title')!.focus();
    refuse(new ApiError(403, MAIN_ADMIN_ONLY));
    await settle();
    await settle();
    expect(loadMock).toHaveBeenCalledTimes(1);   // the refusal reloads the rows
    expect(document.activeElement).toBe(document.getElementById('v-8-title'));
    clearToasts();
  });

  it('a refusal that comes back after the person opened Duplicate: no reload, focus stays in the field', async () => {
    let refuse!: (e: unknown) => void;
    routeImpact(realGet, () => new Promise((_, rej) => { refuse = rej; }));
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    loadMock.mockClear();
    clearToasts();
    byLabel('Disable v7')!.click();
    await settle();
    byLabel('Duplicate v8')!.click();
    await settle();
    const field = document.activeElement;
    refuse(new ApiError(403, MAIN_ADMIN_ONLY));
    await settle();
    expect(loadMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
  });

  it('a refusal while focus is back in a Duplicate form that was already open: focus returns to that field', async () => {
    let refuse!: (e: unknown) => void;
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    byLabel('Duplicate v8')!.click();
    await settle();
    routeImpact(realGet, () => new Promise((_, rej) => { refuse = rej; }));
    loadMock.mockClear();
    loadMock.mockImplementationOnce(async () => {
      versionsPageState.loading = true;          // the Skeleton replaces the rows
      flushSync();
      versionsPageState.loading = false;
    });
    clearToasts();
    byLabel('Disable v7')!.click();
    await settle();
    target.querySelector<HTMLInputElement>('input.dup-label')!.focus();
    refuse(new ApiError(403, MAIN_ADMIN_ONLY));
    await settle();
    await settle();
    expect(loadMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(target.querySelector('input.dup-label'));
    clearToasts();
  });

  it('Download clicked while the counts load: no question (focus unchanged, as in Safari)', async () => {
    let release!: () => void;
    routeImpact(realGet, () => new Promise((r) => { release = () => r({ students: 1, runs: 0, ended_runs: 0 }); }));
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    byLabel('Download v8')!.click();
    await settle();
    release();
    await settle();
    expect(askRow()).toBeNull();
    clearToasts();
  });

  for (const opener of ['Duplicate v8', '+ Add version'] as const) {
    it(`${opener} opened while the counts load: no question, focus stays in the form`, async () => {
      let release!: () => void;
      routeImpact(realGet, () => new Promise((r) => { release = () => r({ students: 1, runs: 0, ended_runs: 0 }); }));
      versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
      await render();
      byLabel('Disable v7')!.click();
      await settle();
      if (opener === '+ Add version') target.querySelector<HTMLButtonElement>('button.add-line')!.click();
      else byLabel(opener)!.click();
      await settle();
      const field = document.activeElement;
      expect(field?.tagName).toBe('INPUT');
      release();
      await settle();
      expect(askRow()).toBeNull();
      expect(document.activeElement).toBe(field);
    });
  }

  it('a version disabled elsewhere while the counts load: no question', async () => {
    let release!: () => void;
    routeImpact(realGet, () => new Promise((r) => { release = () => r({ students: 1, runs: 0, ended_runs: 0 }); }));
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    versionsPageState.versions = [mkVersion({ id: 7, is_disabled: true })];
    await settle();
    release();
    await settle();
    expect(askRow()).toBeNull();
  });

  for (const [label, mockKey] of [['Disable v7', 'post'], ['Delete v7', 'delete']] as const) {
    it(`an offline ${label.split(' ')[0]} says OFFLINE_MESSAGE (VR-B)`, async () => {
      clearToasts();
      (mockKey === 'post' ? postMock : deleteMock).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      versionsPageState.versions = [mkVersion({ id: 7 })];
      await render();
      byLabel(label)!.click();
      await settle();
      rowBtn('confirm').click();
      await settle();
      expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Could not reach server. Check your connection.', 'error']]);
    });
  }

  it('Enable POSTs /enable', async () => {
    versionsPageState.versions = [mkVersion({ id: 7, is_disabled: true })];
    await render();
    byLabel('Enable v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(postMock).toHaveBeenCalledWith('/api/versions/7/enable');
  });

  it('Delete sends DELETE /api/versions/{id} with the listed number, and no transition', async () => {
    versionsPageState.versions = [mkVersion({ id: 7, tree_change: mark(5) })];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(deleteMock).toHaveBeenCalledWith('/api/versions/7', { headers: { 'X-Mathion-Base': '5' } });
    expect(postMock).not.toHaveBeenCalled();
  });

  it('a listed version without a number sends 0', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(deleteMock).toHaveBeenCalledWith('/api/versions/7', { headers: { 'X-Mathion-Base': '0' } });
  });

  it('#17, #18: the question sits under its row; Cancel sends nothing and returns to the trigger, one question at a time', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    // D43: inside the version's own box, under its line — not a list item of its own.
    expect(askRow()!.previousElementSibling!.classList.contains('vline')).toBe(true);
    expect(target.querySelectorAll('ul.vlist > li')).toHaveLength(1);
    expect(askRow()!.querySelector('.inline-confirm')!.classList.contains('end')).toBe(true);   // D42
    expect(askRow()!.querySelector('.warning')!.textContent!.trim()).toBe('No students use version 7. Disable it?');
    expect(rowBtn('confirm').textContent!.trim()).toBe('Disable');
    expect(rowBtn('confirm').classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(rowBtn('cancel'));
    rowBtn('cancel').click();
    await settle();
    expect(askRow()).toBeNull();
    expect(document.activeElement).toBe(byLabel('Disable v7'));
    byLabel('Delete v7')!.click();
    await settle();
    expect(askRow()!.querySelector('.warning')!.textContent!.trim()).toBe('Delete draft version 7? This cannot be undone.');
    expect(rowBtn('confirm').textContent!.trim()).toBe('Delete');
    expect(rowBtn('confirm').classList.contains('danger')).toBe(true);
    rowBtn('cancel').click();
    await settle();
    expect(document.activeElement).toBe(byLabel('Delete v7'));
    expect(postMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('#17, #18: Cancel with the trigger disabled meanwhile lands on the <h1>, never <body> (whole-branch review)', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    for (const label of ['Disable v7', 'Delete v7']) {
      byLabel(label)!.click();
      await settle();
      (byLabel(label) as HTMLButtonElement).disabled = true;
      rowBtn('cancel').click();
      await settle();
      expect(askRow()).toBeNull();
      expect([label, document.activeElement]).toEqual([label, target.querySelector('h1')]);
      (byLabel(label) as HTMLButtonElement).disabled = false;
    }
    expect(postMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('D39: another row\'s action moves the question there; the same row again only brings it back', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    byLabel('Delete v8')!.click();
    await settle();
    expect(target.querySelectorAll('.ask-row')).toHaveLength(1);
    expect(askRow()!.previousElementSibling!.querySelector('[aria-label="Open v8"]')).not.toBeNull();
    expect(document.activeElement).toBe(rowBtn('cancel'));
    byLabel('Disable v8')!.click();
    await settle();
    expect(target.querySelectorAll('.ask-row')).toHaveLength(1);
    expect(askRow()!.querySelector('.warning')!.textContent!.trim()).toBe('Delete draft version 8? This cannot be undone.');
    expect(document.activeElement).toBe(rowBtn('cancel'));
  });

  it('R48: an open duplicate form under the row freezes while its row asks', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    byLabel('Duplicate v7')!.click();
    await settle();
    byLabel('Disable v7')!.click();
    await settle();
    const dup = target.querySelector('li.dup-row')!;
    expect(askRow()!.parentElement!.nextElementSibling).toBe(dup);
    expect(dup.hasAttribute('inert')).toBe(true);
    rowBtn('cancel').click();
    await settle();
    expect(dup.hasAttribute('inert')).toBe(false);
  });

  it('#17: while the list reloads focus waits on the <h1>, then lands on the swapped button', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    const release = holdLoad([mkVersion({ id: 7, is_disabled: true })]);
    byLabel('Disable v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(askRow()).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('h1'));
    release();
    await settle();
    await settle();
    expect(document.activeElement).toBe(byLabel('Enable v7'));
  });

  it('#18: after a delete focus lands on the next row\'s title; after a failure, on the trash', async () => {
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    const release = holdLoad([mkVersion({ id: 8 })]);
    byLabel('Delete v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(document.activeElement).toBe(target.querySelector('h1'));
    release();
    await settle();
    await settle();
    expect(document.activeElement).toBe(target.querySelector('#v-8-title'));
    deleteMock.mockRejectedValueOnce(new Error('boom'));
    byLabel('Delete v8')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    await settle();
    expect(askRow()).toBeNull();
    expect(document.activeElement).toBe(byLabel('Delete v8'));
  });

  // C6: the title is a link, so a ⌘-click opens the version in a new tab. An
  // anchor cannot be disabled: while busy it is aria-disabled and takes no
  // plain click, and it keeps focus.
  it('the row title is a link; while busy it is aria-disabled and a plain click does nothing', async () => {
    let release!: () => void;
    postMock.mockReturnValue(new Promise<undefined>((r) => { release = () => r(undefined); }));
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    const title = target.querySelector<HTMLAnchorElement>('#v-8-title')!;
    expect(title.tagName).toBe('A');
    expect(title.getAttribute('href')).toBe('/courses/c/edit/v/8');
    expect(title.hasAttribute('aria-disabled')).toBe(false);

    const meta = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, metaKey: true });
    let prevented: boolean | null = null;
    const probe = (e: Event) => { prevented = e.defaultPrevented; e.preventDefault(); };
    window.addEventListener('click', probe);
    try { title.dispatchEvent(meta); } finally { window.removeEventListener('click', probe); }
    expect(prevented).toBe(false);
    expect(navigateMock).not.toHaveBeenCalled();

    byLabel('Disable v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(title.getAttribute('aria-disabled')).toBe('true');
    // Unlike a disabled button, the busy link keeps focus.
    title.focus();
    await settle();
    expect(document.activeElement).toBe(title);
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    title.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(title);
    expect(navigateMock).not.toHaveBeenCalled();
    release();
    await settle();
    expect(title.hasAttribute('aria-disabled')).toBe(false);
  });

  it('while a request is in flight every slot and "+ Add version" are disabled', async () => {
    let release!: () => void;
    postMock.mockReturnValue(new Promise<undefined>((r) => { release = () => r(undefined); }));
    versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8 })];
    await render();
    byLabel('Disable v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    for (const id of [7, 8]) expect(slots(id).every((b) => b.disabled)).toBe(true);
    expect([...target.querySelectorAll('a.vtitle')].map((a) => a.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    expect(addLine()!.disabled).toBe(true);
    expect([...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Import from Open edX')!.disabled).toBe(true);
    expect([...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Import a Mathion archive')!.disabled).toBe(true);
    release();
    await settle();
    expect(byLabel('Open v8')!.disabled).toBe(false);
  });
});

describe('VersionsPage — Import from Open edX (OLX import)', () => {
  const importBtn = () => [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Import from Open edX');

  it('the Import from Open edX button opens the modal for course admins', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ max_file_mb: 20, max_total_mb: 200 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    try {
      const loads = vi.mocked(loadVersionsPage);
      await render();
      const before = loads.mock.calls.length;
      importBtn()!.click();
      await settle();
      const panel = document.querySelector<HTMLElement>('section.modal-panel')!;
      expect(document.getElementById(panel.getAttribute('aria-labelledby')!)!.textContent).toBe('Import from Open edX');
      panel.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
      await settle();
      expect(document.querySelector('section.modal-panel')).toBeNull();
      expect(loads.mock.calls.length).toBe(before + 1);
      expect(document.activeElement).toBe(importBtn());
      unmount(component!); component = null;
      versionsPageState.course = { id: 1, slug: 'c', name: 'Applied Linear Algebra', description: '', is_admin: false, is_main_admin: false };
      await render();
      expect(importBtn()).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the modal lists the page’s unfinished drafts, and a course switch closes it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ max_file_mb: 20, max_total_mb: 200 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    try {
      versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8, label: 'Open edX (unfinished): Chem' })];
      const props = $state({ courseSlug: 'c' });
      component = mount(VersionsPage, { target, props });
      await settle();
      importBtn()!.click();
      await settle();
      expect([...document.querySelectorAll('section.modal-panel .olx-draft-label')].map((e) => e.textContent)).toEqual(['Open edX (unfinished): Chem']);
      props.courseSlug = 'd';
      flushSync();
      await settle();
      expect(document.querySelector('section.modal-panel')).toBeNull();
      // The loader is stubbed: land the new course as it would.
      versionsPageState.course = { id: 2, slug: 'd', name: 'D', description: '', is_admin: true, is_main_admin: true };
      versionsPageState.versions = [mkVersion({ id: 9, course_id: 2 })];
      flushSync();
      await settle();
      expect(target.querySelector('h1')!.textContent).toBe('D');
      expect(document.querySelector('section.modal-panel')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('VersionsPage — Import a Mathion archive', () => {
  const archiveBtn = () => [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Import a Mathion archive');

  it('the button follows Import from Open edX, opens the archive modal for course admins, and takes focus back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ max_file_mb: 20, max_total_mb: 200 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    try {
      versionsPageState.versions = [mkVersion({ id: 7 }), mkVersion({ id: 8, label: 'Archive (unfinished): Chem' }),
        mkVersion({ id: 9, label: 'Open edX (unfinished): Bio' })];
      const loads = vi.mocked(loadVersionsPage);
      await render();
      const lines = [...target.querySelectorAll<HTMLButtonElement>('.add-lines button')].map((b) => b.textContent?.trim());
      expect(lines.slice(-2)).toEqual(['Import from Open edX', 'Import a Mathion archive']);
      const before = loads.mock.calls.length;
      archiveBtn()!.click();
      await settle();
      const panel = document.querySelector<HTMLElement>('section.modal-panel')!;
      expect(document.getElementById(panel.getAttribute('aria-labelledby')!)!.textContent).toBe('Import a Mathion archive');
      expect(document.querySelectorAll('section.modal-panel')).toHaveLength(1);
      expect([...panel.querySelectorAll('.arc-draft-label')].map((e) => e.textContent)).toEqual(['Archive (unfinished): Chem']);
      panel.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
      await settle();
      expect(document.querySelector('section.modal-panel')).toBeNull();
      expect(loads.mock.calls.length).toBe(before + 1);
      expect(document.activeElement).toBe(archiveBtn());
      unmount(component!); component = null;
      versionsPageState.course = { id: 1, slug: 'c', name: 'Applied Linear Algebra', description: '', is_admin: false, is_main_admin: false };
      await render();
      expect(archiveBtn()).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('VersionsPage — Course admins and the main-only buttons (co-admins R5)', () => {
  const TIP = 'Only the main admin can do this';
  const CO_COURSE = { id: 1, slug: 'c', name: 'Applied Linear Algebra', description: '', is_admin: true, is_main_admin: false };
  const ADMINS = {
    main: { id: 1, email: 'anna@uni.dk', full_name: 'Anna Berg', is_disabled: false, has_signed_in: true },
    co_admins: [{ id: 2, email: 'lars@uni.dk', full_name: 'Lars Holm', is_disabled: false, has_signed_in: true }],
    max_co_admins: 20,
  };
  const loads = vi.mocked(loadVersionsPage);
  const postMock = vi.mocked(api.post);
  const deleteMock = vi.mocked(api.delete);
  const adminsBtn = () => [...target.querySelectorAll<HTMLButtonElement>('.heading button')].find((b) => b.textContent?.trim() === 'Course admins');
  const panel = () => document.querySelector<HTMLElement>('section.modal-panel');
  const panelTitle = () => document.getElementById(panel()!.getAttribute('aria-labelledby')!)!.textContent;
  const closeX = () => panel()!.querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!;
  const bodyClose = () => [...panel()!.querySelectorAll<HTMLButtonElement>('.modal-body button')].find((b) => b.textContent?.trim() === 'Close')!;
  const btn = (sel: string) => target.querySelector<HTMLButtonElement>(sel)!;
  const askRow = () => target.querySelector('li.vrow > .ask-row');
  const rowBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`li.vrow > .ask-row .inline-confirm button.${k}`)!;
  // The dialog's requests reach fetch: the api.get mock passes them through.
  function stubAdmins(status = 200, body: unknown = ADMINS) {
    const f = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', f);
    return f;
  }
  beforeEach(() => {
    postMock.mockReset().mockResolvedValue(undefined);
    deleteMock.mockReset().mockResolvedValue(undefined);
    loads.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('shows the Course admins button to a co-admin, and closing the dialog returns focus to it', async () => {
    const f = stubAdmins();
    versionsPageState.course = { ...CO_COURSE };
    await render();
    const before = loads.mock.calls.length;
    adminsBtn()!.focus();
    adminsBtn()!.click();
    await settle();
    expect(panelTitle()).toBe('Course admins');
    expect(f.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual(['/api/courses/1/admins']);
    expect(panel()!.textContent).toContain('Lars Holm · lars@uni.dk');
    expect(panel()!.querySelector('[data-action="remove-co-admin"]')).toBeNull();
    closeX().click();
    await settle();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(adminsBtn());
    expect(loads.mock.calls.length).toBe(before);       // an ordinary close loads nothing
  });

  it('the main admin gets the button too, with Remove in the dialog', async () => {
    stubAdmins();
    await render();
    adminsBtn()!.click();
    await settle();
    expect(panel()!.querySelectorAll('[data-action="remove-co-admin"]')).toHaveLength(1);
  });

  it('shows no Course admins button to someone who may not author', async () => {
    versionsPageState.course = { ...CO_COURSE, is_admin: false };
    await render();
    expect(adminsBtn()).toBeUndefined();
  });

  it('the button waits while a row action runs', async () => {
    let release!: () => void;
    postMock.mockImplementationOnce(() => new Promise<undefined>((r) => { release = () => r(undefined); }));
    versionsPageState.versions = [mkVersion({ id: 7 })];
    await render();
    expect(adminsBtn()!.disabled).toBe(false);
    byLabel('Disable v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(adminsBtn()!.disabled).toBe(true);
    release();
    await settle();
    expect(adminsBtn()!.disabled).toBe(false);
  });

  it('loads the course again when the dialog reports access lost', async () => {
    stubAdmins(403, { detail: 'Course admin access required' });
    versionsPageState.course = { ...CO_COURSE };
    await render();
    const before = loads.mock.calls.length;
    adminsBtn()!.click();
    await settle();
    expect(panel()!.querySelector('.lost')!.textContent).toBe('Course admin access required');
    expect(document.activeElement).toBe(bodyClose());
    bodyClose().click();
    await settle();
    expect(panel()).toBeNull();
    expect(loads.mock.calls.slice(before)).toEqual([['c']]);
    expect(document.activeElement).toBe(adminsBtn());
  });

  it("shows the page's own error when that reload finds no access, with focus on Back to courses", async () => {
    stubAdmins(404, { detail: 'Course not found' });
    await render();
    adminsBtn()!.click();
    await settle();
    // The loader is stubbed: land the refusal as it would.
    loads.mockImplementationOnce(async () => { versionsPageState.error = { status: 404, message: 'Course not found' }; });
    closeX().click();
    await settle();
    expect(panel()).toBeNull();
    const es = target.querySelector('.error-state.page')!;
    expect(es.textContent).toContain('Course not found');
    expect(adminsBtn()).toBeUndefined();
    expect(document.activeElement).toBe([...es.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Back to courses'));
  });

  it('a reload that keeps the page but takes the button away sends focus to the heading', async () => {
    stubAdmins(403, { detail: 'Course admin access required' });
    versionsPageState.course = { ...CO_COURSE };
    await render();
    adminsBtn()!.click();
    await settle();
    // A removed co-admin who teaches a run of the course: the reload answers, without is_admin.
    let land!: () => void;
    loads.mockImplementationOnce(() => new Promise<undefined>((r) => {
      land = () => { versionsPageState.course = { ...CO_COURSE, is_admin: false }; r(undefined); };
    }));
    bodyClose().click();
    await settle();
    expect(document.activeElement).toBe(adminsBtn());
    land();
    await settle();
    expect(adminsBtn()).toBeUndefined();
    expect(document.activeElement).toBe(target.querySelector('h1'));
  });

  // The create form's leave question would open under the dialog.
  it('Course admins waits while the create form is open', async () => {
    await render();
    expect([adminsBtn()!.disabled, adminsBtn()!.title]).toEqual([false, '']);
    target.querySelector<HTMLButtonElement>('button.add-line')!.click();
    await settle();
    expect(target.querySelector('form.create')).not.toBeNull();
    expect([adminsBtn()!.disabled, adminsBtn()!.title]).toEqual([true, 'Create or cancel the new version first']);
    [...target.querySelectorAll<HTMLButtonElement>('form.create button')].find((b) => b.textContent?.trim() === 'Cancel')!.click();
    await settle();
    expect(target.querySelector('form.create')).toBeNull();
    expect([adminsBtn()!.disabled, adminsBtn()!.title]).toEqual([false, '']);
  });

  it('a course switch closes the dialog', async () => {
    stubAdmins();
    const props = $state({ courseSlug: 'c' });
    component = mount(VersionsPage, { target, props });
    await settle();
    adminsBtn()!.click();
    await settle();
    expect(panelTitle()).toBe('Course admins');
    props.courseSlug = 'd';
    flushSync();
    await settle();
    expect(panel()).toBeNull();
    // The loader is stubbed: land the new course as it would.
    versionsPageState.course = { id: 2, slug: 'd', name: 'D', description: '', is_admin: true, is_main_admin: true };
    flushSync();
    await settle();
    expect(target.querySelector('h1')!.textContent).toBe('D');
    expect(panel()).toBeNull();
  });

  it("greys a row's Disable, Enable and Delete for a co-admin, with the tip", async () => {
    versionsPageState.course = { ...CO_COURSE };
    versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2, is_disabled: true }), mkVersion({ id: 3, state: 'published' })];
    await render();
    for (const sel of ['#v-1-toggle', '#v-1-delete', '#v-2-toggle', '#v-2-delete', '#v-3-toggle', '#v-3-delete']) {
      expect([sel, btn(sel).disabled, btn(sel).title]).toEqual([sel, true, TIP]);
    }
    expect(['#v-1-toggle', '#v-2-toggle', '#v-1-delete'].map((s) => btn(s).getAttribute('aria-label'))).toEqual(['Disable v1', 'Enable v2', 'Delete v1']);
    // Open, Duplicate and Download are a co-admin's too.
    expect(slots(1).slice(0, 3).map((b) => [b.title, b.disabled])).toEqual([['Open', false], ['Duplicate', false], ['Download', false]]);
  });

  it('leaves them live for the main admin', async () => {
    versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2, is_disabled: true })];
    await render();
    expect(['#v-1-toggle', '#v-1-delete', '#v-2-toggle'].map((s) => [btn(s).title, btn(s).disabled]))
      .toEqual([['Disable', false], ['Delete', false], ['Enable', false]]);
    expect([btn('#v-2-delete').title, btn('#v-2-delete').disabled]).toEqual(['Delete — enable the version first', true]);
  });

  it('the rows follow the role when the course is loaded again', async () => {
    versionsPageState.versions = [mkVersion({ id: 1 })];
    await render();
    expect(btn('#v-1-delete').disabled).toBe(false);
    versionsPageState.course = { ...CO_COURSE };
    flushSync();
    expect([btn('#v-1-delete').disabled, btn('#v-1-delete').title]).toEqual([true, TIP]);
    expect([btn('#v-1-toggle').disabled, btn('#v-1-toggle').title]).toEqual([true, TIP]);
    expect(adminsBtn()).not.toBeUndefined();
  });

  it.each([['Disable v1', '#v-1-toggle', 'post'], ['Delete v1', '#v-1-delete', 'delete']] as const)(
    'a main admin made a co-admin meanwhile: the refused %s reloads the rows, greyed, focus on the row title', async (label, sel, verb) => {
      clearToasts();
      (verb === 'post' ? postMock : deleteMock).mockRejectedValueOnce(new ApiError(403, TIP));
      versionsPageState.versions = [mkVersion({ id: 1 })];
      await render();
      const before = loads.mock.calls.length;
      loads.mockImplementationOnce(async () => { versionsPageState.course = { ...CO_COURSE }; });
      byLabel(label)!.click();
      await settle();
      rowBtn('confirm').click();
      await settle();
      await settle();
      expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([[TIP, 'error']]);
      expect(loads.mock.calls.length).toBe(before + 1);
      expect([btn(sel).disabled, btn(sel).title]).toEqual([true, TIP]);
      expect(document.activeElement).toBe(document.getElementById('v-1-title'));
      clearToasts();
    });

  it('focus moved onto a row title during the request is repaired after the refusal reload', async () => {
    clearToasts();
    let refuse!: (e: unknown) => void;
    deleteMock.mockReturnValueOnce(new Promise((_, rej) => { refuse = rej; }));
    versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2 })];
    await render();
    loads.mockImplementationOnce(async () => {
      versionsPageState.loading = true;          // the Skeleton replaces the rows
      flushSync();
      versionsPageState.course = { ...CO_COURSE };
      versionsPageState.loading = false;
    });
    byLabel('Delete v1')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    document.getElementById('v-2-title')!.focus(); // Shift+Tab away while the request waits
    refuse(new ApiError(403, TIP));
    await settle();
    await settle();
    expect(document.activeElement).toBe(document.getElementById('v-2-title'));   // back where the person moved
    clearToasts();
  });

  it.each([
    ['Disable', 'v-1-title', 'v-1-title'],   // back where the person moved
    ['Delete', 'v-1-title', 'v-1-title'],
    ['Delete', 'v-2-title', 'v-3-title'],   // the row moved to is gone: the next row
  ] as const)(
    'focus moved onto a row title during a successful %s (to %s) is repaired after the reload to %s', async (label, moved, landed) => {
      let done!: () => void;
      (label === 'Disable' ? postMock : deleteMock).mockReturnValueOnce(new Promise<void>((res) => { done = res; }));
      versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2 }), mkVersion({ id: 3 })];
      await render();
      loads.mockImplementationOnce(async () => {
        versionsPageState.loading = true;          // the Skeleton replaces the rows
        flushSync();
        versionsPageState.versions = label === 'Disable'
          ? [mkVersion({ id: 1 }), mkVersion({ id: 2, is_disabled: true }), mkVersion({ id: 3 })]
          : [mkVersion({ id: 1 }), mkVersion({ id: 3 })];
        versionsPageState.loading = false;
      });
      byLabel(`${label} v2`)!.click();
      await settle();
      rowBtn('confirm').click();
      await settle();
      document.getElementById(moved)!.focus(); // Shift+Tab away while the request waits
      done();
      await settle();
      await settle();
      expect(document.activeElement).toBe(document.getElementById(landed));
    });

  it('a successful Disable whose reload drops the row the person moved to puts focus on the acted row', async () => {
    let done!: () => void;
    postMock.mockReturnValueOnce(new Promise<void>((res) => { done = res; }));
    versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2 }), mkVersion({ id: 3 })];
    await render();
    loads.mockImplementationOnce(async () => {
      versionsPageState.loading = true;
      flushSync();
      versionsPageState.versions = [mkVersion({ id: 2, is_disabled: true }), mkVersion({ id: 3 })];   // v1 deleted elsewhere
      versionsPageState.loading = false;
    });
    byLabel('Disable v2')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    document.getElementById('v-1-title')!.focus();
    done();
    await settle();
    await settle();
    expect(document.activeElement).toBe(document.getElementById('v-2-title'));
  });

  it.each(['Disable', 'Delete'] as const)(
    'focus moved during a successful %s that the reload keeps stays where the user put it', async (label) => {
      let done!: () => void;
      (label === 'Disable' ? postMock : deleteMock).mockReturnValueOnce(new Promise<void>((res) => { done = res; }));
      versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2 }), mkVersion({ id: 3 })];
      await render();
      loads.mockImplementationOnce(async () => {   // no Skeleton: the rows stay drawn
        versionsPageState.versions = label === 'Disable'
          ? [mkVersion({ id: 1 }), mkVersion({ id: 2, is_disabled: true }), mkVersion({ id: 3 })]
          : [mkVersion({ id: 1 }), mkVersion({ id: 3 })];
      });
      byLabel(`${label} v2`)!.click();
      await settle();
      rowBtn('confirm').click();
      await settle();
      const kept = document.getElementById('v-1-title')!;
      kept.focus();
      done();
      await settle();
      await settle();
      expect(document.activeElement).toBe(kept);
    });

  it('a second move while the reload runs is kept: focus is not pulled back to the first', async () => {
    let done!: () => void;
    postMock.mockReturnValueOnce(new Promise<void>((res) => { done = res; }));
    versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2 }), mkVersion({ id: 3 })];
    await render();
    loads.mockImplementationOnce(async () => {
      versionsPageState.loading = true;              // the Skeleton replaces the rows
      flushSync();
      target.querySelector<HTMLElement>('h1')!.focus();   // the person moves again, onto what survives
      versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2, is_disabled: true }), mkVersion({ id: 3 })];
      versionsPageState.loading = false;
    });
    byLabel('Disable v2')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    document.getElementById('v-1-title')!.focus();
    done();
    await settle();
    await settle();
    expect(document.activeElement).toBe(target.querySelector('h1'));
  });

  it.each([['Disable v1', 'post'], ['Delete v1', 'delete']] as const)(
    'a %s that finishes after the page closed reloads nothing', async (label, verb) => {
      let done!: () => void;
      (verb === 'post' ? postMock : deleteMock).mockReturnValueOnce(new Promise<void>((res) => { done = res; }));
      versionsPageState.versions = [mkVersion({ id: 1 })];
      await render();
      byLabel(label)!.click();
      await settle();
      rowBtn('confirm').click();
      await settle();
      const before = loads.mock.calls.length;
      unmount(component!); component = null;          // the person left the page meanwhile
      done();
      await settle();
      await settle();
      expect(loads.mock.calls.length).toBe(before);
    });

  it('another refusal of a row action loads nothing and returns focus to the trigger', async () => {
    deleteMock.mockRejectedValueOnce(new ApiError(409, 'Something else'));
    versionsPageState.versions = [mkVersion({ id: 1 })];
    await render();
    const before = loads.mock.calls.length;
    byLabel('Delete v1')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    await settle();
    expect(loads.mock.calls.length).toBe(before);
    expect(document.activeElement).toBe(btn('#v-1-delete'));
    clearToasts();
  });

  it('a forced click on a greyed row button asks nothing and sends nothing', async () => {
    versionsPageState.course = { ...CO_COURSE };
    versionsPageState.versions = [mkVersion({ id: 1 }), mkVersion({ id: 2, is_disabled: true })];
    await render();
    for (const sel of ['#v-1-toggle', '#v-1-delete', '#v-2-toggle']) {
      btn(sel).disabled = false;
      btn(sel).click();
      await settle();
      expect([sel, askRow()]).toEqual([sel, null]);
    }
    expect(postMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it.each([['Disable v1', '#v-1-toggle'], ['Delete v1', '#v-1-delete']])(
    'a row question open when the role is lost goes without acting (%s)', async (label, sel) => {
      versionsPageState.versions = [mkVersion({ id: 1 })];
      await render();
      byLabel(label)!.click();
      await settle();
      expect(askRow()).not.toBeNull();
      versionsPageState.course = { ...CO_COURSE };
      flushSync();
      rowBtn('confirm').click();
      await settle();
      expect(askRow()).toBeNull();
      expect(postMock).not.toHaveBeenCalled();
      expect(deleteMock).not.toHaveBeenCalled();
      expect(btn(sel).disabled).toBe(true);
    });
});

describe('VersionsPage — Delete version when someone else changed it (overwrite protection P4)', () => {
  const deleteMock = vi.mocked(api.delete);
  const loadMock = vi.mocked(loadVersionsPage);
  const askRow = () => target.querySelector<HTMLElement>('li.vrow > .ask-row');
  const warning = () => askRow()!.querySelector('.warning')!.textContent!.trim();
  const rowBtn = (k: 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`li.vrow > .ask-row .inline-confirm button.${k}`)!;
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  const twoMin = new Date(Date.now() - 2 * 60_000).toISOString();
  const refusal = (no: number) =>
    new ApiError(412, 'Someone else changed this meanwhile.', 'changed_elsewhere', { unit: 'version', by: 'Lars Holm', at: twoMin, no });
  const bases = () => deleteMock.mock.calls.map(([, o]) => (o as { headers: Record<string, string> }).headers['X-Mathion-Base']);
  beforeEach(() => {
    deleteMock.mockReset().mockResolvedValue(undefined);
    loadMock.mockClear();
    session.user = {
      id: 1, email: 'me@example.org', full_name: 'Me', is_superuser: false, is_disabled: false,
      photo: null, has_course_admin: true, has_main_admin: true, has_run_teacher: false,
    };
  });
  afterEach(() => { session.user = null; });

  it('the confirm ends with the last other writer; not when it was me or nobody', async () => {
    versionsPageState.versions = [
      mkVersion({ id: 7, tree_change: mark(5, { by_id: 2, by: 'Lars Holm', at: hourAgo }) }),
      mkVersion({ id: 8, tree_change: mark(5, { by_id: 1, by: 'Me', at: hourAgo }) }),
      mkVersion({ id: 9, tree_change: mark(0) }),
    ];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    expect(warning()).toBe('Delete draft version 7? This cannot be undone. Lars Holm changed it 1 hour ago.');
    rowBtn('cancel').click();
    await settle();
    byLabel('Delete v8')!.click();
    await settle();
    expect(warning()).toBe('Delete draft version 8? This cannot be undone.');
    rowBtn('cancel').click();
    await settle();
    byLabel('Delete v9')!.click();
    await settle();
    expect(warning()).toBe('Delete draft version 9? This cannot be undone.');
  });

  it('a version copied by someone else that nobody changed names them', async () => {
    versionsPageState.versions = [mkVersion({ id: 7, tree_change: mark(1, { by_id: 2, by: 'Lars Holm', at: hourAgo }) })];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    expect(warning()).toContain('Lars Holm changed it 1 hour ago.');
  });

  it('a refusal asks "… Delete anyway?"; Delete anyway sends the named number', async () => {
    deleteMock.mockRejectedValueOnce(refusal(8));
    versionsPageState.versions = [mkVersion({ id: 7, tree_change: mark(5) })];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    expect(warning()).toBe('Lars Holm changed this version 2 minutes ago. Delete anyway?');
    expect(rowBtn('confirm').textContent!.trim()).toBe('Delete anyway');
    rowBtn('confirm').click();
    await settle();
    expect(bases()).toEqual(['5', '8']);
    expect(toasts.list.map((t) => t.kind)).not.toContain('error');
  });

  it('a failed "Delete anyway": today\'s message; focus back on the trash', async () => {
    deleteMock.mockRejectedValueOnce(refusal(8)).mockRejectedValueOnce(new ApiError(409, 'Only a draft can be deleted.'));
    versionsPageState.versions = [mkVersion({ id: 7, tree_change: mark(5) })];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    rowBtn('confirm').click();
    await settle(); await settle();
    expect(toasts.list.map((t) => t.message)).toContain('Only a draft can be deleted.');
    expect(askRow()).toBeNull();
    expect(document.activeElement).toBe(byLabel('Delete v7'));
  });

  it('Cancel on "Delete anyway?" reloads the list; focus back on the trash', async () => {
    deleteMock.mockRejectedValueOnce(refusal(8));
    versionsPageState.versions = [mkVersion({ id: 7, tree_change: mark(5) })];
    await render();
    byLabel('Delete v7')!.click();
    await settle();
    rowBtn('confirm').click();
    await settle();
    loadMock.mockClear();
    rowBtn('cancel').click();
    await settle();
    expect(loadMock).toHaveBeenCalledWith('c');
    expect(bases()).toEqual(['5']);
    expect(document.activeElement).toBe(byLabel('Delete v7'));
  });
});
