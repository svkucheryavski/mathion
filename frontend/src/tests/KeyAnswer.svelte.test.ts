import { describe, it, expect, afterEach } from 'vitest';
import {
  QuizServer, q, mkVersion, renderQuiz, panel, cleanup, settle, cards, byName, typeInto, press, said, toastTexts, text,
  CHANGED,
} from './support/quizHarness.svelte';
import { mark } from './support/mark';
import { KEY_CONFIRM, DISCARD_PROMPT, FORBIDDEN_TITLE, WAIT_TITLE } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import { navigate } from '../lib/router.svelte';

afterEach(cleanup);

const num = (over = {}) => q({ id: 1, type: 'numeric_answer', correct_numeric: 5, precision: 2, ...over });
const txt = (over = {}) => q({ id: 2, type: 'text_answer', correct_text: 'unit vector', ...over });
const pencil = (i = 0) => byName(cards()[i], `Edit the answer to question ${i + 1}`)!;
const input = (i: number, label: string) => cards()[i].querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const qWrites = (s: QuizServer) => s.writes().filter((c) => /^\/api\/questions\/\d+$/.test(c.path));
const line = (i = 0) => text(cards()[i].querySelector('p.key-line'));

describe('Number answer (5d T6)', () => {
  it('opens pre-filled; Enter saves value and decimals in one PATCH; focus returns; "Saved"', async () => {
    const s = new QuizServer([num()]);
    await renderQuiz(s);
    pencil().click();
    await settle();
    expect(input(0, 'Answer').value).toBe('5');
    expect(input(0, 'Decimals').value).toBe('2');
    expect(document.activeElement).toBe(input(0, 'Answer'));
    typeInto(input(0, 'Answer'), '4.5');
    typeInto(input(0, 'Decimals'), '1');
    press(input(0, 'Decimals'), 'Enter');
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ correct_numeric: 4.5, precision: 1 }]);
    expect(line()).toBe('Answer 4.5 · 1 decimal (± 0.05)');
    expect(document.activeElement).toBe(pencil());
    expect(await said()).toBe('Saved');
  });

  it('old data opens with an empty value and 0 decimals', async () => {
    await renderQuiz(new QuizServer([num({ correct_numeric: null, precision: null })]));
    pencil().click();
    await settle();
    expect(input(0, 'Answer').value).toBe('');
    expect(input(0, 'Decimals').value).toBe('0');
  });

  it('"5.0" against a stored 5 with the same decimals closes silently', async () => {
    const s = new QuizServer([num()]);
    await renderQuiz(s);
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '5.0');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(qWrites(s)).toEqual([]);
    expect(cards()[0].querySelector('.key-edit')).toBeNull();
  });

  it('Number key 5.0 over a stored 5 is unchanged', async () => {
    const s = new QuizServer([num(), num({ id: 2 })]);
    await renderQuiz(s);
    pencil(0).click();
    await settle();
    typeInto(input(0, 'Answer'), '5.0');
    typeInto(input(0, 'Decimals'), '02');
    pencil(1).click();
    await settle();
    // Not unsaved work: no D10 question; the other editor opens at once.
    expect(cards()[0].querySelector('.inline-confirm')).toBeNull();
    expect(cards()[0].querySelector('.key-edit')).toBeNull();
    expect(document.activeElement).toBe(input(1, 'Answer'));
    expect(qWrites(s)).toEqual([]);
  });

  it('an unset precision is a change: Enter on the pre-filled 0 sends it', async () => {
    const s = new QuizServer([num({ precision: null })]);
    await renderQuiz(s);
    pencil().click();
    await settle();
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ correct_numeric: 5, precision: 0 }]);
  });

  it('invalid input shows its reason and sends nothing; Esc cancels inside the modal', async () => {
    const s = new QuizServer([num()]);
    const r = await renderQuiz(s);
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), 'abc');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(text(cards()[0].querySelector('.key-err'))).toBe('Not a valid number.');
    typeInto(input(0, 'Answer'), '4');
    typeInto(input(0, 'Decimals'), '11');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(text(cards()[0].querySelector('.key-err'))).toBe('Decimals must be a whole number from 0 to 10.');
    expect(qWrites(s)).toEqual([]);
    expect(press(input(0, 'Answer'), 'Escape').defaultPrevented).toBe(true);
    await settle();
    expect(r.onRequestClose).not.toHaveBeenCalled();
    expect(line()).toBe('Answer 5 · 2 decimals (± 0.005)');
  });

  it('a decimals error marks the Decimals field, not the Answer field', async () => {
    await renderQuiz(new QuizServer([num()]));
    pencil().click();
    await settle();
    typeInto(input(0, 'Decimals'), '11');
    press(input(0, 'Decimals'), 'Enter');
    await settle();
    const err = cards()[0].querySelector('.key-err')!;
    expect(input(0, 'Decimals').getAttribute('aria-invalid')).toBe('true');
    expect(input(0, 'Decimals').getAttribute('aria-describedby')).toBe(err.id);
    expect(input(0, 'Answer').hasAttribute('aria-invalid')).toBe(false);
    expect(input(0, 'Answer').hasAttribute('aria-describedby')).toBe(false);
    typeInto(input(0, 'Answer'), 'abc');
    typeInto(input(0, 'Decimals'), '1');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(input(0, 'Answer').getAttribute('aria-invalid')).toBe('true');
    expect(input(0, 'Decimals').hasAttribute('aria-invalid')).toBe(false);
  });

  it('the ✕ Cancel rings gray in the number and the text key editors (VR-B, call 10)', async () => {
    // A plain Text answer edits in place in a published block (a draft opens the answer dialog).
    await renderQuiz(new QuizServer([num(), txt()]), { version: { state: 'published' } });
    pencil().click(); await settle();
    expect(byName(cards()[0], 'Cancel')!.classList.contains('cancel')).toBe(true);
    byName(cards()[0], 'Cancel')!.click(); await settle();
    pencil(1).click(); await settle();
    expect(byName(cards()[1], 'Cancel')!.classList.contains('cancel')).toBe(true);
  });

  it('while the key saves: the fields are read-only, ✕ waits, the other cards\' edit openers wait', async () => {
    const s = new QuizServer([num(), txt()]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s);
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '6');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(input(0, 'Answer').readOnly).toBe(true);
    expect(byName(cards()[0], 'Cancel')!.disabled).toBe(true);
    expect(pencil(1).disabled).toBe(true);
    expect(pencil(1).title).toBe(WAIT_TITLE);
    hold.release();
    await settle();
    expect(line()).toBe('Answer 6 · 2 decimals (± 0.005)');
    expect(pencil(1).disabled).toBe(false);
  });

  it('a failed save keeps the editor with its values and the error; nothing is re-fetched; no toast', async () => {
    const s = new QuizServer([num()]);
    s.failNext('PATCH', /\/api\/questions\/1$/, 422, 'Out of range');
    await renderQuiz(s);
    const gets = () => s.calls.filter((c) => c.method === 'GET').length;
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '7');
    const before = gets();
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(input(0, 'Answer').value).toBe('7');
    expect(text(cards()[0].querySelector('.key-err'))).toBe('Out of range');
    expect(gets()).toBe(before);
    expect(toastTexts()).toEqual([]);
  });
});

