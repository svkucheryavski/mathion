import { describe, it, expect, afterEach, vi } from 'vitest';
import { QuizServer, applyBoardWrite, q, board, mkVersion, renderQuiz, cleanup, settle, cards, topPanel, byName, typeInto, press, text, toastTexts, CHANGED } from './support/quizHarness.svelte';
import { ANSWER_FIRST, FORBIDDEN_TITLE, WAIT_TITLE } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import type { AuthorBoard, AuthorZone } from '../lib/dnd/authoring';

afterEach(cleanup);

const Z1 = 'zaaaaaaa1';
const Z2 = 'zaaaaaaa2';
const ZONE1: AuthorZone = { key: Z1, label: 'Lungs', description: '', x: 1000, y: 1000, w: 2000, h: 2000 };
const ZONE2: AuthorZone = { key: Z2, label: '', description: 'The right side', x: 6000, y: 5000, w: 3000, h: 2500 };
const server = (over: Partial<AuthorBoard> = {}) =>
  new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [ZONE1, ZONE2], ...over }) })]);
// A board that can be published: the picture is a course file and one item has a zone.
function publishable() {
  const item = { key: 'iaaaaaaa1', text: 'Air', text_html: 'Air', zones: [Z1], right: '', right_html: '', wrong: '', wrong_html: '' };
  const s = server({ background: { file: 'map.png', description: '' }, items: [item] });
  s.assets = [{ id: 1, filename: 'map.png' }];
  return s;
}

const card = () => cards()[0]!;
const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
const field = <T extends HTMLElement = HTMLInputElement>(name: string) =>
  topPanel().querySelector<T>(`.zones-panel [name="${name}"]`)!;
const nums = () => ['left', 'top', 'width', 'height'].map((n) => field(n).value);
const dialogOpen = () => !!document.querySelector('section.modal-panel .zones-dialog');
const click = async (el: HTMLElement | null | undefined) => { el!.click(); await settle(); };
const save = () => click(byName(topPanel(), 'Save'));
// Typed, then applied with Enter (blur applies too).
function enter(name: string, value: string) {
  const el = field(name);
  el.focus();
  typeInto(el, value);
  press(el, 'Enter');
}

describe('ZonesModal: the zones dialog with fields', () => {
  it('add zone opens the dialog with a 20 by 15 zone in the middle, selected', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('.zones-panel .zones-name'))).toBe('Zone 3');
    expect(nums()).toEqual(['40', '42.5', '20', '15']);
    expect(field('label').value).toBe('');
    const radios = [...topPanel().querySelectorAll<HTMLInputElement>('input[name="zone"]')];
    expect(radios.map((r) => r.checked)).toEqual([false, false, true]);
    await save();
    const body = boardWrites(s)[0]!.body as { part: string; before: AuthorZone[]; value: AuthorZone[] };
    expect(body.part).toBe('zones');
    expect(body.before).toEqual([ZONE1, ZONE2]);
    expect(body.value.slice(0, 2)).toEqual([ZONE1, ZONE2]);
    expect(body.value[2]).toMatchObject({ label: '', description: '', x: 4000, y: 4250, w: 2000, h: 1500 });
    expect(body.value[2]!.key).toMatch(/^z[a-z0-9]{8}$/);
    expect(dialogOpen()).toBe(false);
    expect(s.questions[0]!.board!.zones).toHaveLength(3);
  });

  it('edit zone opens with that zone selected', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    expect(text(topPanel().querySelector('.zones-panel .zones-name'))).toBe('Zone 2');
    expect(nums()).toEqual(['60', '50', '30', '25']);
    expect(field<HTMLTextAreaElement>('description').value).toBe('The right side');
    const radios = [...topPanel().querySelectorAll<HTMLInputElement>('input[name="zone"]')];
    expect(radios.map((r) => r.checked)).toEqual([false, true]);
    // The list picks another zone by keyboard.
    await click(radios[0]);
    expect(nums()).toEqual(['10', '10', '20', '20']);
    expect(field('label').value).toBe('Lungs');
  });

  it('arrange zones opens with nothing selected', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    expect(dialogOpen()).toBe(true);
    expect(topPanel().querySelector('.zones-panel [name="left"]')).toBeNull();
    const radios = [...topPanel().querySelectorAll<HTMLInputElement>('input[name="zone"]')];
    expect(radios.map((r) => r.checked)).toEqual([false, false]);
  });

  it('typed percents are clamped as the server does', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '95');
    expect(nums()).toEqual(['95', '10', '5', '20']);
    enter('width', '20');
    expect(nums()).toEqual(['95', '10', '5', '20']);
    expect(text(topPanel().querySelector('.zones-note'))).toContain('inside the picture');
    enter('width', 'abc');
    expect(field('width').value).toBe('5');
    expect(text(topPanel().querySelector('.zones-note'))).toContain('"abc" is not a number');
    // A decimal comma is not a number either, and says so.
    enter('top', '12,5');
    expect(field('top').value).toBe('10');
    expect(text(topPanel().querySelector('.zones-note'))).toContain('"12,5" is not a number');
    // Blur applies too.
    const top = field('top');
    top.focus();
    typeInto(top, '12.345');
    top.blur();
    await settle();
    expect(field('top').value).toBe('12.35');
    await save();
    expect((boardWrites(s)[0]!.body as { value: AuthorZone[] }).value[0]).toEqual({ ...ZONE1, x: 9500, y: 1235, w: 500 });
  });

  it('a label and a description save with the zones', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    typeInto(field('label'), '  Heart ');
    typeInto(field<HTMLTextAreaElement>('description'), 'Left of the lungs');
    expect(text(topPanel().querySelectorAll('input[name="zone"]')[1]!.closest('label'))).toBe('Zone 2, Heart');
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'zones', before: [ZONE1, ZONE2],
      value: [ZONE1, { ...ZONE2, label: 'Heart', description: 'Left of the lungs' }],
    }]);
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-zones'))).toContain('Zone 2, Heart');
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 2'));
  });

  it('an unchanged dialog closes without a request', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '10');
    typeInto(field('label'), 'Lungs ');
    await save();
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('a stale zones save reloads the board', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    // Another tab moved zone 2 meanwhile.
    s.questions[0]!.board!.zones[1] = { ...ZONE2, x: 100 };
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('Someone else changed this board meanwhile.');
    expect(dialogOpen()).toBe(true);
    expect(field('label').value).toBe('Mine');
    await save();
    expect(boardWrites(s).map((c) => c.body)[1]).toEqual({
      part: 'zones', before: [ZONE1, { ...ZONE2, x: 100 }],
      value: [{ ...ZONE1, label: 'Mine' }, { ...ZONE2, x: 100 }],
    });
    expect(dialogOpen()).toBe(false);
  });
});

