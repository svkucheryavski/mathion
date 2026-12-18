import { describe, it, expect, afterEach, vi } from 'vitest';
import { QuizServer, applyBoardWrite, q, board, mkVersion, renderQuiz, cleanup, settle, cards, topPanel, panel, byName, typeInto, press, text, toastTexts, CHANGED } from './support/quizHarness.svelte';
import { ANSWER_FIRST, FORBIDDEN_TITLE, WAIT_TITLE } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import type { AuthorBoard, AuthorZone } from '../lib/dnd/authoring';
import zonesModalSource from '../components/editor/quiz/board/ZonesModal.svelte?raw';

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
  it('a radio sits level with the first line of a wrapped zone name', () => {
    // jsdom has no layout; centre alignment put the radio beside the middle line.
    expect(zonesModalSource).toMatch(/\.zones-choice \{[^}]*\balign-items: baseline;/);
  });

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
    expect(text(topPanel().querySelectorAll('input[name="zone"]')[1]!.closest('label'))).toBe('2. Heart');
    await save();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'zones', before: [ZONE1, ZONE2],
      value: [ZONE1, { ...ZONE2, label: 'Heart', description: 'Left of the lungs' }], picture: { file: 'map.png' },
    }]);
    expect(dialogOpen()).toBe(false);
    expect(text(card().querySelector('.board-zones'))).toContain('2. Heart');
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
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('This board changed meanwhile, maybe by your own earlier Save.');
    expect(dialogOpen()).toBe(true);
    expect(field('label').value).toBe('Mine');
    await save();
    expect(boardWrites(s).map((c) => c.body)[1]).toEqual({
      part: 'zones', before: [ZONE1, { ...ZONE2, x: 100 }],
      value: [{ ...ZONE1, label: 'Mine' }, { ...ZONE2, x: 100 }], picture: { file: 'map.png' },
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
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('This board changed meanwhile, maybe by your own earlier Save.');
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
      part: 'zones', before: [ZONE1, ZONE2], value: [{ ...ZONE1, label: 'Heart' }, ZONE2], picture: { file: 'map.png' },
    }]);
    expect(dialogOpen()).toBe(false);
  });
});

const BOARD = /\/board$/;
const STALE = 'This board changed meanwhile, maybe by your own earlier Save.';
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
    expect(radios()[0]!.closest('label')!.textContent!.trim()).toBe('1.\u00a0no label');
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
    expect(toastTexts()).toEqual(['Not saved: this board changed meanwhile.']);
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
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Lungs', '2. no label', '3. New one']);
    s.questions[0]!.board!.zones[1] = { ...ZONE2, x: 100 };
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Lungs', '2. no label', '3. New one']);
    expect(radios().map((r) => r.checked)).toEqual([false, false, true]);
    await save();
    const sent = values(s)[1]!;
    expect(sent.slice(0, 2)).toEqual([ZONE1, { ...ZONE2, x: 100 }]);
    expect(sent[2]).toMatchObject({ label: 'New one', x: 4000, y: 4250 });
    expect(dialogOpen()).toBe(false);
  });

  it('a refused Save whose reload failed keeps its never-stored new zone on the retry', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'Hill');
    await click(radios()[0]);
    typeInto(field('label'), 'Heart');
    // Elsewhere only zone 1 is renamed, the same way.
    s.questions[0]!.board!.zones[0] = { ...s.questions[0]!.board!.zones[0]!, label: 'Heart' };
    s.failNext('GET', /\/items\/\d+\/questions$/, 500, 'down');
    await save();
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Heart', '2. no label', '3. Hill']);
  });

  it('does not double a new zone stored by its own lost Save; it shows as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'New one');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.zones = values(s)[0]!.map((z) => ({ ...z }));
    lost.fail(500, 'Boom');
    await settle();
    typeInto(field('label'), 'New two');
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Lungs', '2. no label', '3. New one']);
  });

  it('a new zone stored meanwhile by someone else shows their version', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'New one');
    const key = radios()[2]!.value;
    s.questions[0]!.board!.zones = [ZONE1, ZONE2, { key, label: 'Stored', description: '', x: 4000, y: 4250, w: 2000, h: 1500 }];
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Lungs', '2. no label', '3. Stored']);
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

  it('a zone changed here and elsewhere shows the stored version; an edit to another zone stays', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    await click(radios()[1]);
    typeInto(field('label'), 'Right');
    s.questions[0]!.board!.zones[0] = { ...ZONE1, label: 'Theirs', x: 100 };
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Theirs', '2. Right']);
    await click(radios()[0]);
    expect([field('label').value, nums()[0]]).toEqual(['Theirs', '1']);
    await save();
    expect(values(s)[1]).toEqual([{ ...ZONE1, label: 'Theirs', x: 100 }, { ...ZONE2, label: 'Right' }]);
    expect(dialogOpen()).toBe(false);
  });

  it('the selected zone changed elsewhere shows the stored version in its fields and on the picture', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    enter('left', '50');
    s.questions[0]!.board!.zones[0] = { ...ZONE1, label: 'Theirs', x: 100 };
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios()[0]!.checked).toBe(true);
    expect([field('label').value, nums()[0]]).toEqual(['Theirs', '1']);
    expect(place(boxes()[0]!).split(' ')[0]).toBe('1%');
    await save();
    expect(boardWrites(s)).toHaveLength(1);
    expect(dialogOpen()).toBe(false);
  });

  it('a zone sent in a lost Save shows as stored, as does a zone moved elsewhere', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.zones[0] = { ...ZONE1, label: 'Mine' };
    lost.fail(500, 'Boom');
    await settle();
    typeInto(field('label'), 'Mine two');
    s.questions[0]!.board!.zones[1] = { ...ZONE2, x: 100 };
    await save();
    expect(alertText()).toContain(STALE);
    expect(field('label').value).toBe('Mine');
  });

  it('an own lost Save partly undone elsewhere: the undone zone shows as stored, never overwritten', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    await click(radios()[1]);
    typeInto(field('label'), 'Lake');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.zones = values(s)[0]!.map((z) => ({ ...z }));
    lost.fail(500, 'Boom');
    await settle();
    s.questions[0]!.board!.zones[1] = { ...s.questions[0]!.board!.zones[1]!, label: '' };
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Mine', '2. no label']);
  });

  it('two failed Saves: every zone they tried shows as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.zones = values(s)[0]!.map((z) => ({ ...z }));
    lost.fail(500, 'Boom');
    await settle();
    await click(radios()[1]);
    typeInto(field('label'), 'Lake');
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await save();
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Mine', '2. no label']);
  });

  it('an own lost Save plus a zone deleted elsewhere: the sent zone shows as stored, the deleted one drops out', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    const lost = s.hold('PATCH', /\/board$/);
    await save();
    s.questions[0]!.board!.zones = values(s)[0]!.map((z) => ({ ...z }));
    lost.fail(500, 'Boom');
    await settle();
    typeInto(field('label'), 'Mine two');
    s.questions[0]!.board!.zones = [s.questions[0]!.board!.zones[0]!];
    s.questions[0]!.board!.items = s.questions[0]!.board!.items.map((i) => ({ ...i, zones: i.zones.filter((k) => k === s.questions[0]!.board!.zones[0]!.key) }));
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. Mine']);
  });

  it('a note on the selected zone goes when the zone shows the stored version', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '95');
    expect(note()).toContain('adjusted');
    s.questions[0]!.board!.zones[0] = { ...ZONE1, label: 'Theirs' };
    await save();
    expect(alertText()).toContain(STALE);
    expect([field('label').value, nums()[0], note()]).toEqual(['Theirs', '10', null]);
  });

  it('a note on a refused entry goes when its zone shows the stored version', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    typeInto(field('label'), 'Mine');
    await click(radios()[0]);
    enter('left', 'abc');
    expect(note()).toContain('not a number');
    s.questions[0]!.board!.zones[0] = { ...ZONE1, x: 3000 };
    await save();
    expect(alertText()).toContain(STALE);
    expect([nums()[0], note()]).toEqual(['30', null]);
  });

  it('drops a zone deleted elsewhere, though it was changed here; focus then falls back to Arrange', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.zones = [{ ...ZONE2, x: 100 }];
    await save();
    expect(alertText()).toContain(STALE);
    expect(radios().map((r) => text(r.closest('label')))).toEqual(['1. no label']);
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

// ---- Pointer helpers ----
const pic = () => topPanel().querySelector<HTMLElement>('.zones-pic .board-pic')!;
function stub(rect = { left: 0, top: 0, width: 400, height: 200 }) {
  pic().getBoundingClientRect = () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect;
}
// jsdom has no PointerEvent: a MouseEvent with the pointer event's name.
type Extra = { pointerId?: number; buttons?: number; isPrimary?: boolean; pointerType?: string };
async function pointer(target: EventTarget, type: string, x: number, y: number, o: Extra = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: o.buttons ?? (type === 'pointerup' ? 0 : 1) });
  for (const k of ['pointerId', 'isPrimary', 'pointerType'] as const) {
    if (o[k] !== undefined) Object.defineProperty(e, k, { value: o[k] });
  }
  target.dispatchEvent(e);
  await settle();
}
async function drag(from: [number, number], to: [number, number]) {
  await pointer(pic(), 'pointerdown', ...from);
  await pointer(window, 'pointermove', ...to);
  await pointer(window, 'pointerup', ...to);
}
const zonesSent = (s: QuizServer) => (boardWrites(s)[0]!.body as { value: AuthorZone[] }).value;
const escape = async () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
};