describe('Answer key after a 403/409 (5d T6, R10)', () => {
  it('Number: a 409 on a focused ✓ keeps the values and error, moves focus into the field, and Cancel falls back', async () => {
    const s = new QuizServer([num()]);
    s.failNext('PATCH', /\/api\/questions\/1$/, 409, 'Version is not editable');
    const r = await renderQuiz(s);
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '7');
    const ok = byName(cards()[0], 'Save answer')!;
    ok.focus();
    ok.click();
    await settle();
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    expect(input(0, 'Answer').value).toBe('7');
    expect(text(cards()[0].querySelector('.key-err'))).toBe('Version is not editable');
    expect(byName(cards()[0], FORBIDDEN_TITLE)!.disabled).toBe(true);
    expect(document.activeElement).toBe(input(0, 'Answer'));   // never left on a disabled ✓
    byName(cards()[0], 'Cancel')!.click();
    await settle();
    expect(cards()[0].querySelector('.key-edit')).toBeNull();
    expect(panel().contains(document.activeElement)).toBe(true);
  });
});

// A plain Text answer edits in place only in a published block; a draft opens the answer dialog.
describe('Text answer (5d T6)', () => {
  it('opens with the stored answer and the hint; Enter saves only correct_text', async () => {
    const s = new QuizServer([num(), txt()]);
    await renderQuiz(s, { version: { state: 'published' } });
    pencil(1).click();
    await settle();
    expect(input(1, 'Answer').value).toBe('unit vector');
    expect(text(cards()[1].querySelector('.inline-hint'))).toBe('Case-insensitive, trimmed match.');
    typeInto(input(1, 'Answer'), ' basis ');
    press(input(1, 'Answer'), 'Enter');
    await settle();
    cards()[1].querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ correct_text: 'basis' }]);
    expect(line(1)).toBe('Answer basis');
  });

  it('an empty unset answer closes silently', async () => {
    const s = new QuizServer([txt({ id: 1, correct_text: null })]);
    await renderQuiz(s, { version: { state: 'published' } });
    pencil().click();
    await settle();
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(cards()[0].querySelector('input')).toBeNull();
    expect(qWrites(s)).toEqual([]);
  });
});