describe('ZonesModal: the card controls', () => {
  it('+ Add zone stops at 30 zones and says why', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}` }));
    await renderQuiz(server({ zones: many }));
    const add = byName(card(), 'Add zone to question 1')!;
    expect(add.disabled).toBe(true);
    expect(add.title).toBe('At most 30 zones');
  });

  it('a published block has no + Add zone, but Arrange and the zone pencils stay', async () => {
    const s = publishable();
    await renderQuiz(s, { version: { state: 'published' } });
    expect(byName(card(), 'Add zone to question 1')).toBeUndefined();
    expect(byName(card(), 'Arrange zones of question 1')).toBeDefined();
    await click(byName(card(), 'Edit zone 1'));
    enter('width', '25');
    await save();
    expect((boardWrites(s)[0]!.body as { value: AuthorZone[] }).value[0]).toEqual({ ...ZONE1, w: 2500 });
  });

  it('an archived version shows the zones without controls', async () => {
    await renderQuiz(server(), { version: { state: 'archived' } });
    expect(byName(card(), 'Arrange zones of question 1')).toBeUndefined();
    expect(byName(card(), 'Edit zone 1')).toBeUndefined();
    expect(byName(card(), 'Add zone to question 1')).toBeUndefined();
  });

  it('focus: a saved new zone goes to its pencil; Cancel on an untouched one closes without asking', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Add zone to question 1'));
    await click(byName(card(), 'Add zone to question 1'));
    await save();
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 3'));
    await click(byName(card(), 'Arrange zones of question 1'));
    await click(byName(topPanel(), 'Cancel'));
    expect(document.activeElement).toBe(byName(card(), 'Arrange zones of question 1'));
  });

  it('a typed value not yet applied still asks before Escape throws it away', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    press(left, 'Escape');
    await settle();
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('footer.modal-foot'))).toContain('Discard');
  });

  it('a typed value not yet applied counts as unsaved work for leaving the page', async () => {
    const r = await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    expect(r.registry().isAnyDirty()).toBe(false);
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    expect(r.registry().isAnyDirty()).toBe(true);
    // Typed back to the shown value: nothing to lose.
    typeInto(left, '10');
    expect(r.registry().isAnyDirty()).toBe(false);
  });

  it('a changed zone asks before Cancel throws it away', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '30');
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('footer.modal-foot'))).toContain('Discard');
  });
});

describe('ZonesModal: review t5 Opus r1', () => {
  // A stored label may carry spaces (an uploaded archive): the server does not trim zone texts.
  const SPACED: AuthorZone = { ...ZONE1, label: 'Lungs ' };

  it('an untouched zone whose stored label has spaces is no change', async () => {
    const s = server({ zones: [SPACED, ZONE2] });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    await save();
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('after a stale Save, an untouched spaced zone takes the stored version', async () => {
    const s = server({ zones: [SPACED, ZONE2] });
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.zones[0] = { ...SPACED, x: 100 };
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('Someone else changed this board meanwhile.');
    await save();
    expect((boardWrites(s)[1]!.body as { value: AuthorZone[] }).value[0]).toEqual({ ...ZONE1, x: 100 });
  });

  it('a new zone leaves the dialog when the block is published meanwhile; the other edits still save', async () => {
    const s = publishable();
    const r = await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    const name = field('label');
    name.focus();
    typeInto(name, 'New one');
    await click(topPanel().querySelectorAll<HTMLInputElement>('input[name="zone"]')[0]);
    typeInto(field('label'), 'Heart');
    // Focus on the new zone's radio, which goes.
    const radios = () => [...topPanel().querySelectorAll<HTMLInputElement>('input[name="zone"]')];
    await click(radios()[2]);
    radios()[2]!.focus();
    r.props.modal.version = mkVersion({ state: 'published' });
    r.props.modal.perms = versionPermissions(r.props.modal.version);
    r.props.modal.block = { published_at: '2026-12-03T10:00:00Z' };
    await settle();
    expect(radios()).toHaveLength(2);
    expect(text(topPanel().querySelector('.zones-left-out'))).toContain('new zone was left out');
    expect(topPanel().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'zones', before: [ZONE1, ZONE2], value: [{ ...ZONE1, label: 'Heart' }, ZONE2],
    }]);
    expect(dialogOpen()).toBe(false);
  });
});

const BOARD = /\/board$/;
const STALE = 'Someone else changed this board meanwhile.';
const radios = () => [...topPanel().querySelectorAll<HTMLInputElement>('input[name="zone"]')];
const note = () => text(topPanel().querySelector('.zones-panel .zones-note')) || null;
const alertText = () => text(topPanel().querySelector('[role="alert"]'));
const foot = () => topPanel().querySelector<HTMLElement>('footer.modal-foot')!;
const inert = () => topPanel().querySelector('.modal-body')!.hasAttribute('inert');
const boxes = () => [...topPanel().querySelectorAll<HTMLElement>('.zones-pic .board-zone')];
const place = (b: HTMLElement) => [b.style.left, b.style.top, b.style.width, b.style.height].join(' ');
const marked = () => boxes().map((b) => b.classList.contains('selected'));
const values = (s: QuizServer) => boardWrites(s).map((c) => (c.body as { value: AuthorZone[] }).value);
const ctrlS = async (el: Element, more: KeyboardEventInit = {}) => { const e = press(el, 's', { ctrlKey: true, ...more }); await settle(); return e; };
type Rendered = Awaited<ReturnType<typeof renderQuiz>>;
async function turn(r: Rendered, state: 'published' | 'archived') {
  r.props.modal.version = mkVersion({ state });
  r.props.modal.perms = versionPermissions(r.props.modal.version);
  r.props.modal.block = { published_at: '2026-12-03T10:00:00Z' };
  await settle();
}

describe('ZonesModal: review t5 Fable r1, the fields and the picture', () => {
  it('the large picture follows the fields and marks the selected zone', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    expect(boxes().map(place)).toEqual(['10% 10% 20% 20%', '60% 50% 30% 25%']);
    expect(marked()).toEqual([true, false]);
    enter('left', '30');
    expect(place(boxes()[0]!)).toBe('30% 10% 20% 20%');
    await click(radios()[1]);
    expect(marked()).toEqual([false, true]);
  });

  it('the notes: an empty entry, an entry that moves another side, and what clears a note', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '');
    expect([field('left').value, note()]).toEqual(['10', 'Type a percent such as 12.5. Left stays 10.']);
    // A good entry clears the note.
    enter('left', '15');
    expect(note()).toBeNull();
    // Left 90 leaves room for a width of 10 only.
    enter('left', '90');
    expect(nums()).toEqual(['90', '10', '10', '20']);
    expect(note()).toBe('A zone stays inside the picture, each side at least 1 %: the numbers were adjusted.');
    // Choosing another zone clears it.
    await click(radios()[1]);
    expect(note()).toBeNull();
  });

  it('a refused entry leaves nothing unsaved: Cancel closes without asking', async () => {
    const r = await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    const left = field('left');
    left.focus();
    typeInto(left, 'abc');
    expect(r.registry().isAnyDirty()).toBe(true);
    press(left, 'Enter');
    expect(r.registry().isAnyDirty()).toBe(false);
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('Ctrl+S in a percent field saves the typed value', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    expect((await ctrlS(left)).defaultPrevented).toBe(true);
    expect(values(s)).toEqual([[{ ...ZONE1, x: 3000 }, ZONE2]]);
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 1'));
  });

  it('Escape applies a typed percent before it asks; Cancel on the question goes back to ×', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    press(left, 'Escape');
    await settle();
    expect(place(boxes()[0]!)).toBe('30% 10% 20% 20%');
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Close'));
    expect(field('left').value).toBe('30');
  });

  it('Escape with only a refused entry closes without asking', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    const left = field('left');
    left.focus();
    typeInto(left, '12,5');
    press(left, 'Escape');
    await settle();
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 1'));
  });

  it('a label of spaces only is no label; a description is trimmed; the fields carry the server limits', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    expect(text(topPanel().querySelector('h2'))).toBe('Zones · question 1');
    expect([field('label').maxLength, field<HTMLTextAreaElement>('description').maxLength]).toEqual([200, 500]);
    typeInto(field('label'), '   ');
    typeInto(field<HTMLTextAreaElement>('description'), '  Upper part ');
    expect(radios()[0]!.closest('label')!.textContent!.trim()).toBe('Zone 1');
    await save();
    expect(values(s)).toEqual([[{ ...ZONE1, label: '', description: 'Upper part' }, ZONE2]]);
  });

  it('the list says when there are no zones, or none is chosen', async () => {
    await renderQuiz(server({ zones: [] }));
    await click(byName(card(), 'Arrange zones of question 1'));
    expect(text(topPanel().querySelector('.zones-list'))).toBe('Zones No zones yet.');
    expect(text(topPanel().querySelector('.zones-panel'))).toBe('');
    await click(byName(topPanel(), 'Cancel'));
    cleanup();
    await renderQuiz(server());
    await click(byName(card(), 'Arrange zones of question 1'));
    expect(text(topPanel().querySelector('.zones-panel'))).toBe('Choose a zone in the list to change it.');
  });

  it('the dialog opens on the label of its zone, or on the list', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 2'));
    expect(document.activeElement).toBe(field('label'));
    await click(byName(topPanel(), 'Cancel'));
    await click(byName(card(), 'Arrange zones of question 1'));
    expect(document.activeElement).toBe(radios()[0]);
  });
});

describe('ZonesModal: review t5 Fable r1, closing and saving', () => {
  it('Cancel on the question goes back to Cancel; Discard and an unchanged Save go back to the pencil', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 2'));
    typeInto(field('label'), 'Heart');
    await click(byName(topPanel(), 'Cancel'));
    expect(inert()).toBe(true);
    await click(byName(foot(), 'Cancel'));
    expect(inert()).toBe(false);
    expect(document.activeElement).toBe(byName(topPanel(), 'Cancel'));
    await click(byName(topPanel(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 2'));
    await click(byName(card(), 'Edit zone 1'));
    await save();
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Edit zone 1'));
  });

  it('while saving, the dialog and the card hold still', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    byName(topPanel(), 'Cancel')!.focus();
    await ctrlS(byName(topPanel(), 'Cancel')!);
    // Focus left Cancel before it was disabled.
    expect(document.activeElement).toBe(field('label'));
    expect(['Cancel', 'Close'].map((n) => byName(topPanel(), n)!.disabled)).toEqual([true, true]);
    const busy = foot().querySelector<HTMLButtonElement>('button[aria-busy="true"]')!;
    expect([text(busy), busy.disabled]).toEqual(['Save', false]);
    expect(['label', 'description', 'left', 'top', 'width', 'height'].map((n) => field(n).readOnly)).toEqual(Array(6).fill(true));
    expect(radios().map((r) => r.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    radios()[1]!.click();
    await settle();
    expect([radios()[1]!.checked, text(topPanel().querySelector('.zones-name')), field('label').value]).toEqual([false, 'Zone 1', 'Mine']);
    // A second Ctrl+S and Escape do nothing.
    await ctrlS(field('label'));
    press(field('label'), 'Escape');
    await settle();
    expect([boardWrites(s).length, dialogOpen(), foot().querySelector('.inline-confirm')]).toEqual([1, true, null]);
    for (const name of ['Arrange zones of question 1', 'Edit zone 1', 'Add zone to question 1', 'Delete question 1']) {
      const b = byName(card(), name)!;
      expect([name, b.disabled, b.title]).toEqual([name, true, WAIT_TITLE]);
    }
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
    expect(values(s)).toEqual([[{ ...ZONE1, label: 'Mine' }, ZONE2]]);
  });

  it('Ctrl+S on × moves focus to the label before × is disabled', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    byName(topPanel(), 'Close')!.focus();
    await ctrlS(byName(topPanel(), 'Close')!);
    expect(document.activeElement).toBe(field('label'));
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('a save that fails shows its message and takes lost focus to the label; the next try clears the message', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    byName(topPanel(), 'Save')!.click();
    await settle();
    (document.activeElement as HTMLElement).blur();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect([dialogOpen(), alertText()]).toEqual([true, 'made-up refusal']);
    expect(document.activeElement).toBe(field('label'));
    const again = s.hold('PATCH', BOARD);
    byName(topPanel(), 'Save')!.click();
    await settle();
    expect(alertText()).toBeNull();
    again.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('a save that fails after the window closed is still reported', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    byName(topPanel(), 'Save')!.click();
    await settle();
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });

  it('a stale save after the window closed says it was not saved', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    byName(topPanel(), 'Save')!.click();
    await settle();
    r.closeModal();
    gate.fail(409, 'Someone else changed this meanwhile.');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['Not saved: someone else changed this board meanwhile.']);
  });

  it('while "Keep mine" waits, the card says to answer first; Keep mine sends the same zones again', async () => {
    const s = server();
    s.refuseNext('PATCH', BOARD, 8);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    await save();
    expect(text(foot())).toContain(CHANGED);
    expect([byName(card(), 'Edit zone 1')!.title, inert(), r.anyDirty()]).toEqual([ANSWER_FIRST, true, 'true']);
    await click(byName(foot(), 'Keep mine'));
    const mine = [{ ...ZONE1, label: 'Mine' }, ZONE2];
    expect(values(s)).toEqual([mine, mine]);
  });

  it('Ctrl+S: not with Shift, not from the window underneath, not while the question is open; from loose focus it saves', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    await ctrlS(field('label'), { shiftKey: true });
    await ctrlS(card());
    await click(byName(topPanel(), 'Cancel'));
    await ctrlS(byName(foot(), 'Cancel')!);
    expect([boardWrites(s).length, text(foot())]).toEqual([0, 'Discard unsaved changes? Discard Cancel']);
    await click(byName(foot(), 'Cancel'));
    (document.activeElement as HTMLElement).blur();
    await ctrlS(document.body);
    expect(values(s)).toEqual([[{ ...ZONE1, label: 'Mine' }, ZONE2]]);
  });
});

describe('ZonesModal: review t5 Fable r1, rights lost while open', () => {
  it('an archived version disables Save, takes focus off it and stops Ctrl+S', async () => {
    const s = server();
    const r = await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    const b = byName(topPanel(), 'Save')!;
    b.focus();
    await turn(r, 'archived');
    expect([b.disabled, b.title]).toEqual([true, FORBIDDEN_TITLE]);
    expect(document.activeElement).toBe(field('label'));
    await ctrlS(field('label'));
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, true]);
  });

  it('focus on Cancel, or on the open question, stays where it is', async () => {
    const r = await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    const cancel = byName(topPanel(), 'Cancel')!;
    cancel.focus();
    await turn(r, 'archived');
    expect(document.activeElement).toBe(cancel);
    cleanup();
    const r2 = await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    await click(byName(topPanel(), 'Cancel'));
    const asked = byName(foot(), 'Cancel')!;
    expect(document.activeElement).toBe(asked);
    await turn(r2, 'archived');
    expect(document.activeElement).toBe(asked);
  });

  it('a block published meanwhile: focus in the new zone\'s fields goes to the selected zone, else the first', async () => {
    const r = await renderQuiz(publishable());
    await click(byName(card(), 'Add zone to question 1'));
    expect(document.activeElement).toBe(field('label'));
    await turn(r, 'published');
    expect(radios()).toHaveLength(2);
    expect(document.activeElement).toBe(radios()[0]);
    cleanup();
    const r2 = await renderQuiz(publishable());
    await click(byName(card(), 'Add zone to question 1'));
    await click(radios()[1]);
    radios()[2]!.focus();
    await turn(r2, 'published');
    expect(document.activeElement).toBe(radios()[1]);
  });
});

describe('ZonesModal: review t5 Fable r1, a stale Save', () => {
  it('keeps and then sends a new zone', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'New one');
    s.questions[0]!.board!.zones[1] = { ...ZONE2, x: 100 };
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['Zone 1, Lungs', 'Zone 2', 'Zone 3, New one']);
    expect(radios().map((r) => r.checked)).toEqual([false, false, true]);
    await save();
    const sent = values(s)[1]!;
    expect(sent.slice(0, 2)).toEqual([ZONE1, { ...ZONE2, x: 100 }]);
    expect(sent[2]).toMatchObject({ label: 'New one', x: 4000, y: 4250 });
    expect(dialogOpen()).toBe(false);
  });

  it('does not double a new zone that was stored meanwhile', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'New one');
    const key = radios()[2]!.value;
    s.questions[0]!.board!.zones = [ZONE1, { ...ZONE2, x: 100 }, { key, label: 'Stored', description: '', x: 4000, y: 4250, w: 2000, h: 1500 }];
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['Zone 1, Lungs', 'Zone 2', 'Zone 3, New one']);
  });

  it('a 31st zone after a stale reload leaves the list with a note; the other edits still save', async () => {
    const many = Array.from({ length: 29 }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}` }));
    const s = server({ zones: many });
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    await click(radios()[0]);
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.zones.push({ ...ZONE1, key: 'zbbbbbbbb' });
    await save();
    expect([radios().length, alertText()]).toEqual([30, expect.stringContaining(STALE)]);
    expect(text(topPanel().querySelector('.zones-left-out'))).toContain('at most 30 zones');
    await save();
    expect(dialogOpen()).toBe(false);
    expect(s.questions[0]!.board!.zones).toHaveLength(30);
    expect(s.questions[0]!.board!.zones[0]!.label).toBe('Mine');
  });

  it('drops a zone deleted elsewhere, though it was changed here; focus then falls back to Arrange', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.zones = [{ ...ZONE2, x: 100 }];
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['Zone 1']);
    expect(radios()[0]!.checked).toBe(false);
    await click(byName(topPanel(), 'Cancel'));
    if (dialogOpen()) await click(byName(foot(), 'Discard'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(card(), 'Arrange zones of question 1'));
  });
});

