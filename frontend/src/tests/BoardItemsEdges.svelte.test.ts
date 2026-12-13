import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  QuizServer, q, board, optHtml, mkVersion, renderQuiz, cleanup, settle, cards, topPanel, byName, typeInto, text, toastTexts, press,
} from './support/quizHarness.svelte';
import { ANSWER_FIRST, WAIT_TITLE } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import type { AuthorItem, AuthorZone } from '../lib/dnd/authoring';

afterEach(cleanup);

const Z1 = 'zaaaaaaa1';
const Z2 = 'zaaaaaaa2';
const zone = (key: string, x: number): AuthorZone => ({ key, label: '', description: '', x, y: 1000, w: 2000, h: 2000 });
const item = (key: string, t: string, zones: string[], right = '', wrong = ''): AuthorItem => ({
  key, text: t, text_html: optHtml(t), zones, right, right_html: optHtml(right), wrong, wrong_html: optHtml(wrong),
});
const FOX = item('iaaaaaaa1', 'Fox', [Z1]);
const OWL = item('iaaaaaaa2', 'Owl', [Z2]);
const server = (items: AuthorItem[] = [FOX]) =>
  new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items }) })]);

const card = () => cards()[0]!;
const lines = () => [...card().querySelectorAll('.board-items li')]
  .map((li) => `${text(li.querySelector('.board-text'))} ${text(li.querySelector('.board-to'))}`);
const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
const field = (name: string) => topPanel().querySelector<HTMLInputElement & HTMLTextAreaElement>(`[name="${name}"]`)!;
const dialogOpen = () => !!document.querySelector('section.modal-panel [name="text"]');
const ask = () => card().querySelector<HTMLElement>('.board-ask');

async function openItem(label: string) {
  byName(card(), label)!.click();
  await settle();
}
async function saveDialog() {
  byName(topPanel(), 'Save')!.click();
  await settle();
}
async function click(b: HTMLElement | undefined) {
  b!.click();
  await settle();
}