describe('ZonesModal: draw, move and resize with the pointer', () => {
  afterEach(() => { document.documentElement.style.removeProperty('--app-zoom'); });

  it('moving or resizing the selected zone clears a note about its numbers', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '');
    expect(note()).toBe('Type a percent such as 12.5. Left stays 10.');
    stub();
    // Zone 1 spans 40..120 x 20..60 on the 400 x 200 picture: its middle moves 40 px right.
    await drag([80, 40], [120, 40]);
    expect([nums(), note()]).toEqual([['20', '10', '20', '20'], null]);
    enter('left', '90');
    expect(note()).toContain('the numbers were adjusted');
    // Its corner resizes it.
    await drag([400, 60], [380, 60]);
    expect(note()).toBeNull();
  });

  it('a note made during a drag goes when the drag moves on, or when Escape puts the zone back', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 100, 40);
    enter('left', '20x');
    expect(note()).toContain('Left stays 15');
    await pointer(window, 'pointermove', 120, 40);
    expect(note()).toBeNull();
    enter('left', '20x');
    expect(note()).toContain('Left stays 20');
    await escape();
    expect([nums(), note()]).toEqual([['10', '10', '20', '20'], null]);
  });

  it('Escape that gives the selection back to another zone drops a note made meanwhile', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 2'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    enter('left', '20x');
    expect(note()).toContain('Left stays 10');
    await escape();
    expect([nums(), note()]).toEqual([['60', '50', '30', '25'], null]);
  });

  it('a drag keeps a note about another zone selected meanwhile from the keyboard', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 2'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 100, 40);
    await click(radios()[1]);
    enter('left', '20x');
    const said = '"20x" is not a number: type a percent such as 12.5, with a point. Left stays 60.';
    expect(note()).toBe(said);
    await pointer(window, 'pointermove', 120, 40);
    expect([nums(), note()]).toEqual([['60', '50', '30', '25'], said]);
    await escape();
    expect([nums(), note()]).toEqual([['60', '50', '30', '25'], said]);
  });

  it('a release where the zone already is keeps a note that is still true', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 100, 40);
    enter('left', '20x');
    await pointer(window, 'pointerup', 100, 40);
    expect([nums(), note()]).toEqual([['15', '10', '20', '20'], '"20x" is not a number: type a percent such as 12.5, with a point. Left stays 15.']);
  });

  it('a short press on the selected zone, which moves nothing, keeps its note', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    enter('left', '');
    stub();
    await drag([80, 40], [81, 40]);
    expect([nums(), note()]).toEqual([['10', '10', '20', '20'], 'Type a percent such as 12.5. Left stays 10.']);
  });

  it('drawing on empty space adds a zone, selected; a second one too', async () => {
    const s = server({ zones: [] });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await drag([40, 20], [120, 80]);
    expect(radios().map((r) => r.checked)).toEqual([true]);
    expect(nums()).toEqual(['10', '10', '20', '30']);
    expect(field('label').value).toBe('');
    // Drawn from the bottom right to the top left.
    await drag([360, 180], [280, 120]);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    expect(nums()).toEqual(['70', '60', '20', '30']);
    await save();
    const sent = zonesSent(s);
    expect(sent.map(({ x, y, w, h, label }) => ({ x, y, w, h, label }))).toEqual([
      { x: 1000, y: 1000, w: 2000, h: 3000, label: '' }, { x: 7000, y: 6000, w: 2000, h: 3000, label: '' }]);
    expect(sent[0]!.key).toMatch(/^z[a-z0-9]{8}$/);
    expect(sent[1]!.key).not.toBe(sent[0]!.key);
  });

  it('a short press draws nothing and clears the selection', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await drag([200, 180], [202, 181]);
    expect(radios()).toHaveLength(2);
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    expect(topPanel().querySelector('.zones-panel [name="left"]')).toBeNull();
  });

  it('a press on a zone selects it; moving it keeps it inside the picture', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 300, 120);
    await pointer(window, 'pointerup', 300, 120);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    expect(nums()).toEqual(['60', '50', '30', '25']);
    // Zone 1 dragged 300 px to the right stops at the right edge, its size kept.
    await drag([80, 40], [380, 40]);
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    expect(nums()).toEqual(['80', '10', '20', '20']);
    await drag([360, 40], [160, 0]);
    expect(nums()).toEqual(['30', '0', '20', '20']);
    await save();
    expect(zonesSent(s)).toEqual([{ ...ZONE1, x: 3000, y: 0 }, ZONE2]);
  });

  it('the corner resizes, not below 1 % and not past the picture', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    expect(pic().querySelectorAll('.board-handle')).toHaveLength(1);
    // The handle is 12 x 12 px inside the corner at (120, 60).
    await drag([118, 58], [-100, -100]);
    expect(nums()).toEqual(['10', '10', '1', '1']);
    await drag([43, 21], [500, 300]);
    expect(nums()).toEqual(['10', '10', '90', '90']);
    await save();
    expect(zonesSent(s)[0]).toEqual({ ...ZONE1, w: 9000, h: 9000 });
  });

  it('the corner of a zone that is not selected moves it', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    stub();
    await drag([118, 58], [128, 68]);
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    expect(nums()).toEqual(['12.5', '15', '20', '20']);
  });

  it('Escape puts the zone back as it was before the press, and keeps the dialog', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 200, 100);
    expect(nums()).toEqual(['40', '40', '20', '20']);
    await escape();
    expect(dialogOpen()).toBe(true);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    await pointer(window, 'pointermove', 300, 150);
    await pointer(window, 'pointerup', 300, 150);
    await click(radios()[0]);
    expect(nums()).toEqual(['10', '10', '20', '20']);
    // A zone being drawn goes.
    await pointer(pic(), 'pointerdown', 200, 180);
    await pointer(window, 'pointermove', 220, 195);
    expect(radios()).toHaveLength(3);
    await escape();
    expect(radios()).toHaveLength(2);
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    await save();
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('drawing is off in a published block; moving still works', async () => {
    const s = publishable();
    await renderQuiz(s, { version: { state: 'published' } });
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await drag([200, 180], [260, 195]);
    expect(radios()).toHaveLength(2);
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    await drag([80, 40], [100, 50]);
    expect(nums()).toEqual(['15', '15', '20', '20']);
    await save();
    expect(zonesSent(s)).toEqual([{ ...ZONE1, x: 1500, y: 1500 }, ZONE2]);
  });

  it('30 zones stop drawing; a press then only clears the selection', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}`, x: 0, y: 0, w: 100, h: 100 }));
    await renderQuiz(server({ zones: many }));
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await drag([200, 100], [300, 150]);
    expect(radios()).toHaveLength(30);
    expect(radios().some((r) => r.checked)).toBe(false);
    // No zone was drawn and left out: nothing to lose.
    expect(topPanel().querySelector('.zones-left-out')).toBeNull();
    await click(byName(topPanel(), 'Cancel'));
    expect(dialogOpen()).toBe(false);
  });

  it('the 115 % zoom maps the press to the inner box', async () => {
    // jsdom measures no zoom on the probe, as Safari before 26.4 does: the box is reported unzoomed.
    document.documentElement.style.setProperty('--app-zoom', '1.15');
    const s = server({ zones: [] });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await drag([46, 23], [138, 92]);
    expect(nums()).toEqual(['10', '10', '20', '30']);
  });

  it('a picture that fails still lets zones be drawn', async () => {
    const s = server({ zones: [], background: { file: 'map.png', description: 'A map of the body' } });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    pic().querySelector('img')!.dispatchEvent(new Event('error'));
    await settle();
    expect(text(pic().querySelector('.board-fallback'))).toBe('A map of the body');
    stub();
    await drag([40, 20], [120, 80]);
    expect(nums()).toEqual(['10', '10', '20', '30']);
  });
});

describe('ZonesModal: review t6 Opus r1', () => {
  afterEach(() => { document.documentElement.style.removeProperty('--app-zoom'); });

  it.each([1000, 6000])('a press on another zone applies a typed percent to the zone it was typed for (zone 2 at %i)', async (x2) => {
    const s = server({ zones: [ZONE1, { ...ZONE2, x: x2 }] });
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    // Zone 2 only, below zone 1; the panel's focus stands in for the browser's mousedown.
    const px = x2 / 25 + 20;
    await pointer(pic(), 'pointerdown', px, 125);
    topPanel().focus();
    await settle();
    await pointer(window, 'pointerup', px, 125);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    await save();
    expect(zonesSent(s)).toEqual([{ ...ZONE1, x: 3000 }, { ...ZONE2, x: x2 }]);
  });

  it('pointercancel and a window blur put the zone back', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 2'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 200, 100);
    await pointer(window, 'pointercancel', 200, 100);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 200, 100);
    window.dispatchEvent(new Event('blur'));
    await settle();
    await pointer(window, 'pointermove', 300, 150);
    await save();
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('a lost release or a stray press keeps the zone where it is', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    const mouse = { pointerType: 'mouse', pointerId: 1 };
    await pointer(pic(), 'pointerdown', 80, 40, mouse);
    await pointer(window, 'pointermove', 200, 100, mouse);
    // The main button is up: the release was lost.
    await pointer(window, 'pointermove', 300, 150, { ...mouse, buttons: 0 });
    await pointer(window, 'pointermove', 380, 190, mouse);
    expect(nums()).toEqual(['40', '40', '20', '20']);
    await pointer(pic(), 'pointerdown', 200, 100, mouse);
    await pointer(window, 'pointermove', 240, 120, mouse);
    await pointer(document.body, 'pointerdown', 700, 700, { ...mouse, isPrimary: true });
    await pointer(window, 'pointermove', 380, 190, mouse);
    expect(nums()).toEqual(['50', '50', '20', '20']);
  });

  it('Ctrl+S during a drag saves the zone where it is', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 200, 100);
    topPanel().dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(dialogOpen()).toBe(false);
    expect(zonesSent(s)).toEqual([{ ...ZONE1, x: 4000, y: 4000 }, ZONE2]);
  });

  it('closing the dialog mid-press removes the window listeners', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    // Kept apart from the spies: cleanup restores every mock.
    const added: unknown[] = [];
    const removed: unknown[] = [];
    const add = window.addEventListener.bind(window);
    const rem = window.removeEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((t: string, h: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => { if (t === 'pointermove') added.push(h); add(t, h, o); });
    vi.spyOn(window, 'removeEventListener').mockImplementation((t: string, h: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => { if (t === 'pointermove') removed.push(h); rem(t, h, o); });
    await pointer(pic(), 'pointerdown', 80, 40);
    expect(added).toHaveLength(1);
    cleanup();
    expect(removed).toContain(added[0]);
  });

  it('where the box is reported zoomed, the border and the corner scale with it', async () => {
    document.documentElement.style.setProperty('--app-zoom', '1.13');
    const real = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-zoom-probe')) return { width: 113, height: 0, left: 0, top: 0, right: 113, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      return real.call(this);
    };
    try {
      await renderQuiz(server({ zones: [] }));
      await click(byName(card(), 'Arrange zones of question 1'));
      // 40 layout px of border are 45.2 px on screen; the inner box is 452 x 226.
      pic().style.cssText += ';border-style:solid;border-width:0 0 0 40px';
      stub({ left: 0, top: 0, width: 497.2, height: 226 });
      await drag([45.2 + 45.2, 22.6], [45.2 + 135.6, 90.4]);
      expect(nums()).toEqual(['10', '10', '20', '30']);
      // The corner is 12 x 1.13 = 13.56 px: 13 px in from it still resizes.
      await drag([180.8 - 13, 90.4 - 13], [180.8 - 13 + 45.2, 90.4 - 13 + 22.6]);
      expect(nums()).toEqual(['10', '10', '30', '40']);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = real;
    }
  });
});

describe('ZonesModal: review t6 Fable r1', () => {
  const picBox = () => topPanel().querySelector<HTMLElement>('.zones-pic')!;
  const over = async (x: number, y: number) => { await pointer(pic(), 'pointermove', x, y, { buttons: 0 }); return picBox().style.cursor; };
  const hint = () => text(topPanel().querySelector('.zones-picture .zones-hint'));

  it('a press on a zone moves it only after 4 px of travel', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await drag([80, 40], [83, 40]);
    expect(nums()).toEqual(['10', '10', '20', '20']);
    // 4 px of 400 are 1 %.
    await drag([80, 40], [84, 40]);
    expect(nums()).toEqual(['11', '10', '20', '20']);
  });

  it('the corner is 12 px: a press 13 px in from it moves the zone, 11 px in resizes it', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    // The corner is at (120, 60).
    await drag([107, 47], [147, 67]);
    expect(nums()).toEqual(['20', '20', '20', '20']);
    // Now at (160, 80).
    await drag([149, 69], [189, 89]);
    expect(nums()).toEqual(['20', '20', '30', '30']);
  });

  it('only the main button of the primary pointer presses', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    const right = (target: EventTarget, type: string, x: number, y: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, buttons: 2 }));
    // On zone 2, then away.
    right(pic(), 'pointerdown', 300, 120);
    right(window, 'pointermove', 200, 60);
    right(window, 'pointerup', 200, 60);
    await settle();
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    await pointer(pic(), 'pointerdown', 300, 120, { isPrimary: false });
    await pointer(window, 'pointermove', 200, 60, { isPrimary: false });
    await pointer(window, 'pointerup', 200, 60, { isPrimary: false });
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    // Nothing was drawn or moved: nothing to save.
    await save();
    expect(dialogOpen()).toBe(false);
  });

  it('a press does nothing while saving', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    typeInto(field('label'), 'Mine');
    await save();
    await drag([300, 120], [200, 60]);
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    await drag([200, 180], [300, 195]);
    expect(radios()).toHaveLength(2);
    gate.release();
    await settle();
    expect(values(s)).toEqual([[{ ...ZONE1, label: 'Mine' }, ZONE2]]);
  });

  it('the cursor shows what a press would do', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    expect(await over(200, 180)).toBe('crosshair');
    expect(await over(300, 120)).toBe('move');
    expect(await over(80, 40)).toBe('move');
    expect(await over(118, 58)).toBe('nwse-resize');
    // A press with no move before it still sets the cursor, and a drag keeps it outside the zone.
    await over(200, 180);
    await pointer(pic(), 'pointerdown', 300, 120);
    expect(picBox().style.cursor).toBe('move');
    await pointer(window, 'pointermove', 200, 180);
    await pointer(pic(), 'pointermove', 200, 180);
    expect(picBox().style.cursor).toBe('move');
    await pointer(window, 'pointerup', 200, 180);
  });

  it('the hint and the cursor offer drawing only in a draft block', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Arrange zones of question 1'));
    expect(hint()).toBe('Drag on an empty spot to draw a zone. Drag a zone to move it, and its corner to resize it.');
    cleanup();
    await renderQuiz(publishable(), { version: { state: 'published' } });
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    expect(hint()).toBe('Drag a zone to move it, and its corner to resize it.');
    expect(await over(200, 180)).toBe('default');
    expect(await over(80, 40)).toBe('move');
  });

  it('a press on another zone, and a drawn zone, clear the note', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    enter('top', 'abc');
    await settle();
    expect(note()).toContain('"abc" is not a number');
    await pointer(pic(), 'pointerdown', 300, 120);
    await pointer(window, 'pointerup', 300, 120);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    expect(note()).toBeNull();
    enter('top', 'abc');
    await settle();
    expect(note()).toContain('"abc" is not a number');
    await drag([200, 180], [260, 195]);
    expect(radios().map((r) => r.checked)).toEqual([false, false, true]);
    expect(note()).toBeNull();
  });

  it('a short press on empty space takes focus from a field that goes to the dialog, never to the page', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    field('label').focus();
    await drag([200, 180], [202, 181]);
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    expect(document.activeElement).toBe(topPanel());
  });

  it('Escape before the press travels puts the selection back', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 2'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    await escape();
    expect(dialogOpen()).toBe(true);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    // The press is over: a move and a release change nothing.
    await pointer(window, 'pointermove', 200, 100);
    await pointer(window, 'pointerup', 200, 100);
    expect(nums()).toEqual(['60', '50', '30', '25']);
  });

  it('a zone drawn past the top left edge ends at the edge', async () => {
    await renderQuiz(server({ zones: [] }));
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await drag([120, 80], [-50, -50]);
    expect(nums()).toEqual(['0', '0', '30', '40']);
  });
});

describe('ZonesModal: review t6 Fable r1, the picture narrower mid-press', () => {
  it('a zone drawn while the picture gets narrower stays between the press and the pointer', async () => {
    await renderQuiz(server({ zones: [] }));
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 200, 100);
    // The fields came with a scrollbar: the picture is 380 x 190 now.
    stub({ left: 0, top: 0, width: 380, height: 190 });
    await pointer(window, 'pointermove', 285, 152);
    await pointer(window, 'pointerup', 285, 152);
    // The press stays at 50 %, 50 % of the picture; the pointer is at 285 / 380, 152 / 190.
    expect(nums()).toEqual(['50', '50', '25', '30']);
  });
});

describe('ZonesModal: review t6 Fable r1, a slip is no drawing', () => {
  it('a drawn zone under 2 % on both sides goes at the release, and the selection clears', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    // 5 px of 400 and 2 px of 200: a hand that slipped in a click.
    await pointer(pic(), 'pointerdown', 200, 180);
    await pointer(window, 'pointermove', 205, 182);
    expect(radios()).toHaveLength(3);
    await pointer(window, 'pointerup', 205, 182);
    expect(radios()).toHaveLength(2);
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    // 2 % on one side is a drawing.
    await drag([200, 180], [208, 182]);
    expect(radios().map((r) => r.checked)).toEqual([false, false, true]);
    expect(nums()).toEqual(['50', '90', '2', '1']);
    await save();
    expect(zonesSent(s)).toHaveLength(3);
  });

  it('with 30 zones the hint no longer offers drawing', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}`, x: 0, y: 0, w: 100, h: 100 }));
    await renderQuiz(server({ zones: many }));
    await click(byName(card(), 'Arrange zones of question 1'));
    expect(text(topPanel().querySelector('.zones-picture .zones-hint'))).toBe('A board takes at most 30 zones, so no more can be drawn. Drag a zone to move it, and its corner to resize it.');
  });
});