// A mouse press on a button: the pointer goes down, the field loses focus, then the click lands.
async function mouse(b: HTMLElement, from?: HTMLElement) {
  b.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  from?.blur();
  b.click();
  await settle();
}

describe('ZonesModal: review t5 Fable r1, fixes', () => {
  it('I-1: Ctrl+S on a refused entry shows it and sends nothing; Ctrl+S again goes on', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    const top = field('top');
    top.focus();
    typeInto(top, '12,5');
    await ctrlS(top);
    expect([dialogOpen(), boardWrites(s).length, field('top').value]).toEqual([true, 0, '10']);
    expect(note()).toContain('"12,5" is not a number');
    expect(document.activeElement).toBe(field('top'));
    await ctrlS(field('top'));
    expect(values(s)).toEqual([[{ ...ZONE1, label: 'Mine' }, ZONE2]]);
    expect(dialogOpen()).toBe(false);
  });

  it('I-1: a mouse click on Save right after a refused entry shows it; the next click goes on', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    const top = field('top');
    top.focus();
    typeInto(top, '12,5');
    await mouse(byName(topPanel(), 'Save')!, top);
    expect([dialogOpen(), boardWrites(s).length]).toEqual([true, 0]);
    expect(note()).toContain('"12,5" is not a number');
    expect(document.activeElement).toBe(field('top'));
    // Nothing changed: the next Save closes without a request. A plain click, as Enter on Save gives.
    await save();
    expect([dialogOpen(), boardWrites(s).length]).toEqual([false, 0]);
  });

  it('I-1: an entry Save itself adjusts is shown before it is sent', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    const width = field('width');
    width.focus();
    typeInto(width, '200');
    await ctrlS(width);
    expect([dialogOpen(), boardWrites(s).length]).toEqual([true, 0]);
    expect(nums()).toEqual(['10', '10', '90', '20']);
    expect(note()).toContain('the numbers were adjusted');
    await ctrlS(field('width'));
    expect(values(s)).toEqual([[{ ...ZONE1, w: 9000 }, ZONE2]]);
  });

  it('I-1: an entry refused before the Save was pressed does not stop it', async () => {
    const s = server();
    await renderQuiz(s);
    // Refused when the author clicked into Label; then Ctrl+S from there.
    await click(byName(card(), 'Edit zone 1'));
    const top = field('top');
    top.focus();
    typeInto(top, '12,5');
    field('label').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    top.blur();
    field('label').focus();
    typeInto(field('label'), 'Mine');
    expect(note()).toContain('"12,5" is not a number');
    await ctrlS(field('label'));
    expect(values(s)).toEqual([[{ ...ZONE1, label: 'Mine' }, ZONE2]]);
    // Refused on blur; then a mouse click on Save.
    await click(byName(card(), 'Edit zone 2'));
    typeInto(field('label'), 'Heart');
    const left = field('left');
    left.focus();
    typeInto(left, 'abc');
    left.blur();
    await mouse(byName(topPanel(), 'Save')!);
    expect(dialogOpen()).toBe(false);
    expect(values(s)[1]).toEqual([{ ...ZONE1, label: 'Mine' }, { ...ZONE2, label: 'Heart' }]);
  });

  it('M-1: a note stays when a field is left unchanged; a real change clears it', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    const top = field('top');
    top.focus();
    typeInto(top, '12,5');
    top.blur();
    // Tab through Width without typing.
    const width = field('width');
    width.focus();
    width.blur();
    await settle();
    expect(note()).toContain('"12,5" is not a number');
    // The same number typed again changes nothing either.
    width.focus();
    typeInto(width, '20.0');
    press(width, 'Enter');
    expect([field('width').value, note()]).toEqual(['20', expect.stringContaining('"12,5" is not a number')]);
    width.focus();
    typeInto(width, '25');
    press(width, 'Enter');
    expect(note()).toBeNull();
  });

  it('M-2: the note line is always there, empty until there is a note', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    const line = topPanel().querySelector('.zones-panel [role="status"]')!;
    expect(line.textContent).toBe('');
    const left = field('left');
    left.focus();
    typeInto(left, 'abc');
    press(left, 'Enter');
    expect(topPanel().querySelector('.zones-panel [role="status"]')).toBe(line);
    expect(line.textContent).toContain('"abc" is not a number');
  });

  it('M-3: after a stale Save, undoing the own change leaves nothing unsaved', async () => {
    const s = server();
    const r = await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.zones[1] = { ...ZONE2, x: 100 };
    await save();
    expect(alertText()).toContain(STALE);
    expect(r.registry().isAnyDirty()).toBe(true);
    typeInto(field('label'), 'Lungs');
    expect(r.registry().isAnyDirty()).toBe(false);
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('M-3: an untouched new zone left out by a publish is nothing unsaved', async () => {
    const r = await renderQuiz(publishable());
    await click(byName(card(), 'Add zone to question 1'));
    await turn(r, 'published');
    expect(r.registry().isAnyDirty()).toBe(false);
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });
});

