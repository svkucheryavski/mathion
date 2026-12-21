import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import NewRunModal from '../components/runs/NewRunModal.svelte';
import type { Course, Version } from '../lib/types';
import { currentRoute } from '../lib/router.svelte';
import { settle } from './support/settle';

const fetchSpy = vi.fn();

beforeEach(() => {
  fetchSpy.mockReset();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).fetch = fetchSpy;
  document.body.innerHTML = '';
  history.replaceState(null, '', '/courses/algebra/runs');
  Object.assign(currentRoute, { path: '/courses/algebra/runs', search: '', hash: '' });
});

const course: Course = { id: 1, slug: 'algebra', name: 'Algebra', description: '', is_admin: true, is_main_admin: true } as Course;
const runVersion = (id: number, label: string, blocks: number, published: number): Version =>
  ({ id, course_id: 1, state: 'published', created_at: '2026-01-01', published_at: '2026-01-02', is_disabled: false, label, block_count: blocks, published_block_count: published }) as Version;
const versions: Version[] = [runVersion(99, '', 2, 2)];

function mountModal(extra: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const onClose = vi.fn();
  const cmp = mount(NewRunModal, { target, props: { course, versions, onClose, ...extra } });
  return { target, cmp, onClose };
}

function fill(target: HTMLElement, name: string, value: string) {
  const el = target.querySelector(`input[name="${name}"]`) as HTMLInputElement;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
function fillValid(target: HTMLElement) {
  fill(target, 'title', 'Spring');
  fill(target, 'start_date', '2026-06-01');
  fill(target, 'end_date', '2026-06-30');
  flushSync();
}
const createBtn = (t: HTMLElement) => t.querySelector('button[data-action="create"]') as HTMLButtonElement;
const input = (t: HTMLElement, name: string) => t.querySelector(`input[name="${name}"]`) as HTMLInputElement;
function created(): Promise<Response> {
  return Promise.resolve({
    ok: true,
    status: 201,
    json: () => Promise.resolve({ id: 42 }),
    headers: new Headers({ 'content-type': 'application/json' }),
  } as unknown as Response);
}
const NO_VERSION = 'Publish the first block of a course version before creating a run.';
const versionSelect = (t: HTMLElement) => t.querySelector<HTMLSelectElement>('select[name="version_id"]')!;

describe('NewRunModal', () => {
  it('blocks submit on empty title and surfaces inline error', async () => {
    const { target, cmp } = mountModal();
    await settle();
    (target.querySelector('input[name="title"]') as HTMLInputElement).value = '   ';
    target.querySelector('input[name="title"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    flushSync();
    expect(target.textContent).toContain('Title is required');
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount(cmp);
  });

  it('blocks submit when end < start', async () => {
    const { target, cmp } = mountModal();
    await settle();
    (target.querySelector('input[name="title"]') as HTMLInputElement).value = 'Spring';
    target.querySelector('input[name="title"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="start_date"]') as HTMLInputElement).value = '2026-06-15';
    target.querySelector('input[name="start_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="end_date"]') as HTMLInputElement).value = '2026-06-01';
    target.querySelector('input[name="end_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    flushSync();
    expect(target.textContent).toMatch(/End date must be on or after the start date\./);
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount(cmp);
  });

  it('submits the preselected version_id and navigates on success', async () => {
    fetchSpy.mockImplementation((url: string, init: RequestInit) => {
      expect(url).toContain('/api/courses/1/runs');
      expect(init.method).toBe('POST');
      const body = JSON.parse(init.body as string);
      expect(body).toEqual({ version_id: 99, title: 'Spring', start_date: '2026-06-01', end_date: '2026-06-30', groups_enabled: false });
      return Promise.resolve({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ id: 42 }),
        headers: new Headers({ 'content-type': 'application/json' }),
      } as unknown as Response);
    });

    const { target, cmp, onClose } = mountModal();
    await settle();
    (target.querySelector('input[name="title"]') as HTMLInputElement).value = 'Spring';
    target.querySelector('input[name="title"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="start_date"]') as HTMLInputElement).value = '2026-06-01';
    target.querySelector('input[name="start_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="end_date"]') as HTMLInputElement).value = '2026-06-30';
    target.querySelector('input[name="end_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(onClose).toHaveBeenCalled();
    expect(location.pathname).toBe('/teaching/algebra/runs/42');
    unmount(cmp);
  });

  it('surfaces API error as banner without closing', async () => {
    fetchSpy.mockImplementation(() => Promise.resolve({
      ok: false,
      status: 409,
      json: () => Promise.resolve({ detail: 'Title already exists in this course' }),
      headers: new Headers({ 'content-type': 'application/json' }),
    } as unknown as Response));

    const { target, cmp, onClose } = mountModal();
    await settle();
    (target.querySelector('input[name="title"]') as HTMLInputElement).value = 'Spring';
    target.querySelector('input[name="title"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="start_date"]') as HTMLInputElement).value = '2026-06-01';
    target.querySelector('input[name="start_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="end_date"]') as HTMLInputElement).value = '2026-06-30';
    target.querySelector('input[name="end_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(target.textContent).toContain('Title already exists');
    expect(onClose).not.toHaveBeenCalled();
    unmount(cmp);
  });

  it('an offline create says OFFLINE_MESSAGE (fix-pass review r2)', async () => {
    fetchSpy.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));

    const { target, cmp, onClose } = mountModal();
    await settle();
    (target.querySelector('input[name="title"]') as HTMLInputElement).value = 'Spring';
    target.querySelector('input[name="title"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="start_date"]') as HTMLInputElement).value = '2026-06-01';
    target.querySelector('input[name="start_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('input[name="end_date"]') as HTMLInputElement).value = '2026-06-30';
    target.querySelector('input[name="end_date"]')!.dispatchEvent(new Event('input', { bubbles: true }));
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(target.textContent).toContain('Could not reach server. Check your connection.');
    expect(onClose).not.toHaveBeenCalled();
    unmount(cmp);
  });

  // Polish 3 C18 (slice6b Task 2).
  it('a new submit clears the old server banner before validation', async () => {
    fetchSpy.mockImplementation(() => Promise.resolve({
      ok: false, status: 409,
      json: () => Promise.resolve({ detail: 'Title already exists in this course' }),
      headers: new Headers({ 'content-type': 'application/json' }),
    } as unknown as Response));
    const { target, cmp } = mountModal();
    await settle();
    fillValid(target);
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(target.querySelector('.nr-banner')?.textContent).toBe('Title already exists in this course');
    fill(target, 'title', '');
    flushSync();
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(target.textContent).toContain('Title is required');
    expect(target.querySelector('.nr-banner')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    unmount(cmp);
  });

  it('a start date change that fixes the range clears the end-date error', async () => {
    const { target, cmp } = mountModal();
    await settle();
    fill(target, 'title', 'Spring');
    fill(target, 'start_date', '2026-06-15');
    fill(target, 'end_date', '2026-06-01');
    flushSync();
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(target.textContent).toContain('End date must be on or after the start date.');
    fill(target, 'start_date', '2026-06-10');   // still after the end: the error stays
    flushSync();
    expect(target.textContent).toContain('End date must be on or after the start date.');
    fill(target, 'start_date', '2026-05-20');   // fixed
    flushSync();
    expect(target.textContent).not.toContain('End date must be on or after the start date.');
    expect(input(target, 'end_date').getAttribute('aria-invalid')).toBeNull();
    unmount(cmp);
  });

  it("lists the server's run versions, newest preselected", async () => {
    // The server sends them newest published first: the dialog keeps its order,
    // even when the first is the older and lower-numbered version.
    const first = { ...runVersion(50, 'Spring 2026', 4, 2), created_at: '2025-01-01', published_at: '2026-03-01' };
    const second = { ...runVersion(99, '', 3, 3), created_at: '2026-02-01', published_at: '2026-02-02' };
    const { target, cmp } = mountModal({ versions: [first, second] });
    await settle();
    const sel = versionSelect(target);
    // The id too: labels need not be unique, and the choice is for good.
    expect([...sel.options].map((o) => o.textContent!.trim())).toEqual(['Spring 2026 · v. 50 · 2 of 4 blocks published', 'v. 99 · Published']);
    expect(sel.value).toBe('50');
    expect(target.querySelector<HTMLLabelElement>(`label[for="${sel.id}"]`)!.textContent).toBe('Version');
    unmount(cmp);
  });

  it('sends the chosen version_id', async () => {
    fetchSpy.mockImplementation(() => created());
    const { target, cmp } = mountModal({ versions: [runVersion(99, 'Spring', 4, 2), runVersion(88, 'Autumn', 3, 3)] });
    await settle();
    fillValid(target);
    const sel = versionSelect(target);
    sel.value = '88';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    (target.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body as string).version_id).toBe(88);
    unmount(cmp);
  });
});