describe('ZonesModal: review t6 Opus r2', () => {
  it('a zone moved while the picture gets narrower keeps the grabbed point under the pointer', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    // The middle of zone 1, 20 % across and down.
    await pointer(pic(), 'pointerdown', 80, 40);
    stub({ left: 0, top: 0, width: 380, height: 190 });
    // 118 / 380 and 59 / 190 are 31.05 %: the middle goes there.
    await pointer(window, 'pointermove', 118, 59);
    await pointer(window, 'pointerup', 118, 59);
    expect(nums()).toEqual(['21.05', '21.05', '20', '20']);
  });

  it('Ctrl+S ends the drag: later moves wait, and the zone saves where it was', async () => {
    const s = server();
    const gate = s.hold('PATCH', BOARD);
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 200, 100);
    topPanel().dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();
    await pointer(window, 'pointermove', 300, 150);
    expect(nums()).toEqual(['40', '40', '20', '20']);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
    expect(zonesSent(s)).toEqual([{ ...ZONE1, x: 4000, y: 4000 }, ZONE2]);
  });
});

describe('ZonesModal: review t6 Fable r2', () => {
  it('after a press on another zone the fields show that zone, not the entry typed for the first', async () => {
    // Both zones start 10 % from the left.
    const s = server({ zones: [ZONE1, { ...ZONE2, x: 1000 }] });
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    // Zone 2 only, below zone 1.
    await pointer(pic(), 'pointerdown', 60, 125);
    await pointer(window, 'pointerup', 60, 125);
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    expect(nums()).toEqual(['10', '50', '30', '25']);
    // Tabbing through the field changes nothing.
    field('left').focus();
    field('left').blur();
    await settle();
    expect(nums()).toEqual(['10', '50', '30', '25']);
    await save();
    expect(zonesSent(s)).toEqual([{ ...ZONE1, x: 3000 }, { ...ZONE2, x: 1000 }]);
  });

  it('a refused entry goes back before the fields show another zone', async () => {
    const s = server({ zones: [ZONE1, { ...ZONE2, x: 1000 }] });
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    const left = field('left');
    left.focus();
    typeInto(left, 'abc');
    await pointer(pic(), 'pointerdown', 60, 125);
    await pointer(window, 'pointerup', 60, 125);
    expect(nums()).toEqual(['10', '50', '30', '25']);
    await ctrlS(topPanel());
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toHaveLength(0);
  });
});