describe('ZonesModal: review t5 Fable r2', () => {
  it('a note is brought into view (a dialog with many zones scrolls); the empty line is not', async () => {
    const spy = vi.fn();
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = spy;
    try {
      const s = server();
      await renderQuiz(s);
      await click(byName(card(), 'Edit zone 1'));
      const line = topPanel().querySelector('.zones-panel [role="status"]')!;
      expect(spy.mock.contexts).not.toContain(line);
      // A refused entry, by Tab.
      const top = field('top');
      top.focus();
      typeInto(top, '12,5');
      top.blur();
      await settle();
      expect(spy.mock.contexts.filter((c) => c === line)).toHaveLength(1);
      expect(spy).toHaveBeenLastCalledWith({ block: 'nearest' });
      // Another note, from a Save that stops: into view again.
      const width = field('width');
      width.focus();
      typeInto(width, '200');
      await ctrlS(width);
      expect(dialogOpen()).toBe(true);
      expect(spy.mock.contexts.filter((c) => c === line)).toHaveLength(2);
      // The note goes: nothing to bring into view.
      await click(radios()[1]);
      expect(note()).toBeNull();
      expect(spy.mock.contexts.filter((c) => c === line)).toHaveLength(2);
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('the note about a new zone left out is brought into view', async () => {
    const spy = vi.fn();
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = spy;
    try {
      const r = await renderQuiz(publishable());
      await click(byName(card(), 'Add zone to question 1'));
      typeInto(field('label'), 'New one');
      spy.mockClear();
      await turn(r, 'published');
      expect(spy).toHaveBeenCalledWith({ block: 'nearest' });
      expect(spy.mock.contexts).toContain(topPanel().querySelector('.zones-left-out'));
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('a percent field takes at most 12 characters', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    expect(['left', 'top', 'width', 'height'].map((n) => field(n).maxLength)).toEqual([12, 12, 12, 12]);
  });
});

describe('ZonesModal: review t5 Codex r1', () => {
  it('after a stale reload, typing the old value back is still unsaved work', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.zones[0] = { ...ZONE1, label: 'Elsewhere' };
    await save();
    expect(alertText()).toContain(STALE);
    typeInto(field('label'), 'Lungs');
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('footer.modal-foot'))).toContain('Discard');
  });

  it('archived during a new zone\'s save on an empty board: focus stays in the dialog', async () => {
    const s = server({ zones: [] });
    const r = await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    const gate = s.hold('PATCH', /\/board$/);
    const label = field('label');
    label.focus();
    await ctrlS(label);
    await turn(r, 'archived');
    expect(document.activeElement).not.toBe(document.body);
    expect(topPanel().contains(document.activeElement)).toBe(true);
    gate.release();
    await settle();
  });
});

describe('ZonesModal: review t5 Fable r4', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}` }));

  it('the 30th zone has room: it is listed and saved', async () => {
    const s = server({ zones: many(29) });
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    expect([radios().length, radios()[29]!.checked]).toEqual([30, true]);
    expect(topPanel().querySelector('.zones-left-out')).toBeNull();
    await save();
    expect([dialogOpen(), s.questions[0]!.board!.zones.length]).toEqual([false, 30]);
  });

  it('a new zone that was stored after all is nothing unsaved after the reload', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    const key = radios()[2]!.value;
    // An earlier Save was stored though its answer got lost, and zone 2 changed elsewhere.
    s.questions[0]!.board!.zones = [ZONE1, { ...ZONE2, label: 'Elsewhere' }, { key, label: '', description: '', x: 4000, y: 4250, w: 2000, h: 1500 }];
    await save();
    expect([radios().length, alertText()]).toEqual([3, expect.stringContaining(STALE)]);
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('after a stale reload a new zone that stays keeps focus in its field', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    const label = field('label');
    label.focus();
    typeInto(label, 'New one');
    s.questions[0]!.board!.zones[0] = { ...ZONE1, label: 'Elsewhere' };
    await ctrlS(label);
    expect([radios().length, alertText()]).toEqual([3, expect.stringContaining(STALE)]);
    expect(document.activeElement).toBe(field('label'));
  });

  it('archived with no stored zone: focus goes from the new zone\'s field to Cancel', async () => {
    const r = await renderQuiz(server({ zones: [] }));
    await click(byName(card(), 'Add zone to question 1'));
    expect(document.activeElement).toBe(field('label'));
    await turn(r, 'archived');
    expect(radios()).toHaveLength(0);
    expect(document.activeElement).toBe(byName(topPanel(), 'Cancel'));
  });

  it('a 31st zone left out after Ctrl+S from its field: focus goes to the first zone, not to the dialog itself', async () => {
    const s = server({ zones: many(29) });
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    const label = field('label');
    label.focus();
    typeInto(label, 'New one');
    s.questions[0]!.board!.zones.push({ ...ZONE1, key: 'zbbbbbbbb' });
    await ctrlS(label);
    expect([radios().length, alertText()]).toEqual([30, expect.stringContaining(STALE)]);
    expect(document.activeElement).toBe(radios()[0]);
  });

  it('a new zone that leaves during a save: focus goes to a zone that stays, not to the dialog itself', async () => {
    const s = publishable();
    const r = await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    const gate = s.hold('PATCH', BOARD);
    const label = field('label');
    label.focus();
    await ctrlS(label);
    await turn(r, 'published');
    expect(radios()).toHaveLength(2);
    expect(document.activeElement).toBe(radios()[0]);
    gate.release();
    await settle();
  });
});

describe('ZonesModal: review t5 Codex r2, the harness zones route as the server', () => {
  const stored = () => board({ zones: [ZONE1, ZONE2] });
  it('rounds half to even, as Python round', () => {
    const r = applyBoardWrite(stored(), { part: 'zones', before: [ZONE1, ZONE2], value: [{ ...ZONE1, w: 3420.5 }, { ...ZONE2, w: 2421.5 }] });
    expect('board' in r && r.board!.zones.map((z) => z.w)).toEqual([3420, 2422]);
  });
  it('compares zones by value, whatever the order of their fields', () => {
    const before = [ZONE1, ZONE2].map(({ key, ...rest }) => ({ ...rest, key }));
    const r = applyBoardWrite(stored(), { part: 'zones', before, value: [{ ...ZONE1, label: 'Mine' }] });
    expect('board' in r && r.board!.zones[0]!.label).toBe('Mine');
  });
  it('refuses more than 30 zones in before as a validation list, even when nothing changes', () => {
    const before = Array.from({ length: 31 }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}` }));
    const r = applyBoardWrite(stored(), { part: 'zones', before, value: [ZONE1] });
    expect(['status' in r && r.status, 'detail' in r && Array.isArray(r.detail)]).toEqual([422, true]);
  });
});