describe('NewRunModal — on ui/Modal (10k)', () => {
  it('renders inside ui/Modal named "New run"; Title has focus; the backdrop does not close; Cancel, × and Esc do (D11)', async () => {
    const { target, cmp, onClose } = mountModal();
    await settle();
    const dialog = target.querySelector('section.modal-panel[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('New run');
    expect(document.activeElement).toBe(input(target, 'title'));
    target.querySelector<HTMLElement>('.modal-backdrop')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
    target.querySelector<HTMLButtonElement>('button[data-action="cancel"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(1);
    target.querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(3);
    unmount(cmp);
  });

  it('each visible label names its own field; ids never collide with the heading', async () => {
    const { target, cmp } = mountModal();
    await settle();
    for (const [text, name] of [['Title', 'title'], ['Start date', 'start_date'], ['End date', 'end_date']]) {
      const label = Array.from(target.querySelectorAll('label')).find((l) => l.textContent === text)!;
      expect(document.getElementById(label.htmlFor)).toBe(input(target, name));
    }
    const ids = Array.from(target.querySelectorAll('[id]')).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    unmount(cmp);
  });

  it('ties each error to its field and focuses the first invalid field (R18)', async () => {
    const { target, cmp } = mountModal();
    await settle();
    fill(target, 'title', 'Spring');
    createBtn(target).click();
    await settle();
    const start = input(target, 'start_date');
    const end = input(target, 'end_date');
    expect(input(target, 'title').hasAttribute('aria-invalid')).toBe(false);
    expect(start.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(start.getAttribute('aria-describedby')!)?.textContent).toBe('Start date is required');
    expect(end.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(end.getAttribute('aria-describedby')!)?.textContent).toBe('End date is required');
    expect(document.activeElement).toBe(start);
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount(cmp);
  });

  it("clears a field's error when that field is edited", async () => {
    const { target, cmp } = mountModal();
    await settle();
    createBtn(target).click();
    await settle();
    expect(target.textContent).toContain('Title is required');
    fill(target, 'title', 'S');
    flushSync();
    expect(target.textContent).not.toContain('Title is required');
    expect(input(target, 'title').hasAttribute('aria-invalid')).toBe(false);
    expect(target.textContent).toContain('Start date is required');
    unmount(cmp);
  });

  it('the footer Create run sits outside the form and submits it through `form` (R17)', async () => {
    fetchSpy.mockImplementation(created);
    const { target, cmp } = mountModal();
    await settle();
    fillValid(target);
    const btn = createBtn(target);
    const form = target.querySelector('form')!;
    expect(btn.type).toBe('submit');
    expect(btn.getAttribute('form')).toBe(form.id);
    expect(form.contains(btn)).toBe(false);
    btn.click();
    await settle();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    unmount(cmp);
  });

  it('the Switch sets groups_enabled, never submits, and is named by its label and help', async () => {
    let body: Record<string, unknown> = {};
    fetchSpy.mockImplementation((_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return created();
    });
    const { target, cmp } = mountModal();
    await settle();
    fillValid(target);
    const sw = target.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(target.querySelector(`label[for="${sw.id}"]`)?.textContent).toBe('Groups enabled');
    expect(document.getElementById(sw.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Organise students into groups. Locked once the run is published — and mini-projects need it.',
    );
    sw.click();
    flushSync();
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(fetchSpy).not.toHaveBeenCalled();
    createBtn(target).click();
    await settle();
    expect(body.groups_enabled).toBe(true);
    unmount(cmp);
  });


  it('with no run version the strip says so and Create run is disabled with that title', async () => {
    const { target, cmp } = mountModal({ versions: [] });
    await settle();
    expect(target.querySelector('.version-row')?.textContent).toContain(NO_VERSION);
    // The reason wraps (Polish 3): only this branch carries .wrap.
    expect(target.querySelector('.version-row .nr-strip-val')?.classList.contains('wrap')).toBe(true);
    expect(createBtn(target).disabled).toBe(true);
    expect(createBtn(target).title).toBe(NO_VERSION);
    unmount(cmp);
  });

  it('while creating, Esc, × and Cancel do nothing and the fields are readonly; success closes and navigates once (R19, R20)', async () => {
    let resolve!: (r: Response) => void;
    fetchSpy.mockImplementation(() => new Promise<Response>((r) => { resolve = r; }));
    const { target, cmp, onClose } = mountModal();
    await settle();
    fillValid(target);
    createBtn(target).click();
    await settle();
    const btn = createBtn(target);
    expect(btn.textContent?.trim()).toBe('Creating…');
    expect(btn.disabled).toBe(false);
    expect(input(target, 'title').readOnly).toBe(true);
    expect(versionSelect(target).disabled).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    target.querySelector<HTMLButtonElement>('button[data-action="cancel"]')!.click();
    target.querySelector<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!.click();
    expect(onClose).not.toHaveBeenCalled();
    const push = vi.spyOn(history, 'pushState');
    resolve(await created());
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
    expect(location.pathname).toBe('/teaching/algebra/runs/42');
    push.mockRestore();
    unmount(cmp);
  });

  it('a second submit while creating — Enter in a field or the busy button — sends one request (R20, Review Focus 1)', async () => {
    let resolve!: (r: Response) => void;
    fetchSpy.mockImplementation(() => new Promise<Response>((r) => { resolve = r; }));
    const { target, cmp, onClose } = mountModal();
    await settle();
    fillValid(target);
    createBtn(target).click();
    await settle();
    target.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    createBtn(target).click();
    await settle();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const push = vi.spyOn(history, 'pushState');
    resolve(await created());
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    push.mockRestore();
    unmount(cmp);
  });

  it('a server error is an alert banner at the top of the body; focus stays on Create run', async () => {
    fetchSpy.mockImplementation(() => Promise.resolve({
      ok: false,
      status: 409,
      json: () => Promise.resolve({ detail: 'Title already exists in this course' }),
      headers: new Headers({ 'content-type': 'application/json' }),
    } as unknown as Response));
    const { target, cmp } = mountModal();
    await settle();
    fillValid(target);
    createBtn(target).focus();
    createBtn(target).click();
    await settle();
    const first = target.querySelector('.modal-body')!.firstElementChild!;
    expect(first.getAttribute('role')).toBe('alert');
    expect(first.textContent).toContain('Title already exists');
    expect(document.activeElement).toBe(createBtn(target));
    expect(input(target, 'title').readOnly).toBe(false);
    unmount(cmp);
  });
});

describe('the version list changes while the dialog is open', () => {
  it.each([
    ['keeps a chosen version that is still offered', '97', '97', true],
    ['falls back to the newest when the chosen one goes', '99', '98', true],
    ['says so when the preselected version goes', '99', '98', false],
  ])('%s', async (_n, chosen, after, pick) => {
    let list = $state([runVersion(99, 'C', 2, 2), runVersion(98, 'B', 2, 2), runVersion(97, 'A', 2, 2)]);
    const target = document.createElement('div');
    document.body.appendChild(target);
    const cmp = mount(NewRunModal, { target, props: { course, get versions() { return list; }, onClose: vi.fn() } });
    await settle();
    const sel = versionSelect(target);
    // Mounted empty with the select, so its later text is announced.
    expect(target.querySelector('[data-role="version-gone"]')?.textContent).toBe('');
    if (pick) {
      sel.value = chosen;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      flushSync();
    }
    // A refused delete on the list page drops version 99.
    list = list.filter((v) => v.id !== 99);
    flushSync();
    expect(versionSelect(target).value).toBe(after);
    // A pick that went is said, not swapped silently.
    const note = target.querySelector('[data-role="version-gone"]');
    if (chosen === after) expect(note?.textContent).toBe('');
    else expect(note?.textContent).toBe(`v. ${chosen} is now disabled: the newest version is chosen instead.`);
    fetchSpy.mockImplementation(() => created());
    fillValid(target);
    createBtn(target).click();
    await settle();
    const body = JSON.parse(fetchSpy.mock.calls.find(([u]) => String(u).endsWith('/runs'))![1].body);
    expect(body.version_id).toBe(Number(after));
    unmount(cmp);
  });
});

describe('the last offered version goes while the dialog is open', () => {
  it('says the version went, not the first-block advice, and announces it', async () => {
    let list = $state([runVersion(99, 'C', 2, 2)]);
    const target = document.createElement('div');
    document.body.appendChild(target);
    const cmp = mount(NewRunModal, { target, props: { course, get versions() { return list; }, onClose: vi.fn() } });
    await settle();
    const live = target.querySelector('[data-role="version-gone"]');
    expect(live?.textContent).toBe('');
    list = [];
    flushSync();
    const said = 'v. 99 is now disabled: no version is left to choose.';
    expect(target.querySelector('[data-role="version-gone"]')).toBe(live);
    expect(live?.textContent).toBe(said);
    expect(target.querySelector('.version-row')?.textContent).toContain(said);
    expect(target.textContent).not.toContain(NO_VERSION);
    expect(createBtn(target).title).toBe(said);
    unmount(cmp);
  });
});