describe('ZonesModal: review t6 Codex r1', () => {
  it('closing by keyboard during a drag ends it: the zone stays and later moves wait', async () => {
    await renderQuiz(server());
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    await pointer(window, 'pointermove', 200, 100);
    // The mouse is still down; Cancel is reached by Tab and Enter.
    await click(byName(topPanel(), 'Cancel'));
    expect(text(topPanel().querySelector('.modal-foot'))).toContain('Discard');
    await pointer(window, 'pointermove', 300, 150);
    await pointer(window, 'pointerup', 300, 150);
    expect(nums()).toEqual(['40', '40', '20', '20']);
  });
});

describe('ZonesModal: gate Safari, a drag selects no text', () => {
  const selectStart = () => document.body.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));

  it('while a press is held a text selection cannot start; after it ends it can', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    expect(selectStart()).toBe(true);
    await pointer(pic(), 'pointerdown', 80, 40);
    expect(selectStart()).toBe(false);
    await pointer(window, 'pointermove', 380, 40);
    expect(selectStart()).toBe(false);
    await pointer(window, 'pointerup', 380, 40);
    expect(selectStart()).toBe(true);
    // Escape ends a press too.
    await pointer(pic(), 'pointerdown', 80, 40);
    await escape();
    expect(selectStart()).toBe(true);
  });

  it('closing the dialog during a press leaves selection working', async () => {
    const s = server();
    const r = await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40);
    expect(selectStart()).toBe(false);
    r.closeModal();
    expect(selectStart()).toBe(true);
  });
});