describe('ZonesModal: review t5 Fable r6, the harness zones route as the server', () => {
  const stored = () => board({ zones: [ZONE1, ZONE2] });
  const write = (b: AuthorBoard, before: AuthorZone[], value: AuthorZone[]) => applyBoardWrite(b, { part: 'zones', before, value });
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}` }));

  it('rounds each side half to even and keeps the zone inside the picture', () => {
    const r = write(stored(), [ZONE1, ZONE2], [{ ...ZONE1, x: 1000.5, y: 1002.5, w: 2000.5, h: 2002.5 }, { ...ZONE2, x: 9950, y: -20, w: 500, h: 20 }]);
    expect('board' in r && r.board!.zones.map((z) => [z.x, z.y, z.w, z.h])).toEqual([[1000, 1002, 2000, 2002], [9900, 0, 100, 100]]);
  });

  it('refuses more than 30 zones in value as a validation list', () => {
    const r = write(stored(), [ZONE1, ZONE2], many(31));
    expect(['status' in r && r.status, 'detail' in r && Array.isArray(r.detail)]).toEqual([422, true]);
  });

  it('refuses a key sent twice', () => {
    expect(write(stored(), [ZONE1, ZONE2], [ZONE1, { ...ZONE2, key: Z1 }])).toEqual({ status: 422, detail: 'a key appears twice in the board' });
  });

  it('a change already stored is nothing to save, even with an old before', () => {
    expect(write(stored(), [{ ...ZONE1, label: 'Old' }, ZONE2], [ZONE1, ZONE2])).toEqual({ board: null });
  });

  it('stored zones compare by value too, and a zone not sent stays', () => {
    const b = board({ zones: [ZONE1, ZONE2].map(({ key, ...rest }) => ({ ...rest, key })) });
    expect(write(b, [ZONE1, ZONE2], [ZONE1, ZONE2])).toEqual({ board: null });
    const r = write(b, [ZONE1, ZONE2], [{ ...ZONE2, label: 'Mine' }]);
    expect('board' in r && r.board!.zones.map((z) => [z.key, z.label])).toEqual([[Z1, 'Lungs'], [Z2, 'Mine']]);
  });

  it('a 31st zone by the merge is refused as the board check does', () => {
    expect(write(board({ zones: many(30) }), many(30), [ZONE2]))
      .toEqual({ status: 422, detail: 'zones: List should have at most 30 items after validation, not 31' });
  });
});
