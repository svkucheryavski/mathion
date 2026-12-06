import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import CourseAdminsModal from '../components/editor/CourseAdminsModal.svelte';
import { personLine, type CourseAdminPerson, type CourseAdmins } from '../lib/courseAdmins';
import type { Course } from '../lib/types';
import { settle } from './support/settle';

// Co-admins R5: the Course admins dialog. jsdom enforces neither `inert` nor the
// loss of focus on a disabled control, so these tests read the attributes.

const ANNA: CourseAdminPerson = { id: 1, email: 'anna@uni.dk', full_name: 'Anna Berg', is_disabled: false, has_signed_in: true };
const LARS: CourseAdminPerson = { id: 2, email: 'lars@uni.dk', full_name: 'Lars Holm', is_disabled: false, has_signed_in: true };
const NEW: CourseAdminPerson = { id: 3, email: 'new@uni.dk', full_name: null, is_disabled: false, has_signed_in: false };
const MAJA: CourseAdminPerson = { id: 4, email: 'maja@uni.dk', full_name: 'Maja Lund', is_disabled: false, has_signed_in: true };
const list = (co: CourseAdminPerson[] = [LARS, NEW], main: CourseAdminPerson | null = ANNA): CourseAdmins =>
  ({ main, co_admins: co, max_co_admins: 20 });

const ADMINS = '/api/courses/7/admins';
const CO = '/api/courses/7/co-admins';
const MAIN_ONLY = 'Only the main admin can do this';

function jres(body: unknown, status = 200): Response {
  return { ok: status < 400, status, statusText: 'x', json: () => Promise.resolve(body), text: () => Promise.resolve(''),
    headers: new Headers({ 'content-type': 'application/json' }) } as unknown as Response;
}
const refused = (status: number, detail: string) => jres({ detail }, status);

type Answer = Response | Promise<Response> | Error;
/** What the server holds, and one-off answers per "METHOD url" that go first. */
let saved: CourseAdmins;
let next: Record<string, Answer[]>;
const fetchSpy = vi.fn();
const originalFetch = globalThis.fetch;

function serve(url: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET';
  const queued = next[`${method} ${url}`]?.shift();
  if (queued instanceof Error) return Promise.reject(queued);
  if (queued) return Promise.resolve(queued);
  if (method === 'GET' && url === ADMINS) return Promise.resolve(jres(saved));
  if (method === 'POST' && url === CO) {
    const email = (JSON.parse(String(init!.body)) as { email: string }).email;
    saved = { ...saved, co_admins: [...saved.co_admins, { id: 90 + saved.co_admins.length, email, full_name: null, is_disabled: false, has_signed_in: false }] };
    return Promise.resolve(jres(saved, 201));
  }
  if (method === 'DELETE' && url.startsWith(`${CO}/`)) {
    const id = Number(url.slice(CO.length + 1));
    saved = { ...saved, co_admins: saved.co_admins.filter((p) => p.id !== id) };
    return Promise.resolve(jres(undefined, 204));
  }
  throw new Error(`unexpected request: ${method} ${url}`);
}
const answer = (key: string, ...answers: Answer[]) => { next[key] = [...(next[key] ?? []), ...answers]; };
function held(): { promise: Promise<Response>; release: (r: Response) => void } {
  let release!: (r: Response) => void;
  const promise = new Promise<Response>((r) => { release = r; });
  return { promise, release };
}
const calls = (method: string) => fetchSpy.mock.calls
  .filter(([, i]) => (i?.method ?? 'GET') === method).map(([u, i]) => [String(u), i?.body ? JSON.parse(String(i.body)) : undefined]);

let target: HTMLDivElement;
let cmp: ReturnType<typeof mount> | null = null;
let onClose: ReturnType<typeof vi.fn<(accessLost: boolean) => void>>;