describe('BoardItems: questions, failures and focus at the edges', () => {
  it('✎ and + Add item bring a waiting delete question back; "Delete anyway?" asks to be answered first', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(card(), 'Edit item "Fox"'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
    byName(card(), 'Edit item "Owl"')!.focus();
    await click(byName(card(), 'Add item to question 1'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
    await click(byName(ask()!, 'Delete'));
    expect(text(ask())).toContain('Delete anyway?');
    const trash = byName(card(), 'Delete item "Owl"')!;
    expect([trash.disabled, trash.title]).toEqual([true, ANSWER_FIRST]);
    byName(card(), 'Edit question 1')!.focus();
    await click(byName(card(), 'Edit item "Owl"'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
  });

  it('Cancel on "Delete anyway?" shows the latest board', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z2]);
    await click(byName(ask()!, 'Cancel'));
    await settle();
    expect(lines()).toEqual(['Wolf → 2', 'Owl → 2']);
    expect([toastTexts(), ask()]).toEqual([[], null]);
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Wolf"'));
  });

  it('a delete that fails after the window closed is still reported', async () => {
    const s = server([FOX, OWL]);
    const gate = s.hold('PATCH', /\/board$/);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });

  it('a stale delete after the window closed says it was not saved', async () => {
    const s = server([FOX, OWL]);
    const gate = s.hold('PATCH', /\/board$/);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    r.closeModal();
    gate.fail(409, 'Someone else changed this meanwhile.');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['Not saved: someone else changed this board meanwhile.']);
  });

  it('a delete still waiting for another write when the window closes is reported as not sent', async () => {
    const s = new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) }),
      q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
    ]);
    const gate = s.hold('POST', /\/questions\/reorder$/);
    const r = await renderQuiz(s);
    await click(byName(cards()[0]!, 'Move question 1 down'));
    await click(byName(cards()[1]!, 'Delete item "Fox"'));
    await click(byName(cards()[1]!.querySelector<HTMLElement>('.board-ask')!, 'Delete'));
    const before = toastTexts().length;
    r.closeModal();
    gate.release();
    await new Promise((res) => setTimeout(res, 120));
    await settle(); await settle();
    expect(boardWrites(s)).toHaveLength(0);
    expect(toastTexts().slice(before)).toEqual(['Not saved: the editor closed before this change was sent.']);
  });

  it('a dialog save that fails after the window closed is still reported', async () => {
    const s = server([FOX, OWL]);
    const gate = s.hold('PATCH', /\/board$/);
    const r = await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    byName(topPanel(), 'Save')!.click();
    await settle();
    r.closeModal();
    gate.fail(422, 'made-up refusal');
    await settle(); await settle();
    expect(toastTexts()).toEqual(['made-up refusal']);
  });

  it('R10: a 409 that takes the right away never leaves focus on a disabled Save', async () => {
    const s = server();
    s.failNext('PATCH', /\/board$/, 409, 'Cannot edit questions in archived versions');
    const r = await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    byName(topPanel(), 'Save')!.focus();
    await saveDialog();
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    expect(document.activeElement).toBe(field('text'));
    expect(field('text').value).toBe('Fox two');
  });

  it('an Enter that confirms an input-method composition does not save', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Fox');
    press(field('text'), 'Enter', { isComposing: true });
    await settle();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, true]);
    // Safari confirms a composition with an Enter whose isComposing is false and keyCode 229.
    press(field('text'), 'Enter', { keyCode: 229 });
    await settle();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, true]);
  });

  it('Esc in a changed text field asks to discard and sends nothing', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    press(field('text'), 'Escape');
    await settle();
    expect(text(topPanel().querySelector('footer.modal-foot'))).toContain('Discard unsaved changes?');
    expect(boardWrites(s)).toEqual([]);
  });

  it.each(['right', 'Cancel'])('R10 leaves focus where it is outside Save: %s', async (where) => {
    const r = await renderQuiz(server());
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const el = where === 'Cancel' ? byName(topPanel(), 'Cancel')! : field(where);
    el.focus();
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    expect(document.activeElement).toBe(el);
  });

  it('a stale part whose question left the list does not claim to show the latest', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.failNext('PATCH', /\/board$/, 409, 'Someone else changed this meanwhile.');
    s.questions = [];
    await saveDialog();
    expect(text(topPanel().querySelector('.item-err'))).toBe(
      'Someone else changed this board meanwhile, and the latest could not be loaded. Close the quiz and open it again.');
  });

  it('a list read that started before a save does not undo it; its other news still shows', async () => {
    const s = new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) }),
      q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
    ]);
    await renderQuiz(s);
    s.failNext('POST', /\/questions\/reorder$/, 500, 'made-up failure');
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    await click(byName(cards()[1]!, 'Move question 2 up'));
    const one = () => document.querySelector<HTMLElement>('[data-q-id="1"]')!;
    const oneLines = () => [...one().querySelectorAll('.board-items li')].map((li) => text(li.querySelector('.board-text')));
    const old = structuredClone(s.questions[0]!.board!);
    await click(byName(one(), 'Delete item "Fox"'));
    await click(byName(one().querySelector<HTMLElement>('.board-ask')!, 'Delete'));
    expect([boardWrites(s).length, oneLines()]).toEqual([1, ['Owl']]);
    // The read saw the board before the delete, and a text changed elsewhere.
    const saved = s.questions[0]!.board!;
    s.questions[0]!.board = old;
    s.questions[0]!.text_html = '<p>Changed elsewhere</p>';
    read.release();
    await settle(); await settle();
    s.questions[0]!.board = saved;
    expect(oneLines()).toEqual(['Owl']);
    expect(text(one().querySelector('.qtext'))).toContain('Changed elsewhere');
  });

  it('Ctrl+S with focus on a zone box keeps focus there; the box cannot change while it saves', async () => {
    const s = server();
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    const box = topPanel().querySelector<HTMLInputElement>('input[name="zone"][value="zaaaaaaa2"]')!;
    box.focus();
    box.click();
    press(box, 's', { ctrlKey: true });
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    // A disabled control would lose focus in a browser (jsdom keeps it), so the box stays enabled.
    expect([document.activeElement, box.disabled, box.getAttribute('aria-disabled')]).toEqual([box, false, 'true']);
    box.click();
    await settle();
    expect(box.checked).toBe(true);
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('a 41st item added meanwhile is refused with the server\'s message and the input stays', async () => {
    const forty = Array.from({ length: 39 }, (_, n) => item(`i${String(n).padStart(8, '0')}`, `Item ${n}`, []));
    const s = server(forty);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Fox');
    s.questions[0]!.board!.items.push(item('izzzzzzzz', 'Added elsewhere', []));
    await saveDialog();
    expect(dialogOpen()).toBe(true);
    expect(field('text').value).toBe('Fox');
    expect(text(topPanel().querySelector('.item-err'))).toBe('items: List should have at most 40 items after validation, not 41');
  });

  it('412 then Cancel keeps the dialog and its input and sends nothing more', async () => {
    const s = server();
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    byName(topPanel().querySelector('footer.modal-foot')!, 'Cancel')!.click();
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect([dialogOpen(), field('text').value, topPanel().querySelector('.item-err')]).toEqual([true, 'Fox two', null]);
    expect(byName(topPanel(), 'Save')!.disabled).toBe(false);
  });

  it('412 then Reload rebuilds the window: the dialog goes and the latest board shows', async () => {
    const s = server();
    s.refuseNext('PATCH', /\/board$/, 8);
    const r = await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z1]);
    byName(topPanel().querySelector('footer.modal-foot')!, 'Reload')!.click();
    await settle(); await settle();
    expect(r.remounts()).toBe(1);
    expect(boardWrites(s)).toHaveLength(1);
    expect(dialogOpen()).toBe(false);
    expect(lines()).toEqual(['Wolf → 1']);
    expect(toastTexts()).toEqual([]);
  });

  it.each([
    ['403', (s: QuizServer) => s.failNext('PATCH', /\/board$/, 403, 'You cannot edit this course'), 'You cannot edit this course'],
    ['404', (s: QuizServer) => s.failNext('PATCH', /\/board$/, 404, 'Question not found'), 'Question not found'],
    ['offline', (s: QuizServer) => s.hold('PATCH', /\/board$/).offline(), 'Could not reach server. Check your connection.'],
  ])('a %s failure says why in the dialog and keeps the input', async (_, fail, said) => {
    const s = server();
    fail(s);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect([dialogOpen(), field('text').value, text(topPanel().querySelector('.item-err'))]).toEqual([true, 'Fox two', said]);
  });

  const HARE = item('iaaaaaaa3', 'Hare', []);
  const two = (items: AuthorItem[]) => new QuizServer([
    q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items }) }),
    q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
  ]);
  const cardOf = (id: number) => document.querySelector<HTMLElement>(`[data-q-id="${id}"]`)!;
  const itemsOf = (id: number) => [...cardOf(id).querySelectorAll('.board-items li')].map((li) => text(li.querySelector('.board-text')));
  async function deleteItem(name: string) {
    await click(byName(cardOf(1), `Delete item "${name}"`));
    await click(byName(cardOf(1).querySelector<HTMLElement>('.board-ask')!, 'Delete'));
  }
  async function failedMove(s: QuizServer) {
    s.failNext('POST', /\/questions\/reorder$/, 500, 'made-up failure');
    await click(byName(cardOf(2), 'Move question 2 up'));
  }

  it('a list read that began after a save shows the server\'s board', async () => {
    const s = two([FOX, OWL]);
    await renderQuiz(s);
    await deleteItem('Fox');
    s.questions[0]!.board!.items.push(HARE);   // added elsewhere after the save
    await failedMove(s);
    await settle();
    expect(itemsOf(1)).toEqual(['Owl', 'Hare']);
  });

  it('with one save before a list read and one during it, the later save stays', async () => {
    const s = two([FOX, OWL, HARE]);
    await renderQuiz(s);
    await deleteItem('Fox');
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    await failedMove(s);
    const seen = structuredClone(s.questions[0]!.board!);   // what the read saw: Owl and Hare
    await deleteItem('Owl');
    const now = s.questions[0]!.board!;
    s.questions[0]!.board = seen;
    read.release();
    await settle(); await settle();
    s.questions[0]!.board = now;
    expect(itemsOf(1)).toEqual(['Hare']);
  });

  it('a board save and a text save during one list read both stay, and the other question is untouched', async () => {
    const s = two([FOX, OWL]);
    await renderQuiz(s);
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    await failedMove(s);
    const seen = structuredClone(s.questions[0]!);
    await deleteItem('Fox');
    await click(byName(cardOf(1), 'Edit question 2'));   // the move is still shown
    typeInto(topPanel().querySelector('textarea')!, 'New text');
    await click(byName(topPanel(), 'Save'));
    const now = { ...s.questions[0]! };
    Object.assign(s.questions[0]!, seen);
    read.release();
    await settle(); await settle();
    Object.assign(s.questions[0]!, now);
    expect([itemsOf(1), itemsOf(2)]).toEqual([['Owl'], []]);
    expect(text(cardOf(1).querySelector('.qtext'))).toBe('New text');
  });

  it('a zone box is marked unavailable only while the dialog saves', async () => {
    const s = server();
    s.failNext('PATCH', /\/board$/, 500, 'made-up failure');
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    const box = topPanel().querySelector<HTMLInputElement>('input[name="zone"][value="zaaaaaaa2"]')!;
    expect(box.hasAttribute('aria-disabled')).toBe(false);
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect([dialogOpen(), box.hasAttribute('aria-disabled')]).toEqual([true, false]);
    box.click();
    await settle();
    expect(box.checked).toBe(true);
  });

  it('Cancel on "Delete anyway?" whose reload fails says the board may be old', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    s.failNext('GET', /\/items\/\d+\/questions$/, 500, 'down');
    await click(byName(ask()!, 'Cancel'));
    await settle();
    expect(toastTexts()).toEqual(["Couldn't load the latest board. Close the quiz and open it again."]);
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Fox"'));
  });

  it.each(['Cancel', 'Close'])('Ctrl+S with focus on %s moves focus to the text, never to <body>', async (name) => {
    const s = server();
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const b = byName(topPanel(), name)!;
    b.focus();
    press(b, 's', { ctrlKey: true });
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect([b.disabled, document.activeElement]).toEqual([true, field('text')]);
    gate.release();
    await settle();
  });

  it('the window closing while a stale part reloads says it was not saved', async () => {
    const s = server([FOX, OWL]);
    const r = await renderQuiz(s);
    s.failNext('PATCH', /\/board$/, 409, 'Someone else changed this meanwhile.');
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    await settle();
    r.closeModal();
    read.release();
    await settle(); await settle();
    expect(toastTexts()).toEqual(['Not saved: someone else changed this board meanwhile.']);
  });

  it('a text of only invisible characters is no text: Save stays off, and Enter and Ctrl+S send nothing', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), '\u200b \u200b');
    await settle();
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    press(field('text'), 'Enter');
    press(field('text'), 's', { ctrlKey: true });
    await settle();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, true]);
  });

  it('a failed save brings its message into view (a dialog with many zones scrolls)', async () => {
    const spy = vi.fn();
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = spy;
    try {
      const s = server();
      s.failNext('PATCH', /\/board$/, 500, 'made-up failure');
      await renderQuiz(s);
      await openItem('Edit item "Fox"');
      typeInto(field('text'), 'Fox two');
      spy.mockClear();
      await saveDialog();
      expect(spy).toHaveBeenCalledWith({ block: 'nearest' });
      expect(spy.mock.contexts).toContain(topPanel().querySelector('.item-err'));
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('Save keeps its focus while it saves (it is not disabled)', async () => {
    const s = server();
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const b = byName(topPanel(), 'Save')!;
    b.focus();
    b.click();
    await settle();
    expect([boardWrites(s).length, b.disabled, document.activeElement]).toEqual([1, false, b]);
    gate.release();
    await settle();
  });

  it('the window closing while Cancel on "Delete anyway?" reloads the board says nothing', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    byName(ask()!, 'Cancel')!.click();
    await settle();
    r.closeModal();
    read.release();
    await settle(); await settle();
    expect(toastTexts()).toEqual([]);
  });

  it('the error sits right under the text field, where focus goes after a failed save', async () => {
    const s = server();
    s.failNext('PATCH', /\/board$/, 500, 'made-up failure');
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect(document.activeElement).toBe(field('text'));
    expect(field('text').closest('label')!.nextElementSibling).toBe(topPanel().querySelector('.item-err'));
  });

  it('Cancel on "Delete anyway?" puts focus on the item\'s 🗑 at once, before its reload ends', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    const read = s.hold('GET', /\/items\/\d+\/questions$/);
    await click(byName(ask()!, 'Cancel'));
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Fox"'));
    read.release();
    await settle();
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Fox"'));
  });

  it('a delete that ends after focus moved elsewhere leaves focus there', async () => {
    const s = new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) }),
      q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
    ]);
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await click(byName(cards()[0]!, 'Delete item "Fox"'));
    await click(byName(cards()[0]!.querySelector<HTMLElement>('.board-ask')!, 'Delete'));
    const other = byName(cards()[1]!, 'Edit question 2')!;
    other.focus();
    gate.release();
    await settle(); await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect(document.activeElement).toBe(other);
  });

  it('while "Delete anyway?" waits, the item\'s own 🗑 keeps its name and brings the question back', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    const own = byName(card(), 'Delete item "Fox"')!;
    expect([own.disabled, own.title]).toEqual([false, 'Delete item']);
    own.focus();
    await click(own);
    expect([boardWrites(s).length, document.activeElement]).toEqual([1, byName(ask()!, 'Cancel')]);
  });

  it('once its delete ended, an item\'s 🗑 waits like the others during the next save', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    await click(byName(ask()!, 'Cancel'));
    await settle();
    const gate = s.hold('PATCH', /\/board$/);
    await openItem('Edit item "Owl"');
    typeInto(field('text'), 'Owl two');
    byName(topPanel(), 'Save')!.click();
    await settle();
    const fox = byName(card(), 'Delete item "Fox"')!;
    expect([boardWrites(s).length, fox.disabled, fox.title]).toEqual([2, true, WAIT_TITLE]);
    gate.release();
    await settle();
  });

  it('a delete that ends while focus is on its own 🗑 moves focus on, never to <body>', async () => {
    const s = server([FOX, OWL]);
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    byName(card(), 'Delete item "Fox"')!.focus();
    gate.release();
    await settle(); await settle();
    expect(lines()).toEqual(['Owl → 2']);
    expect(document.activeElement).toBe(byName(card(), 'Edit item "Owl"'));
  });

  it.each(['older read lands first', 'newer read lands first'])(
    'a board reload that began before a list read never beats it (%s)', async (order) => {
      const s = new QuizServer([
        q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) }),
        q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
      ]);
      await renderQuiz(s);
      const one = () => document.querySelector<HTMLElement>('[data-q-id="1"]')!;
      const oneLines = () => [...one().querySelectorAll('.board-items li')].map((li) => text(li.querySelector('.board-text')));
      const seenByA = structuredClone(s.questions[0]!.board!);
      // A: a stale delete reloads the board.
      s.failNext('PATCH', /\/board$/, 409, 'Someone else changed this meanwhile.');
      const readA = s.hold('GET', /\/items\/\d+\/questions$/);
      await click(byName(one(), 'Delete item "Fox"'));
      await click(byName(one().querySelector<HTMLElement>('.board-ask')!, 'Delete'));
      // Someone else changes the board; then B: a failed move reloads the list.
      s.questions[0]!.board!.items = [item('iaaaaaaa3', 'Hare', [Z1])];
      s.failNext('POST', /\/questions\/reorder$/, 500, 'made-up failure');
      const readB = s.hold('GET', /\/items\/\d+\/questions$/);
      await click(byName(document.querySelector<HTMLElement>('[data-q-id="2"]')!, 'Move question 2 up'));
      const latest = s.questions[0]!.board!;
      const releaseA = async () => {
        s.questions[0]!.board = seenByA;
        readA.release();
        await settle(); await settle();
        s.questions[0]!.board = latest;
      };
      const releaseB = async () => { readB.release(); await settle(); await settle(); };
      if (order === 'older read lands first') { await releaseA(); await releaseB(); } else { await releaseB(); await releaseA(); }
      expect(oneLines()).toEqual(['Hare']);
    });

  it.each(['list read lands first', 'board reload lands first'])(
    'a board reload that began after a list read is never undone by it (%s)', async (order) => {
      const s = new QuizServer([
        q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) }),
        q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
      ]);
      await renderQuiz(s);
      const one = () => document.querySelector<HTMLElement>('[data-q-id="1"]')!;
      const oneLines = () => [...one().querySelectorAll('.board-items li')].map((li) => text(li.querySelector('.board-text')));
      const seenByB = structuredClone(s.questions[0]!.board!);
      // B: a failed move reloads the list.
      s.failNext('POST', /\/questions\/reorder$/, 500, 'made-up failure');
      const readB = s.hold('GET', /\/items\/\d+\/questions$/);
      await click(byName(document.querySelector<HTMLElement>('[data-q-id="2"]')!, 'Move question 2 up'));
      // Someone else changes the board; then A: a stale delete reloads the board.
      s.questions[0]!.board!.items = [item('iaaaaaaa3', 'Hare', [Z1])];
      s.failNext('PATCH', /\/board$/, 409, 'Someone else changed this meanwhile.');
      const readA = s.hold('GET', /\/items\/\d+\/questions$/);
      await click(byName(one(), 'Delete item "Fox"'));
      await click(byName(one().querySelector<HTMLElement>('.board-ask')!, 'Delete'));
      const latest = s.questions[0]!.board!;
      const releaseB = async () => {
        s.questions[0]!.board = seenByB;
        readB.release();
        await settle(); await settle();
        s.questions[0]!.board = latest;
      };
      const releaseA = async () => { readA.release(); await settle(); await settle(); };
      if (order === 'list read lands first') { await releaseB(); await releaseA(); } else { await releaseA(); await releaseB(); }
      expect(oneLines()).toEqual(['Hare']);
    });
});