describe('Answer key in a published version (5d T6)', () => {
  it('#14 then #6: D10 asks at the dirty Number edit; the key question then asks under the Text field (R52)', async () => {
    const s = new QuizServer([num(), txt()]);
    await renderQuiz(s, { version: { state: 'published' } });
    pencil(0).click();
    await settle();
    typeInto(input(0, 'Answer'), '9');
    pencil(1).click();
    await settle();
    // #14: in place of the Number edit's ✓ and ✕; both its fields are readonly.
    const d10 = cards()[0].querySelector<HTMLElement>('.key-fields .inline-confirm')!;
    expect(text(d10.querySelector('.warning'))).toBe(DISCARD_PROMPT);
    expect(document.activeElement).toBe(d10.querySelector('button.cancel'));
    expect(input(0, 'Answer').readOnly).toBe(true);
    expect(input(0, 'Decimals').readOnly).toBe(true);
    expect(byName(cards()[0], 'Save answer')).toBeUndefined();
    d10.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    expect(cards()[0].querySelector('.key-edit')).toBeNull();
    typeInto(input(1, 'Answer'), 'changed');
    press(input(1, 'Answer'), 'Enter');
    await settle();
    // #6: in the field's message slot, led by its question.
    const key = () => cards()[1].querySelector<HTMLElement>('.inline-field > .ask-slot .inline-confirm');
    expect(key()!.classList.contains('row')).toBe(false);
    expect(text(key()!.querySelector('.warning'))).toBe(`Change the answer key? ${KEY_CONFIRM}`);
    expect(text(key()!.querySelector('button.confirm'))).toBe('Change key');
    expect(cards()[1].querySelector('.inline-hint')).toBeNull();
    expect(document.activeElement).toBe(key()!.querySelector('button.cancel'));
    key()!.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(key()).toBeNull();
    expect(document.activeElement).toBe(input(1, 'Answer'));
    expect(input(1, 'Answer').value).toBe('changed');
    expect(input(1, 'Answer').readOnly).toBe(false);
    expect(qWrites(s)).toEqual([]);
    press(input(1, 'Answer'), 'Enter');
    await settle();
    key()!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    expect(qWrites(s).map((c) => c.body)).toEqual([{ correct_text: 'changed' }]);
    expect(document.activeElement).toBe(pencil(1));
  });

  it('#6: while the key saves the question stays busy; a failed save brings focus back to the field with the error', async () => {
    const s = new QuizServer([txt({ id: 1 })]);
    const hold = s.hold('PATCH', /\/api\/questions\/1$/);
    await renderQuiz(s, { version: { state: 'published' } });
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), 'basis');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    const key = () => cards()[0].querySelector<HTMLElement>('.inline-field > .ask-slot .inline-confirm');
    key()!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    const ok = key()!.querySelector<HTMLButtonElement>('button.confirm')!;
    expect(document.activeElement).toBe(ok);
    expect(ok.getAttribute('aria-busy')).toBe('true');
    expect(input(0, 'Answer').readOnly).toBe(true);
    press(ok, 'Escape');
    expect(key()).not.toBeNull();             // Esc is ignored while busy
    hold.fail(422, 'Nope');
    await settle();
    expect(key()).toBeNull();
    expect(text(cards()[0].querySelector('.inline-err'))).toBe('Nope');
    expect(input(0, 'Answer').value).toBe('basis');
    expect(document.activeElement).toBe(input(0, 'Answer'));   // never a disabled ✓, never <body>
  });

  it('R53: while the key question asks, a navigation is refused and focus returns to it', async () => {
    await renderQuiz(new QuizServer([num()]), { version: { state: 'published' }, page: true });
    pencil(0).click();
    await settle();
    typeInto(input(0, 'Answer'), '9');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    const key = () => cards()[0].querySelector<HTMLElement>('.inline-confirm');
    expect(text(key()!.querySelector('.warning strong'))).toBe('Change the answer key?');
    const before = location.pathname;
    panel().querySelector<HTMLElement>('header.modal-head button[aria-label="Close"]')!.focus();
    await navigate('/key-refused');
    await settle();
    expect(location.pathname).toBe(before);
    expect(panel().querySelector('.modal-body > .ask-slot')).toBeNull();
    expect(document.activeElement).toBe(key()!.querySelector('button.cancel'));
  });

  it('archived: no pencil', async () => {
    await renderQuiz(new QuizServer([num()]), { version: { state: 'archived' } });
    expect(byName(cards()[0], 'Edit the answer to question 1')).toBeUndefined();
  });
});