beforeEach(() => {
  saved = list();
  next = {};
  fetchSpy.mockReset();
  fetchSpy.mockImplementation((u: string, i?: RequestInit) => serve(String(u), i));
  (globalThis as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch;
});
afterEach(() => {
  if (cmp) unmount(cmp);
  cmp = null;
  target?.remove();
  (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
  document.documentElement.style.overflow = '';
});

const course = (isMain: boolean): Course =>
  ({ id: 7, slug: 'stats', name: 'Stats', description: '', is_admin: true, is_main_admin: isMain });

/** Mounts the dialog and, unless told not to, waits for its list. */
async function open(isMain = true, wait = true): Promise<void> {
  target = document.createElement('div');
  document.body.appendChild(target);
  onClose = vi.fn<(accessLost: boolean) => void>();
  cmp = mount(CourseAdminsModal, { target, props: { course: course(isMain), onClose } });
  flushSync();
  if (wait) await settle();
}

const panel = () => document.querySelector<HTMLElement>('section.modal-panel')!;
const body = () => panel().querySelector<HTMLElement>('.modal-body')!;
const q = <T extends HTMLElement = HTMLElement>(sel: string) => panel().querySelector<T>(sel);
const all = <T extends HTMLElement = HTMLElement>(sel: string) => [...panel().querySelectorAll<T>(sel)];
const txt = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const mainLine = () => txt(q('dd.main'));
const coItems = () => all<HTMLLIElement>('li.co');
const coLines = () => coItems().map((li) => txt(li.querySelector('.pline')));
const item = (id: number) => q<HTMLLIElement>(`li.co[data-id="${id}"]`)!;
const removeBtn = (id: number) => item(id)?.querySelector<HTMLButtonElement>('button[data-action="remove-co-admin"]') ?? null;
const field = () => q<HTMLInputElement>('input[aria-label="Email address"]')!;
const button = (label: string) => all<HTMLButtonElement>('button').find((b) => txt(b) === label) ?? null;
const addBtn = () => button('Add co-admin')!;
const closeX = () => q<HTMLButtonElement>('header.modal-head button[aria-label="Close"]')!;
const question = () => q('.inline-confirm');
const confirmBtn = () => q<HTMLButtonElement>('.inline-confirm button.confirm')!;
const cancelBtn = () => q<HTMLButtonElement>('.inline-confirm button.cancel')!;
function type(v: string): void {
  field().value = v;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
function esc(el: Element): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  flushSync();
  return e;
}
/** The dialog shows the sentence alone, with Close in focus. */
function expectLost(sentence: string): void {
  expect(txt(q('.lost'))).toBe(sentence);
  expect(q('dl.people')).toBeNull();
  expect(q('form.add')).toBeNull();
  expect(question()).toBeNull();
  expect(txt(body())).toBe(`${sentence} Close`);
  expect(document.activeElement).toBe(button('Close'));
}

describe('personLine', () => {
  it('is the name and the address, or the address alone', () => {
    expect(personLine(ANNA)).toBe('Anna Berg · anna@uni.dk');
    expect(personLine({ ...ANNA, full_name: null })).toBe('anna@uni.dk');
    expect(personLine({ ...ANNA, full_name: '' })).toBe('anna@uni.dk');
  });
  it('says so when the person never signed in', () => {
    expect(personLine(NEW)).toBe('new@uni.dk · not signed in yet');
    expect(personLine({ ...ANNA, has_signed_in: false })).toBe('Anna Berg · anna@uni.dk · not signed in yet');
  });
});

describe('CourseAdminsModal: the list', () => {
  it('shows a skeleton while the list loads', async () => {
    const wait = held();
    answer(`GET ${ADMINS}`, wait.promise);
    await open(true, false);
    expect(txt(q('h2'))).toBe('Course admins');
    expect(q('.skeleton')).not.toBeNull();
    expect(q('dl.people')).toBeNull();
    wait.release(jres(saved));
    await settle();
    expect(q('.skeleton')).toBeNull();
    expect(q('dl.people')).not.toBeNull();
  });

  it('lists the main admin and the co-admins', async () => {
    await open();
    expect(calls('GET')).toEqual([[ADMINS, undefined]]);
    expect(all('dl.people dt').map(txt)).toEqual(['Main admin', 'Co-admins']);
    expect(mainLine()).toBe('Anna Berg · anna@uni.dk');
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk', 'new@uni.dk · not signed in yet']);
  });

  it('says "not signed in yet" for an account that never signed in', async () => {
    saved = list([NEW], { ...ANNA, has_signed_in: false });
    await open();
    expect(mainLine()).toBe('Anna Berg · anna@uni.dk · not signed in yet');
    expect(coLines()).toEqual(['new@uni.dk · not signed in yet']);
  });

  it('shows the disabled chip for a disabled account', async () => {
    saved = list([{ ...LARS, is_disabled: true }, NEW], { ...ANNA, is_disabled: true });
    await open();
    expect(txt(q('dd.main .chip-disabled'))).toBe('disabled');
    expect(txt(item(LARS.id).querySelector('.chip-disabled'))).toBe('disabled');
    expect(item(NEW.id).querySelector('.chip-disabled')).toBeNull();
    expect(all('.chip-disabled').length).toBe(2);
  });

  it('says "No main admin" when there is none', async () => {
    saved = list([LARS], null);
    await open();
    expect(mainLine()).toBe('No main admin');
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk']);
  });

  it('says "No co-admins" when there are none', async () => {
    saved = list([]);
    await open();
    expect(coItems()).toEqual([]);
    expect(txt(q('dd.co-admins'))).toBe('No co-admins');
  });

  it('a co-admin sees no Remove and no add row', async () => {
    await open(false);
    expect(mainLine()).toBe('Anna Berg · anna@uni.dk');
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk', 'new@uni.dk · not signed in yet']);
    expect(all('button[data-action="remove-co-admin"]')).toEqual([]);
    expect(q('form.add')).toBeNull();
    expect(q('input')).toBeNull();
    expect(button('Add co-admin')).toBeNull();
    expect(all('button').map((b) => b.getAttribute('aria-label') ?? txt(b))).toEqual(['Close']);
  });

  it('the main admin sees a Remove per co-admin, named for the person, and the add row', async () => {
    await open();
    expect(all('button[data-action="remove-co-admin"]').map((b) => [txt(b), b.getAttribute('aria-label')]))
      .toEqual([['Remove', 'Remove Lars Holm'], ['Remove', 'Remove new@uni.dk']]);
    expect(field().value).toBe('');
    expect(field().readOnly).toBe(false);
    expect(addBtn().getAttribute('aria-disabled')).toBeNull();
    expect(q('.add-note')).toBeNull();
  });

  it('a failed load shows Try again', async () => {
    answer(`GET ${ADMINS}`, new TypeError('offline'));
    await open();
    expect(q('dl.people')).toBeNull();
    expect(q('.lost')).toBeNull();
    expect(txt(q('.error-state'))).toContain('Check your connection and try again.');
    const again = button('Try again')!;
    again.focus();
    again.click();
    await settle();
    expect(calls('GET').length).toBe(2);
    expect(q('.error-state')).toBeNull();
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk', 'new@uni.dk · not signed in yet']);
    expect(panel().contains(document.activeElement)).toBe(true);      // not dropped to <body>
  });

  it('Try again shows that it runs, keeps focus and asks once', async () => {
    const wait = held();
    answer(`GET ${ADMINS}`, new TypeError('offline'), wait.promise);
    await open();
    const again = button('Try again')!;
    again.focus();
    again.click();
    await settle();
    expect(button('Try again')).toBe(again);
    expect(again.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(again);
    again.click();
    await settle();
    expect(calls('GET').length).toBe(2);
    wait.release(jres(saved));
    await settle();
    expect(button('Try again')).toBeNull();
    expect(coLines().length).toBe(2);
    expect(document.activeElement).toBe(field());
  });

  it('Try again as a co-admin sends a lost focus to ×', async () => {
    answer(`GET ${ADMINS}`, new TypeError('offline'));
    await open(false);
    button('Try again')!.focus();
    button('Try again')!.click();
    await settle();
    expect(coLines().length).toBe(2);
    expect(document.activeElement).toBe(closeX());
  });

  it('a server error on the load shows Try again, not "access lost"', async () => {
    answer(`GET ${ADMINS}`, refused(500, ''));
    await open();
    expect(q('.lost')).toBeNull();
    expect(button('Try again')).not.toBeNull();
  });
});

describe('CourseAdminsModal: Remove', () => {
  it('Remove asks on the line, then removes, reloads the list and moves focus to the next Remove', async () => {
    saved = list([LARS, MAJA, NEW]);
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    expect(item(LARS.id).contains(question())).toBe(true);
    expect(txt(question()!.querySelector('.warning'))).toBe('Remove Lars Holm as a co-admin?');
    expect([txt(confirmBtn()), txt(cancelBtn())]).toEqual(['Remove', 'Cancel']);
    expect(document.activeElement).toBe(cancelBtn());
    expect(removeBtn(LARS.id)).toBeNull();                              // the question stands in for it
    expect(calls('DELETE')).toEqual([]);

    confirmBtn().click();
    await settle();
    expect(calls('DELETE')).toEqual([[`${CO}/${LARS.id}`, undefined]]);
    expect(calls('GET').length).toBe(2);
    expect(question()).toBeNull();
    expect(coLines()).toEqual(['Maja Lund · maja@uni.dk', 'new@uni.dk · not signed in yet']);
    expect(document.activeElement).toBe(removeBtn(MAJA.id));
    // Nothing stays blocked or frozen.
    expect(all('[aria-disabled="true"]')).toEqual([]);
    expect(all('[inert]')).toEqual([]);
    expect(field().readOnly).toBe(false);
  });

  it('removing a middle line moves focus to the next Remove, not the previous', async () => {
    saved = list([LARS, MAJA, NEW]);
    await open();
    removeBtn(MAJA.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk', 'new@uni.dk · not signed in yet']);
    expect(document.activeElement).toBe(removeBtn(NEW.id));
  });

  it('removing the last line moves focus to the previous Remove', async () => {
    await open();
    removeBtn(NEW.id)!.click();
    flushSync();
    expect(txt(question()!.querySelector('.warning'))).toBe('Remove new@uni.dk as a co-admin?');
    confirmBtn().click();
    await settle();
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk']);
    expect(document.activeElement).toBe(removeBtn(LARS.id));
  });

  it('removing the only co-admin moves focus to the email field', async () => {
    saved = list([LARS]);
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(coItems()).toEqual([]);
    expect(document.activeElement).toBe(field());
  });

  it('while the question asks, the other lines and the add row are inert and its own line is not', async () => {
    await open();
    expect(all('[inert]')).toEqual([]);
    removeBtn(LARS.id)!.click();
    flushSync();
    expect(item(LARS.id).hasAttribute('inert')).toBe(false);
    expect(item(LARS.id).closest('[inert]')).toBeNull();
    expect(item(NEW.id).hasAttribute('inert')).toBe(true);
    expect(q('form.add')!.hasAttribute('inert')).toBe(true);
    expect(body().hasAttribute('inert')).toBe(false);
    cancelBtn().click();
    flushSync();
    expect(all('[inert]')).toEqual([]);
  });

  it('Cancel closes the question and returns focus to the line\'s Remove', async () => {
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    cancelBtn().click();
    await settle();
    expect(question()).toBeNull();
    expect(calls('DELETE')).toEqual([]);
    expect(document.activeElement).toBe(removeBtn(LARS.id));
  });

  it('Esc with the question open cancels the question and keeps the dialog', async () => {
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    const e = esc(cancelBtn());
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(question()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(coLines().length).toBe(2);
    expect(document.activeElement).toBe(removeBtn(LARS.id));
  });

  it('× with the question open goes to its Cancel and keeps both', async () => {
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    closeX().focus();
    closeX().click();
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(question()).not.toBeNull();
    expect(document.activeElement).toBe(cancelBtn());
  });

  it('while the removal runs the question is busy and nothing closes or asks again', async () => {
    const wait = held();
    answer(`DELETE ${CO}/${LARS.id}`, wait.promise);
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(confirmBtn().getAttribute('aria-busy')).toBe('true');
    expect(all('button:disabled')).toEqual([]);
    confirmBtn().click();
    cancelBtn().click();
    closeX().click();
    await settle();
    expect(calls('DELETE').length).toBe(1);
    expect(question()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    wait.release(jres(undefined, 204));
    saved = list([NEW]);
    await settle();
    expect(question()).toBeNull();
    expect(coLines()).toEqual(['new@uni.dk · not signed in yet']);
  });

  it('a removal that fails says so, closes the question and returns focus to the line\'s Remove', async () => {
    answer(`DELETE ${CO}/${LARS.id}`, refused(500, ''));
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(question()).toBeNull();
    expect(coLines().length).toBe(2);
    expect(txt(q('.field-err'))).toBe('Something went wrong on the server. Try again.');
    expect(q('.field-err')!.getAttribute('role')).toBe('alert');
    expect(document.activeElement).toBe(removeBtn(LARS.id));
  });

  it('a list that cannot be loaded again after a removal still drops the removed line', async () => {
    await open();
    answer(`GET ${ADMINS}`, new TypeError('offline'));
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(calls('DELETE').length).toBe(1);
    expect(coLines()).toEqual(['new@uni.dk · not signed in yet']);
    expect(q('.error-state')).toBeNull();
    expect(document.activeElement).toBe(removeBtn(NEW.id));
  });
});

describe('CourseAdminsModal: Add co-admin', () => {
  it('Add co-admin posts the address, empties the field, keeps focus and shows the new list', async () => {
    await open();
    type('  maja@uni.dk ');
    addBtn().focus();
    addBtn().click();
    await settle();
    expect(calls('POST')).toEqual([[CO, { email: 'maja@uni.dk' }]]);
    expect(calls('GET').length).toBe(1);                                // the answer carries the list
    expect(coLines()).toEqual(['Lars Holm · lars@uni.dk', 'new@uni.dk · not signed in yet', 'maja@uni.dk · not signed in yet']);
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(q('.field-err')).toBeNull();
  });

  const NO_EMAIL = "No email went out: email is not set up on this site. Ask the superuser to set it up.";
  const mailNote = () => all<HTMLElement>('.mail-note').find((n) => txt(n) === NO_EMAIL) ?? null;
  async function addWith(result: string | null) {
    answer(`POST ${CO}`, jres({ ...list([LARS, NEW, MAJA]), email_result: result }, 201));
    await open();
    type('maja@uni.dk');
    addBtn().focus();
    addBtn().click();
    await settle();
  }

  it('an add whose email could not go out says so under the field, and the field names the note', async () => {
    await addWith('email_off');
    expect(coLines().length).toBe(3);
    expect(mailNote()!.getAttribute('role')).toBe('status');
    expect(field().getAttribute('aria-describedby')!.split(' ')).toContain(mailNote()!.id);
    expect(document.activeElement).toBe(field());
  });

  it('the note fills a status region that is there, empty, before it', async () => {
    answer(`POST ${CO}`, jres({ ...list([LARS, NEW, MAJA]), email_result: 'email_off' }, 201));
    await open();
    const live = q<HTMLElement>('form.add [role="status"]')!;
    expect(live).not.toBeNull();
    expect(live.matches(':empty')).toBe(true);
    type('maja@uni.dk');
    addBtn().click();
    await settle();
    expect(q('form.add [role="status"]')).toBe(live);
    expect(txt(live)).toBe(NO_EMAIL);
  });

  it.each(['queued', 'disabled', null])('an add with email result %s shows no note', async (result) => {
    await addWith(result);
    expect(coLines().length).toBe(3);
    expect(mailNote()).toBeNull();
    expect(field().getAttribute('aria-describedby')).toBeNull();
  });

  it('the note goes when the next address is typed', async () => {
    await addWith('email_off');
    expect(mailNote()).not.toBeNull();
    type('x');
    await settle();
    expect(mailNote()).toBeNull();
  });

  it('the note goes when a co-admin is removed', async () => {
    await addWith('email_off');
    expect(mailNote()).not.toBeNull();
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(calls('DELETE').length).toBe(1);
    expect(mailNote()).toBeNull();
  });

  it('a focus moved elsewhere while the add runs stays there', async () => {
    const wait = held();
    answer(`POST ${CO}`, wait.promise);
    await open();
    type('maja@uni.dk');
    addBtn().focus();
    addBtn().click();
    await settle();
    closeX().focus();
    wait.release(jres(list([LARS, NEW, MAJA]), 201));
    await settle();
    expect(coLines().length).toBe(3);
    expect(document.activeElement).toBe(closeX());
  });

  it('a focus lost while the add runs goes to the field', async () => {
    const wait = held();
    answer(`POST ${CO}`, wait.promise);
    await open();
    type('maja@uni.dk');
    addBtn().focus();
    addBtn().click();
    await settle();
    addBtn().blur();                                                    // Safari leaves a clicked button unfocused
    expect(document.activeElement).toBe(document.body);
    wait.release(jres(list([LARS, NEW, MAJA]), 201));
    await settle();
    expect(document.activeElement).toBe(field());
  });

  it('Enter in the field adds too', async () => {
    await open();
    type('maja@uni.dk');
    q<HTMLFormElement>('form.add')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(calls('POST')).toEqual([[CO, { email: 'maja@uni.dk' }]]);
  });

  it('the form leaves the address check to the server', async () => {
    await open();
    expect(q<HTMLFormElement>('form.add')!.noValidate).toBe(true);
  });

  it('an empty field sends nothing and takes focus', async () => {
    await open();
    type('   ');
    addBtn().focus();
    addBtn().click();
    await settle();
    expect(calls('POST')).toEqual([]);
    expect(document.activeElement).toBe(field());
  });

  it.each([
    [409, 'This person is already a co-admin'],
    [409, "This person is the course's main admin"],
    [422, 'Enter an email address'],
  ])('a %i shows the server sentence under the field and keeps the address (%s)', async (status, sentence) => {
    answer(`POST ${CO}`, refused(status, sentence));
    await open();
    type('lars@uni.dk');
    addBtn().focus();
    addBtn().click();
    await settle();
    const err = q('form.add .field-err')!;
    expect(txt(err)).toBe(sentence);
    expect(err.getAttribute('role')).toBe('alert');
    expect(field().value).toBe('lars@uni.dk');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toBe(err.id);
    expect(document.activeElement).toBe(field());
    expect(coLines().length).toBe(2);
    expect(q('.lost')).toBeNull();
    // Typing clears the message.
    type('lars2@uni.dk');
    expect(q('.field-err')).toBeNull();
    expect(field().getAttribute('aria-invalid')).toBeNull();
  });

  it('a 422 with a list of errors shows the first one, without pydantic\'s prefix', async () => {
    answer(`POST ${CO}`, jres({ detail: [{ loc: ['body', 'email'], msg: 'Value error, email must be at most 254 characters after normalization', type: 'value_error' }] }, 422));
    await open();
    type('maja@uni.dk');
    addBtn().click();
    await settle();
    expect(txt(q('form.add .field-err'))).toBe('email must be at most 254 characters after normalization');
    expect(field().getAttribute('aria-invalid')).toBe('true');
  });

  it('an add that fails without a refusal says so and does not mark the address', async () => {
    answer(`POST ${CO}`, new TypeError('offline'));
    await open();
    type('maja@uni.dk');
    addBtn().click();
    await settle();
    expect(txt(q('form.add .field-err'))).toBe('Could not reach server. Check your connection.');
    expect(field().getAttribute('aria-invalid')).toBeNull();
    expect(field().value).toBe('maja@uni.dk');
  });

  it('while a request runs the field is readonly, Add co-admin is loading and no button is disabled', async () => {
    const wait = held();
    answer(`POST ${CO}`, wait.promise);
    await open();
    type('maja@uni.dk');
    addBtn().focus();
    addBtn().click();
    await settle();
    expect(field().readOnly).toBe(true);
    expect(addBtn().getAttribute('aria-busy')).toBe('true');
    expect(all('button:disabled')).toEqual([]);
    expect(all('input:disabled')).toEqual([]);
    expect(all('button[data-action="remove-co-admin"]').map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    expect(all('button[data-action="remove-co-admin"]').map((b) => b.title)).toEqual(Array(2).fill('Wait for the request to finish'));
    expect(document.activeElement).toBe(addBtn());                     // focus stays where it was

    // Each handler returns at once.
    addBtn().click();
    removeBtn(LARS.id)!.click();
    closeX().click();
    await settle();
    expect(calls('POST').length).toBe(1);
    expect(question()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    wait.release(jres(list([LARS, NEW, MAJA]), 201));
    await settle();
    expect(field().readOnly).toBe(false);
    expect(addBtn().getAttribute('aria-busy')).toBeNull();
    expect(all('button[data-action="remove-co-admin"]').map((b) => b.getAttribute('aria-disabled'))).toEqual([null, null, null]);
    expect(all('button[data-action="remove-co-admin"]').map((b) => b.title)).toEqual(['', '', '']);
    expect(coLines().length).toBe(3);
  });

  it('at twenty co-admins the field is readonly and the line says why', async () => {
    const twenty = Array.from({ length: 20 }, (_, i): CourseAdminPerson =>
      ({ id: 100 + i, email: `p${i}@uni.dk`, full_name: null, is_disabled: false, has_signed_in: true }));
    saved = list(twenty);
    await open();
    expect(field().readOnly).toBe(true);
    expect(addBtn().getAttribute('aria-disabled')).toBe('true');
    expect(addBtn().disabled).toBe(false);
    const note = q('.add-note')!;
    expect(txt(note)).toBe('A course can have at most 20 co-admins');
    expect(field().getAttribute('aria-describedby')).toBe(note.id);
    type('maja@uni.dk');                                               // jsdom lets a readonly field take a value
    addBtn().click();
    await settle();
    expect(calls('POST')).toEqual([]);
    expect(coItems().length).toBe(20);
    // One removal frees the field again.
    removeBtn(100)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expect(coItems().length).toBe(19);
    expect(field().readOnly).toBe(false);
    expect(q('.add-note')).toBeNull();
  });

  it('nineteen co-admins leave the field open', async () => {
    saved = list(Array.from({ length: 19 }, (_, i): CourseAdminPerson =>
      ({ id: 100 + i, email: `p${i}@uni.dk`, full_name: null, is_disabled: false, has_signed_in: true })));
    await open();
    expect(field().readOnly).toBe(false);
    expect(q('.add-note')).toBeNull();
  });
});

describe('CourseAdminsModal: access lost', () => {
  it('a 403 on add leaves the server sentence alone with Close; closing reports access lost', async () => {
    answer(`POST ${CO}`, refused(403, MAIN_ONLY));
    await open();
    type('maja@uni.dk');
    addBtn().click();
    await settle();
    expectLost(MAIN_ONLY);
    button('Close')!.click();
    expect(onClose.mock.calls).toEqual([[true]]);
  });

  it('a 403 on remove closes the question and does the same', async () => {
    answer(`DELETE ${CO}/${LARS.id}`, refused(403, 'Course admin access required'));
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expectLost('Course admin access required');
    closeX().click();
    expect(onClose.mock.calls).toEqual([[true]]);
  });

  it.each([[403, 'Course admin access required'], [404, 'Course not found']])('a %i on the load does the same', async (status, sentence) => {
    answer(`GET ${ADMINS}`, refused(status, sentence));
    await open();
    expectLost(sentence);
    expect(button('Try again')).toBeNull();
    esc(button('Close')!);
    expect(onClose.mock.calls).toEqual([[true]]);
  });

  it('a 404 on add does the same', async () => {
    answer(`POST ${CO}`, refused(404, 'Course not found'));
    await open();
    type('maja@uni.dk');
    addBtn().click();
    await settle();
    expectLost('Course not found');
  });

  it('a refusal on the list loaded again after a removal does the same', async () => {
    await open();
    answer(`GET ${ADMINS}`, refused(403, MAIN_ONLY));
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    expectLost(MAIN_ONLY);
  });
});

describe('CourseAdminsModal: closing', () => {
  it('an ordinary close reports false', async () => {
    await open();
    closeX().click();
    expect(onClose.mock.calls).toEqual([[false]]);
  });

  it('Esc closes and reports false', async () => {
    await open(false);
    esc(closeX());
    expect(onClose.mock.calls).toEqual([[false]]);
  });

  it('a close while the list still loads reports false', async () => {
    const wait = held();
    answer(`GET ${ADMINS}`, wait.promise);
    await open(true, false);
    closeX().click();
    expect(onClose.mock.calls).toEqual([[false]]);
    wait.release(jres(saved));
  });

  it('a dialog that goes while a removal runs loads nothing more', async () => {
    const wait = held();
    answer(`DELETE ${CO}/${LARS.id}`, wait.promise);
    await open();
    removeBtn(LARS.id)!.click();
    flushSync();
    confirmBtn().click();
    await settle();
    unmount(cmp!);                                                      // the page took the dialog away
    cmp = null;
    wait.release(jres(undefined, 204));
    await settle();
    expect(calls('GET').length).toBe(1);
  });
});