describe('ZonesModal: gate Codex, a block published elsewhere', () => {
  it('a zone Save refused because the block is now published reloads the tree, so the dialog can learn it', async () => {
    const s = publishable();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'New one');
    // Another tab publishes the block.
    s.published = true;
    const trees = () => s.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/admin-tree')).length;
    const before = trees();
    await save();
    expect(alertText()).toBe('Zones can be added, deleted or reordered only in a draft block.');
    expect(trees()).toBe(before + 1);
    expect(dialogOpen()).toBe(true);
  });

  it('a plain refusal of a board write reloads no tree', async () => {
    const s = publishable();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    typeInto(field('label'), 'New one');
    const trees = () => s.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/admin-tree')).length;
    const before = trees();
    s.failNext('PATCH', /\/board$/, 500, 'down');
    await save();
    expect(trees()).toBe(before);
  });
});

describe('ZonesModal: gate Codex, the release point counts', () => {
  it('a draw, a move and a resize end where the pointer is released', async () => {
    const s = server({ zones: [] });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 40, 20);
    await pointer(window, 'pointermove', 80, 40);
    await pointer(window, 'pointerup', 120, 80);
    expect(nums()).toEqual(['10', '10', '20', '30']);
    // Move from the middle: 10 px more at the release.
    await pointer(pic(), 'pointerdown', 80, 50);
    await pointer(window, 'pointermove', 100, 50);
    await pointer(window, 'pointerup', 120, 50);
    expect(nums()).toEqual(['20', '10', '20', '30']);
    // Resize from the corner (160, 80).
    await pointer(pic(), 'pointerdown', 158, 78);
    await pointer(window, 'pointermove', 178, 78);
    await pointer(window, 'pointerup', 198, 98);
    expect(nums()).toEqual(['20', '10', '30', '40']);
  });
});