describe('Answer key — changed elsewhere (overwrite protection P4)', () => {
  const ask = (i = 0) => cards()[i].querySelector<HTMLElement>('.inline-confirm');
  const btn = (k: 'alt' | 'confirm' | 'cancel', i = 0) => ask(i)!.querySelector<HTMLButtonElement>(`button.${k}`)!;
  const labels = (i = 0) => [...(ask(i)?.querySelectorAll<HTMLButtonElement>('.actions button') ?? [])].map((b) => text(b));
  const bases = (s: QuizServer, id: number) => qWrites(s).filter((c) => c.path === `/api/questions/${id}`).map((c) => c.base);
  const textField = () => cards()[0].querySelector<HTMLInputElement>('input.inline-input')!;

  it('Number: a refused key save asks in the field; Keep mine resends with the named number', async () => {
    const s = new QuizServer([num()]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '7');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(text(ask()!.querySelector('.warning'))).toBe(CHANGED);
    expect(labels()).toEqual(['Reload', 'Keep mine', 'Cancel']);
    btn('confirm').click();
    await settle(); await settle();
    expect(bases(s, 1)).toEqual(['4', '8']);
    expect(s.questions[0]!.correct_numeric).toBe(7);
  });

  it('Keep mine waiting for a question move, then the window closes: the key is never sent, and a toast says so', async () => {
    const s = new QuizServer([num(), num({ id: 2 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    const mv = s.hold('POST', /^\/api\/items\/7\/questions\/reorder$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '7');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(text(ask()!.querySelector('.warning'))).toBe(CHANGED);
    byName(cards()[0], 'Move question 1 down')!.click();
    await settle();
    expect(s.calls.some((c) => c.method === 'POST' && c.path.endsWith('/questions/reorder'))).toBe(true);
    const card1 = document.querySelector<HTMLElement>('li.qcard[data-q-id="1"]')!;
    card1.querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    const before = toastTexts().length;
    r.closeModal();
    mv.release();
    await new Promise((res) => setTimeout(res, 120));
    await settle(); await settle();
    expect(bases(s, 1)).toEqual(['4']);
    expect(toastTexts().slice(before)).toEqual(['Not saved: the editor closed before this change was sent.']);
  });

  it('Text: a refused key save; Keep mine resends with the named number', async () => {
    const s = new QuizServer([txt({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { version: { state: 'published' }, item: { change: mark(4) } });
    pencil().click();
    await settle();
    typeInto(textField(), 'unit');
    press(textField(), 'Enter');
    await settle();
    btn('confirm').click();
    await settle();
    expect(text(ask()!.querySelector('.warning'))).toBe(CHANGED);
    btn('confirm').click();
    await settle(); await settle();
    expect(bases(s, 1)).toEqual(['4', '8']);
  });

  it('published: the key question confirmed, the save refused — the question appears in the field; Keep mine resends', async () => {
    const s = new QuizServer([num()]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { version: { state: 'published' }, item: { change: mark(4) } });
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '7');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    expect(text(ask()!.querySelector('.warning'))).toContain(KEY_CONFIRM);
    btn('confirm').click();
    await settle();
    expect(text(ask()!.querySelector('.warning'))).toBe(CHANGED);
    expect(cards()[0].querySelectorAll('.inline-confirm').length).toBe(1);
    btn('confirm').click();
    await settle(); await settle();
    expect(bases(s, 1)).toEqual(['4', '8']);
  });

  it('Cancel on a refused key save keeps the typed key (Number)', async () => {
    const s = new QuizServer([num()]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    pencil().click();
    await settle();
    typeInto(input(0, 'Answer'), '7');
    press(input(0, 'Answer'), 'Enter');
    await settle();
    btn('cancel').click();
    await settle();
    expect(ask()).toBeNull();
    expect(input(0, 'Answer').value).toBe('7');
    expect(document.activeElement).toBe(input(0, 'Answer'));
    expect(bases(s, 1)).toEqual(['4']);
  });

  it('Cancel on a refused key save keeps the typed key (Text)', async () => {
    const s = new QuizServer([txt({ id: 1 })]);
    s.refuseNext('PATCH', /^\/api\/questions\/1$/);
    await renderQuiz(s, { version: { state: 'published' }, item: { change: mark(4) } });
    pencil().click();
    await settle();
    typeInto(textField(), 'unit');
    press(textField(), 'Enter');
    await settle();
    btn('confirm').click();
    await settle();
    btn('cancel').click();
    await settle();
    expect(textField().value).toBe('unit');
    expect(document.activeElement).toBe(textField());
    expect(bases(s, 1)).toEqual(['4']);
  });
});