describe('ZonesModal: gate Fable, another pointer', () => {
  const selectStart = () => document.body.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));

  it('another pointer letting go neither ends nor moves the press', async () => {
    await renderQuiz(server({ zones: [ZONE1] }));
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 80, 40, { pointerId: 1 });
    await pointer(window, 'pointermove', 120, 40, { pointerId: 1 });
    expect(nums()).toEqual(['20', '10', '20', '20']);
    await pointer(window, 'pointerup', 300, 150, { pointerId: 7 });
    expect(nums()).toEqual(['20', '10', '20', '20']);
    expect(selectStart()).toBe(false);   // the press is still held
    await pointer(window, 'pointermove', 160, 40, { pointerId: 1 });
    expect(nums()).toEqual(['30', '10', '20', '20']);
    await pointer(window, 'pointerup', 160, 40, { pointerId: 1 });
    expect(selectStart()).toBe(true);
  });
});

describe('ZonesModal: the picture the zones were drawn on', () => {
  const PLAN = { file: 'plan.png', description: '' };
  const zoneBodies = (s: QuizServer) => boardWrites(s).map((c) => c.body as { picture?: { file: string | null } });
  const foot = () => topPanel().querySelector<HTMLElement>('footer.modal-foot')!;

  // A failed Add question, then its question-list refresh held until release().
  async function lateRefresh(s: QuizServer) {
    s.failNext('POST', /^\/api\/items\/7\/questions$/, 500, 'Boom');
    const refresh = s.hold('GET', /^\/api\/items\/7\/questions$/);
    await click(byName(panel(), 'Add question'));
    typeInto(topPanel().querySelector<HTMLTextAreaElement>('textarea')!, 'Pick one');
    await click([...foot().querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Add question'));
    await click(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    return refresh;
  }

  it('a picture replaced elsewhere: the Save names map.png and is refused; the retry names plan.png', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.background = PLAN;
    await save();
    expect(zoneBodies(s).map((b) => b.picture)).toEqual([{ file: 'map.png' }]);
    // The reload brought another picture: the alert says so.
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
    await save();
    expect(zoneBodies(s).map((b) => b.picture)).toEqual([{ file: 'map.png' }, { file: 'plan.png' }]);
    expect(dialogOpen()).toBe(false);
    expect(s.questions[0]!.board!.zones[0]!.label).toBe('Mine');
  });

  it('an odd stored frame whose zones go elsewhere: the column keeps the shape of the box it holds', async () => {
    const s = server({ background: null, frame: { width: 300, height: 900 }, zones: [ZONE1] });
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    const col = () => topPanel().querySelector<HTMLElement>('.zones-picture')!.style.maxWidth.replace(/\s/g, '');
    const shape = () => topPanel().querySelector<HTMLElement>('.zones-pic .board-pic')!.style.aspectRatio.replace(/\s/g, '');
    expect([col(), shape()]).toEqual(['calc(60vh*1/2)', '1/2']);
    s.questions[0]!.board!.zones = [];
    refresh.release();
    await settle();
    // The dialog still holds its zone.
    expect([col(), shape()]).toEqual(['calc(60vh*1/2)', '1/2']);
    // A refused Save drops the zone deleted elsewhere: both turn 4:3.
    typeInto(field('label'), 'Mine');
    await save();
    expect(radios()).toHaveLength(0);
    expect([col(), shape()]).toEqual(['calc(60vh*800/600)', '800/600']);
  });

  it('a late refresh to another picture after an edit: Save sends nothing and says so; the next Save names it', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    await save();
    expect(boardWrites(s)).toHaveLength(0);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
    expect(dialogOpen()).toBe(true);
    await save();
    expect(zoneBodies(s).map((b) => b.picture)).toEqual([{ file: 'plan.png' }]);
    expect(dialogOpen()).toBe(false);
  });

  it('(guard) a late refresh to another picture with no edit closes on Save without a request', async () => {
    const s = server();
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    expect(topPanel().querySelector('img')!.getAttribute('src')).toContain('plan.png');
    await save();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, false]);
  });

  it('the picture warning moves focus from Save to the first field, so a held Enter cannot save', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    const saveBtn = byName(foot(), 'Save')!;
    saveBtn.focus();
    await click(saveBtn);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
    expect(document.activeElement).toBe(field('label'));
    expect(boardWrites(s)).toHaveLength(0);
  });

  it('a refused Save moves focus from Save to the first field, so a held Enter cannot retry', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.background = PLAN;
    const saveBtn = byName(foot(), 'Save')!;
    saveBtn.focus();
    await click(saveBtn);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
    expect(document.activeElement).toBe(field('label'));
    expect(boardWrites(s)).toHaveLength(1);
  });

  it('a double click on Save after the picture warning: its second click sends nothing', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    const saveBtn = byName(foot(), 'Save')!;
    saveBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    await settle();
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
    saveBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }));
    await settle();
    expect(boardWrites(s)).toHaveLength(0);
    expect(dialogOpen()).toBe(true);
  });

  it('a held Ctrl+S after the picture warning: its repeats send nothing', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    typeInto(field('label'), 'Mine');
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    await ctrlS(field('label'));
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
    expect((await ctrlS(field('label'), { repeat: true })).defaultPrevented).toBe(true);
    expect(boardWrites(s)).toHaveLength(0);
    expect(dialogOpen()).toBe(true);
  });

  it('a percent typed on map.png, then a refresh to plan.png: Ctrl+S sends nothing and says so', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    const left = field('left');
    left.focus();
    typeInto(left, '30');
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    await ctrlS(left);
    expect(boardWrites(s)).toHaveLength(0);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
  });

  const NO_PICTURE_HINT = 'Choose a picture first to draw new zones. Drag a zone to move it, and its corner to resize it.';
  const PICTURE_REMOVED = 'The picture was removed meanwhile. Choose a picture first.';
  const hint = () => text(topPanel().querySelector('.zones-picture .zones-hint'));
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...ZONE1, key: `zaaaaaa${String(i).padStart(2, '0')}` }));

  it('no picture (imported): zones move, the Save names no picture, and the hint asks for a picture', async () => {
    const s = server({ background: null });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    expect(hint()).toBe(NO_PICTURE_HINT);
    await drag([60, 30], [100, 50]);
    await save();
    expect(zoneBodies(s).map((b) => b.picture)).toEqual([{ file: null }]);
    expect(s.questions[0]!.board!.zones[0]!.x).toBe(2000);
  });

  it('no picture: a drag on empty space draws nothing and clears the selection', async () => {
    const s = server({ background: null });
    await renderQuiz(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await drag([160, 20], [220, 90]);
    expect(radios().map((r) => r.checked)).toEqual([false, false]);
    await save();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, false]);
  });

  it('the picture removed after the first move, before the release: no new zone is left', async () => {
    const s = server({ zones: [ZONE1] });
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 160, 20);
    await pointer(window, 'pointermove', 220, 90);
    expect(radios()).toHaveLength(2);
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    stub();
    await pointer(window, 'pointerup', 220, 90);
    expect(radios().map((r) => r.checked)).toEqual([false]);
    expect(hint()).toBe(NO_PICTURE_HINT);
  });

  it('a drawn zone dropped on release takes no focus with it', async () => {
    const s = server({ zones: [ZONE1] });
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 160, 20);
    await pointer(window, 'pointermove', 220, 90);
    radios()[1]!.focus();
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    stub();
    await pointer(window, 'pointerup', 220, 90);
    expect(radios()).toHaveLength(1);
    expect([document.activeElement === document.body, topPanel().contains(document.activeElement)]).toEqual([false, true]);
  });

  it('the picture removed after the press, before the first move: nothing is drawn', async () => {
    const s = server({ zones: [ZONE1] });
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    stub();
    await pointer(pic(), 'pointerdown', 160, 20);
    // A real removal: the zones go with the picture.
    s.questions[0]!.board!.background = null;
    s.questions[0]!.board!.zones = [];
    refresh.release();
    await settle();
    stub();
    await pointer(window, 'pointermove', 220, 90);
    expect(radios().map((r) => r.checked)).toEqual([false]);
    await pointer(window, 'pointerup', 220, 90);
    expect(radios().map((r) => r.checked)).toEqual([false]);
    // The press ended: the next one moves zone 1, and its Save is refused as changed.
    await drag([60, 30], [100, 50]);
    expect(radios().map((r) => r.checked)).toEqual([true]);
    await save();
    expect((boardWrites(s).at(-1)!.body as { value: AuthorZone[] }).value.map((z) => z.x)).toEqual([2000]);
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('This board changed meanwhile, maybe by your own earlier Save.');
  });

  it('the picture removed while a drawn zone saves: focus never drops to <body>', async () => {
    const s = server();
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await drag([160, 20], [220, 90]);
    // No selection: the first field is a zone radio, aria-disabled while saving.
    await pointer(pic(), 'pointerdown', 150, 10);
    await pointer(window, 'pointerup', 150, 10);
    expect(radios().some((r) => r.checked)).toBe(false);
    const held = s.hold('PATCH', /\/board$/);
    const saveBtn = byName(foot(), 'Save')!;
    saveBtn.focus();
    saveBtn.click();
    await settle();
    expect(saveBtn.getAttribute('aria-busy')).toBe('true');
    s.questions[0]!.board!.background = null;
    refresh.release();
    await settle();
    // jsdom keeps focus on a disabled button; a browser drops it to <body>.
    const usable = () => { const a = document.activeElement as HTMLButtonElement; return topPanel().contains(a) && !a.disabled; };
    expect(usable()).toBe(true);
    expect([saveBtn.disabled, document.activeElement === radios()[0]]).toEqual([true, true]);
    held.fail(500, 'Boom');
    await settle();
    expect(usable()).toBe(true);
  });

  it('a late refresh that removes the picture: focus leaves Save, and its reason replaces an older alert', async () => {
    const s = server();
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Add zone to question 1'));
    // An earlier Save failed.
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await save();
    expect(text(topPanel().querySelector('[role="alert"]'))).toContain('Boom');
    s.questions[0]!.board!.background = null;
    const saveBtn = byName(foot(), 'Save')!;
    saveBtn.focus();
    refresh.release();
    await settle();
    expect([saveBtn.disabled, [...topPanel().querySelectorAll('[role="alert"]')].map((e) => text(e))]).toEqual([true, [PICTURE_REMOVED]]);
    const a = document.activeElement as HTMLElement;
    expect([a === saveBtn, topPanel().contains(a)]).toEqual([false, true]);
  });

  it('(guard) with a picture, drawing the 30th zone keeps it', async () => {
    const s = server({ zones: many(29) });
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await drag([160, 20], [220, 90]);
    expect(radios()).toHaveLength(30);
    await save();
    expect(s.questions[0]!.board!.zones).toHaveLength(30);
  });

  it('a new zone, then the picture removed elsewhere: after the reload Save is off and says why', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Add zone to question 1'));
    s.questions[0]!.board!.background = null;
    await save();
    const saveBtn = byName(foot(), 'Save')!;
    expect([saveBtn.disabled, saveBtn.title]).toEqual([true, PICTURE_REMOVED]);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe(PICTURE_REMOVED);
    expect(boardWrites(s)).toHaveLength(1);
  });

  it('a zone drawn with the pointer, then the picture removed elsewhere: after the reload Save is off', async () => {
    const s = server();
    await renderQuiz(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await drag([160, 20], [220, 90]);
    expect(radios()).toHaveLength(3);
    // A real removal: the zones go with the picture.
    s.questions[0]!.board!.background = null;
    s.questions[0]!.board!.zones = [];
    await save();
    const saveBtn = byName(foot(), 'Save')!;
    expect([saveBtn.disabled, saveBtn.title]).toEqual([true, PICTURE_REMOVED]);
    // The drawn zone stays in the dialog, unsaved.
    expect(radios()).toHaveLength(1);
    expect(boardWrites(s)).toHaveLength(1);
  });

  it('a press begun on map.png, a refresh to plan.png, then the drawing: Save sends nothing and says so', async () => {
    const s = server({ zones: [] });
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 40, 20);
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    stub();
    await pointer(window, 'pointermove', 120, 80);
    await pointer(window, 'pointerup', 120, 80);
    await save();
    expect(boardWrites(s)).toHaveLength(0);
    expect(text(topPanel().querySelector('[role="alert"]'))).toBe('The picture changed meanwhile. Check the zones and save again.');
  });

  it('(guard) a press that changed nothing across the refresh: the next drawing is on plan.png and saves at once', async () => {
    const s = server({ zones: [] });
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Arrange zones of question 1'));
    stub();
    await pointer(pic(), 'pointerdown', 40, 20);
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    await pointer(window, 'pointerup', 40, 20);
    stub();
    await drag([40, 20], [120, 80]);
    await save();
    expect(zoneBodies(s).map((b) => b.picture)).toEqual([{ file: 'plan.png' }]);
    expect(dialogOpen()).toBe(false);
  });

  it('a refreshed picture replaces the image element, so the old picture never shows under the new name', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    const before = topPanel().querySelector('img')!;
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    const after = topPanel().querySelector('img')!;
    expect(after.getAttribute('src')).toContain('plan.png');
    expect(after).not.toBe(before);
    // A late error from the old image does not hide the new one.
    before.dispatchEvent(new Event('error'));
    await settle();
    expect(topPanel().querySelector('img')).toBe(after);
  });

  it('a late refresh to another picture before the first edit: the edit is drawn on it and saves at once', async () => {
    const s = server();
    s.assets = [{ id: 1, filename: 'map.png' }, { id: 2, filename: 'plan.png' }];
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await click(byName(card(), 'Edit zone 1'));
    s.questions[0]!.board!.background = PLAN;
    refresh.release();
    await settle();
    typeInto(field('label'), 'Mine');
    await save();
    expect(zoneBodies(s).map((b) => b.picture)).toEqual([{ file: 'plan.png' }]);
    expect(dialogOpen()).toBe(false);
  });
});
