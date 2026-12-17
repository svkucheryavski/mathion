import { describe, it, expect, afterEach } from 'vitest';
import {
  QuizServer, q, board, opt, optHtml, mkVersion, renderQuiz, cleanup, settle, cards, rows, topPanel, panel, byName, typeInto, press, text, toastTexts, CHANGED,
} from './support/quizHarness.svelte';
import { WAIT_TITLE, FORBIDDEN_TITLE, ANSWER_FIRST, DISCARD_PROMPT } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import { navigate } from '../lib/router.svelte';
import { DISCARD_CONTINUE } from '../lib/editorReasons';
import itemModalSource from '../components/editor/quiz/board/ItemModal.svelte?raw';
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
const HARE = item('iaaaaaaa3', 'Hare', []);
const server = (items: AuthorItem[] = [FOX]) =>
  new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items }) })]);

const card = () => cards()[0]!;
const lines = () => [...card().querySelectorAll('.board-items li')]
  .map((li) => `${text(li.querySelector('.board-text'))} ${text(li.querySelector('.board-to'))}`);
const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
const field = (name: string) => topPanel().querySelector<HTMLInputElement & HTMLTextAreaElement>(`[name="${name}"]`)!;
const zoneBox = (key: string) => topPanel().querySelector<HTMLInputElement>(`input[name="zone"][value="${key}"]`);
const dialogOpen = () => !!document.querySelector('section.modal-panel [name="text"]');
const STALE_DELETE = 'Not deleted: this board changed meanwhile, maybe by your own earlier Save. It now shows the latest; check it and delete again.';
const STALE = 'This board changed meanwhile, maybe by your own earlier Save. It now shows the latest; check your change and save again.';
const foot = () => topPanel().querySelector<HTMLElement>('footer.modal-foot')!;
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

describe('BoardItems: more of the dialog', () => {
  it('a zone checkbox sits level with the first line of a wrapped zone name', () => {
    // jsdom has no layout; centre alignment put the box beside the middle line.
    expect(itemModalSource).toMatch(/\.item-zone \{[^}]*\balign-items: baseline;/);
  });

  it('the dialog names itself and the zones, and shows the item\'s zones ticked', async () => {
    const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), { ...zone(Z2, 6000), label: 'Lake' }], items: [FOX] }) })]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    expect(text(topPanel().querySelector('h2'))).toBe('Edit item · question 1');
    expect([...topPanel().querySelectorAll('.item-zone')].map(text)).toEqual(['1. no label', '2. Lake']);
    expect([zoneBox(Z1)!.checked, zoneBox(Z2)!.checked]).toEqual([true, false]);
    expect(document.activeElement).toBe(field('text'));
    await click(byName(topPanel(), 'Cancel'));
    await openItem('Add item to question 1');
    expect(text(topPanel().querySelector('h2'))).toBe('New item · question 1');
    expect([zoneBox(Z1)!.checked, zoneBox(Z2)!.checked]).toEqual([false, false]);
  });

  it('unticking the last zone makes the item a decoy', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    zoneBox(Z1)!.click();
    await settle();
    expect(text(topPanel().querySelector('.item-decoy'))).toBe('No zone: this item is a decoy.');
    await saveDialog();
    expect(boardWrites(s).map((c) => (c.body as { value: { zones: string[] } }).value.zones)).toEqual([[]]);
    expect(lines()).toEqual(['Fox → decoy']);
  });

  it('text and messages are trimmed before they are sent', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), '  Fox ');
    typeInto(field('right'), ' Yes ');
    typeInto(field('wrong'), '\nNo ');
    await saveDialog();
    expect((boardWrites(s)[0]!.body as { value: object }).value).toMatchObject({ text: 'Fox', right: 'Yes', wrong: 'No' });
  });

  it('a changed dialog asks before it closes; Cancel and × get focus back; Discard closes without a request', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await click(byName(topPanel(), 'Cancel'));
    expect(text(foot())).toContain('Discard unsaved changes?');
    expect(byName(foot(), 'Save')).toBeUndefined();
    expect(topPanel().querySelector('.modal-body')!.hasAttribute('inert')).toBe(true);
    press(foot(), 's', { ctrlKey: true });
    byName(topPanel(), 'Close')!.focus();
    press(byName(topPanel(), 'Close')!, 'Escape');
    await settle();
    expect([boardWrites(s).length, text(foot())]).toEqual([0, expect.stringContaining('Discard unsaved changes?')]);
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    expect(field('text').value).toBe('Fox two');
    await click(byName(topPanel(), 'Close'));
    expect(text(foot())).toContain('Discard unsaved changes?');
    await click(byName(foot(), 'Cancel'));
    expect(document.activeElement).toBe(byName(topPanel(), 'Close'));
    await click(byName(topPanel(), 'Close'));
    await click(byName(foot(), 'Discard'));
    expect(dialogOpen()).toBe(false);
    expect(boardWrites(s)).toEqual([]);
    expect(lines()).toEqual(['Fox → 1']);
    expect(document.activeElement).toBe(byName(card(), 'Edit item "Fox"'));
  });

  it('focus after Cancel: the item\'s pencil; for a new item, + Add item', async () => {
    await renderQuiz(server());
    await openItem('Edit item "Fox"');
    await click(byName(topPanel(), 'Cancel'));
    expect(document.activeElement).toBe(byName(card(), 'Edit item "Fox"'));
    await openItem('Add item to question 1');
    await click(byName(topPanel(), 'Cancel'));
    expect(document.activeElement).toBe(byName(card(), 'Add item to question 1'));
  });

  it('Ctrl+S saves; with an empty text it does nothing', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    expect(press(field('text'), 's', { ctrlKey: true }).defaultPrevented).toBe(true);
    await settle();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([0, true]);
    typeInto(field('text'), 'Fox');
    press(field('text'), 's');
    press(card(), 's', { ctrlKey: true });
    await settle();
    expect(boardWrites(s)).toHaveLength(0);
    press(field('text'), 's', { metaKey: true });
    await settle();
    expect([boardWrites(s).length, dialogOpen()]).toEqual([1, false]);
  });

  it('while it saves, the dialog is locked and the rest of the card waits', async () => {
    const s = server([FOX, OWL]);
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    byName(topPanel(), 'Save')!.click();
    await settle();
    expect([field('text').readOnly, field('right').readOnly, field('wrong').readOnly, zoneBox(Z1)!.getAttribute('aria-disabled')]).toEqual([true, true, true, 'true']);
    expect([byName(topPanel(), 'Cancel')!.disabled, byName(topPanel(), 'Close')!.disabled]).toEqual([true, true]);
    const save = foot().querySelector<HTMLButtonElement>('button[aria-busy="true"]')!;
    expect([text(save), save.title]).toEqual(['Save', '']);
    for (const name of ['Edit item "Owl"', 'Add item to question 1', 'Delete question 1']) {
      const b = byName(card(), name)!;
      expect([name, b.disabled, b.title]).toEqual([name, true, WAIT_TITLE]);
    }
    press(field('text'), 'Escape');
    press(field('text'), 's', { ctrlKey: true });
    await settle();
    expect([dialogOpen(), topPanel().querySelector('.item-err')]).toEqual([true, null]);
    gate.release();
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect(dialogOpen()).toBe(false);
    expect(byName(card(), 'Edit item "Owl"')!.title).toBe('Edit item');
  });

  it('while "Keep mine" waits, the card says to answer first; Ctrl+S on the question sends nothing', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    const r = await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    expect(r.anyDirty()).toBe('true');
    await saveDialog();
    expect(text(foot())).toContain(CHANGED);
    expect(byName(card(), 'Edit item "Owl"')!.title).toBe(ANSWER_FIRST);
    expect(topPanel().querySelector('.modal-body')!.hasAttribute('inert')).toBe(true);
    expect(r.anyDirty()).toBe('true');
    // The body is inert, so focus can only be in the question.
    const keep = byName(foot(), 'Keep mine')!;
    keep.focus();
    press(keep, 's', { ctrlKey: true });
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect(text(foot())).toContain(CHANGED);
    expect(document.activeElement).toBe(byName(foot(), 'Keep mine'));
  });

  it('Esc on the "Keep mine" question cancels it: the input stays, Save works again, nothing more is sent', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    const keep = byName(foot(), 'Keep mine')!;
    keep.focus();
    press(keep, 'Escape');
    await settle();
    expect(text(foot())).not.toContain(CHANGED);
    expect([field('text').value, field('text').readOnly, byName(topPanel(), 'Save')!.disabled]).toEqual(['Fox two', false, false]);
    expect(boardWrites(s)).toHaveLength(1);
    expect(byName(card(), 'Edit item "Owl"')!.title).not.toBe(ANSWER_FIRST);
  });

  it('a failure is an alert tied to the text field, which gets the focus; the next Save clears it', async () => {
    const s = server();
    s.failNext('PATCH', /\/board$/, 422, 'made-up refusal');
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    const err = topPanel().querySelector('.item-err')!;
    expect([text(err), err.getAttribute('role')]).toEqual(['made-up refusal', 'alert']);
    expect(field('text').getAttribute('aria-describedby')).toBe(err.id);
    expect(document.activeElement).toBe(field('text'));
    const gate = s.hold('PATCH', /\/board$/);
    byName(topPanel(), 'Save')!.click();
    await settle();
    expect(topPanel().querySelector('.item-err')).toBeNull();
    gate.release();
    await settle();
    expect(dialogOpen()).toBe(false);
  });

  it('an item deleted elsewhere: the dialog says so, and the next Save adds it again', async () => {
    const s = server([FOX, OWL]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items = [OWL];
    await saveDialog();
    expect(lines()).toEqual(['Owl → 2']);
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    await saveDialog();
    expect(boardWrites(s).map((c) => (c.body as { before: unknown }).before === null)).toEqual([false, true]);
    expect(lines()).toEqual(['Owl → 2', 'Fox two → 1']);
  });

  it('a zone deleted meanwhile leaves the item a decoy in the dialog', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Fox');
    zoneBox(Z2)!.click();
    await settle();
    expect(topPanel().querySelector('.item-decoy')).toBeNull();
    s.questions[0]!.board!.zones = [zone(Z1, 1000)];
    await saveDialog();
    expect(text(topPanel().querySelector('.item-decoy'))).toBe('No zone: this item is a decoy.');
    await saveDialog();
    expect(lines()).toEqual(['Fox → decoy']);
  });

  it('the reload takes this question\'s board, not the first one\'s', async () => {
    const s = new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [item('ibbbbbbb1', 'Other', [Z1])] }) }),
      q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX] }) }),
    ]);
    await renderQuiz(s);
    const second = () => cards()[1]!;
    await click(byName(second(), 'Edit item "Fox"'));
    typeInto(field('text'), 'Fox two');
    s.questions[1]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z2]);
    await saveDialog();
    expect([...second().querySelectorAll('.board-items li')].map((li) => text(li.querySelector('.board-text')))).toEqual(['Wolf']);
  });

  it('when the version is archived under it, Save is refused with its reason and Cancel still closes', async () => {
    const s = server();
    s.failNext('PATCH', /\/board$/, 409, 'Cannot edit questions in archived versions');
    const r = await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    expect(text(topPanel().querySelector('.item-err'))).toBe('Cannot edit questions in archived versions');
    expect(field('text').value).toBe('Fox two');
    const save = byName(topPanel(), 'Save')!;
    expect([save.disabled, save.title]).toEqual([true, FORBIDDEN_TITLE]);
    press(field('text'), 's', { ctrlKey: true });
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    await click(byName(topPanel(), 'Cancel'));
    await click(byName(foot(), 'Discard'));
    expect(dialogOpen()).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
  });
  it('after Keep mine the "before" check still applies: a stale part reloads and shows the stored item', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z2]);
    await click(byName(foot(), 'Keep mine'));
    expect(boardWrites(s).map((c) => c.base)).toEqual([expect.any(String), '8']);
    expect(lines()).toEqual(['Wolf → 2', 'Owl → 2']);
    expect([dialogOpen(), field('text').value, text(topPanel().querySelector('.item-err'))]).toEqual([true, 'Wolf', STALE]);
    expect(byName(foot(), 'Save')).toBeDefined();
    expect(document.activeElement).toBe(field('text'));
  });

  it('a published block: an item edit still saves; nothing to add or delete', async () => {
    // Publishable, as the server checks it on every published board write: a picture, a zone, a real item.
    const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({
      background: { file: 'map.png', description: 'A map' }, zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX] }) })]);
    s.assets = [{ id: 1, filename: 'map.png' }];
    await renderQuiz(s, { version: { state: 'published' } });
    expect(card().querySelectorAll('.board-items button[data-glyph="trash"]')).toHaveLength(0);
    expect(byName(card(), 'Add item to question 1')).toBeUndefined();
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect(lines()).toEqual(['Fox two → 1']);
  });
});

describe('BoardItems: more of the delete', () => {
  it('names are cut in the buttons and in the question', async () => {
    const long = 'A made-up item text that is clearly longer than forty characters';
    const cut = 'A made-up item text that is clearly long…';
    await renderQuiz(server([item('iaaaaaaa1', long, [Z1])]));
    expect(byName(card(), `Edit item "${cut}"`)).toBeDefined();
    await click(byName(card(), `Delete item "${cut}"`));
    expect(text(ask())).toContain(`Delete the item "${cut}"?`);
  });

  it('Cancel returns to the 🗑; a second 🗑 brings the open question back', async () => {
    const s = server([FOX, OWL]);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(card(), 'Delete item "Owl"'));
    expect(text(ask())).toContain('Delete the item "Fox"?');
    expect(document.activeElement).toBe(byName(ask()!, 'Cancel'));
    await click(byName(ask()!, 'Cancel'));
    expect(ask()).toBeNull();
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Fox"'));
    expect(boardWrites(s)).toEqual([]);
    expect(lines()).toEqual(['Fox → 1', 'Owl → 2']);
  });

  it('after deleting a middle item, focus goes to the one after it', async () => {
    await renderQuiz(server([FOX, OWL, HARE]));
    await click(byName(card(), 'Delete item "Owl"'));
    await click(byName(ask()!, 'Delete'));
    expect(lines()).toEqual(['Fox → 1', 'Hare → decoy']);
    expect(document.activeElement).toBe(byName(card(), 'Edit item "Hare"'));
  });

  it('a stamp refusal asks "Delete anyway?"; it resends the same delete with the new number', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    expect(text(ask())).toContain(`${CHANGED} Delete anyway?`);
    expect(byName(ask()!, 'Reload')).toBeUndefined();
    await click(byName(ask()!, 'Delete anyway'));
    const w = boardWrites(s);
    expect(w.map((c) => c.base)).toEqual([expect.any(String), '8']);
    expect(w[1]!.body).toEqual(w[0]!.body);
    expect(lines()).toEqual(['Owl → 2']);
    expect(ask()).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('a stale delete reloads the board and says why; a failed one says its message', async () => {
    const s = server([FOX, OWL]);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z1]);
    await click(byName(ask()!, 'Delete'));
    expect(lines()).toEqual(['Wolf → 1', 'Owl → 2']);
    expect(toastTexts()).toEqual([STALE_DELETE]);
    expect(ask()).toBeNull();
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Wolf"'));
    s.failNext('PATCH', /\/board$/, 422, 'made-up refusal');
    await click(byName(card(), 'Delete item "Owl"'));
    await click(byName(ask()!, 'Delete'));
    expect(toastTexts()).toEqual([STALE_DELETE, 'made-up refusal']);
    expect(lines()).toEqual(['Wolf → 1', 'Owl → 2']);
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Owl"'));
  });

  it('while a delete is sent, ✎ and + Add item wait; afterwards they open', async () => {
    const s = server([FOX, OWL]);
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    const pencil = byName(card(), 'Edit item "Owl"')!;
    const add = byName(card(), 'Add item to question 1')!;
    expect([pencil.disabled, pencil.title, add.disabled, add.title]).toEqual([true, WAIT_TITLE, true, WAIT_TITLE]);
    gate.release();
    await settle();
    await openItem('Edit item "Owl"');
    typeInto(field('text'), 'Owl two');
    await saveDialog();
    expect(lines()).toEqual(['Owl two → 2']);
  });
  it('Cancel on "Delete anyway?" keeps the item and says nothing; focus back on its 🗑', async () => {
    const s = server([FOX, OWL]);
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    await click(byName(ask()!, 'Delete'));
    await click(byName(ask()!, 'Cancel'));
    expect([boardWrites(s).length, toastTexts(), lines()]).toEqual([1, [], ['Fox → 1', 'Owl → 2']]);
    expect(ask()).toBeNull();
    expect(document.activeElement).toBe(byName(card(), 'Delete item "Fox"'));
  });

  it('with another edit open and changed, ✎ and 🗑 ask about it first', async () => {
    const s = new QuizServer(
      [q({ id: 1 }), q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [FOX] }) })],
      [opt(11, 1, 'Eleven', true), opt(12, 1, 'Twelve')],
    );
    await renderQuiz(s);
    const second = () => cards()[1]!;
    const prompt = () => cards()[0]!.querySelector<HTMLElement>('.inline-row .inline-confirm');
    const type = async () => {
      rows(cards()[0]!)[0]!.querySelector<HTMLButtonElement>('button.ans-edit')!.click();
      await settle();
      typeInto(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!, 'changed');
    };
    await type();
    await click(byName(second(), 'Edit item "Fox"'));
    expect([text(prompt()!.querySelector('.warning')), dialogOpen()]).toEqual([DISCARD_PROMPT, false]);
    await click(prompt()!.querySelector<HTMLButtonElement>('button.cancel')!);
    expect(dialogOpen()).toBe(false);
    await click(byName(second(), 'Edit item "Fox"'));
    await click(prompt()!.querySelector<HTMLButtonElement>('button.confirm')!);
    expect(dialogOpen()).toBe(true);
    await click(byName(topPanel(), 'Cancel'));
    await type();
    await click(byName(second(), 'Delete item "Fox"'));
    expect([text(prompt()!.querySelector('.warning')), second().querySelector('.board-ask')]).toEqual([DISCARD_PROMPT, null]);
    await click(prompt()!.querySelector<HTMLButtonElement>('button.confirm')!);
    expect(text(second().querySelector('.board-ask'))).toContain('Delete the item "Fox"?');
  });

  it('a board write waits for another write of the same question', async () => {
    const s = new QuizServer([
      q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) }),
      q({ id: 2, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000)], items: [] }) }),
    ]);
    const gate = s.hold('POST', /\/questions\/reorder$/);
    await renderQuiz(s);
    await click(byName(cards()[0]!, 'Move question 1 down'));
    const moved = () => cards()[1]!;
    await click(byName(moved(), 'Delete item "Fox"'));
    await click(byName(moved().querySelector<HTMLElement>('.board-ask')!, 'Delete'));
    expect(boardWrites(s)).toHaveLength(0);
    gate.release();
    await new Promise((res) => setTimeout(res, 120));
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect([...moved().querySelectorAll('.board-items li')].map((li) => text(li.querySelector('.board-text')))).toEqual(['Owl']);
  });
  it('the right to delete goes while the question is open: Delete sends nothing', async () => {
    const s = server([FOX, OWL]);
    const r = await renderQuiz(s);
    await click(byName(card(), 'Delete item "Fox"'));
    const published = mkVersion({ state: 'published' });
    r.props.modal.version = published;
    r.props.modal.perms = versionPermissions(published);
    await settle();
    await click(byName(ask()!, 'Delete'));
    expect([boardWrites(s).length, ask(), lines()]).toEqual([0, null, ['Fox → 1', 'Owl → 2']]);
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe('BoardItems: the page question and ⌘S from <body>', () => {
  it('a changed item dialog + a navigation asks in its footer; Esc brings that question back; Cancel keeps the text', async () => {
    const s = server();
    await renderQuiz(s, { page: true });
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const before = location.pathname;
    const nav = navigate('/item-elsewhere');
    await settle();
    const warning = () => text(foot().querySelector('.inline-confirm .warning'));
    expect(warning()).toBe(DISCARD_CONTINUE);
    expect(topPanel().querySelector('.modal-body')!.hasAttribute('inert')).toBe(true);
    press(foot(), 's', { ctrlKey: true });
    byName(topPanel(), 'Close')!.focus();
    press(byName(topPanel(), 'Close')!, 'Escape');
    await settle();
    expect([warning(), boardWrites(s).length]).toEqual([DISCARD_CONTINUE, 0]);
    expect(document.activeElement).toBe(byName(foot(), 'Cancel'));
    await click(byName(foot(), 'Cancel'));
    await nav;
    await settle();
    expect([location.pathname, field('text').value]).toEqual([before, 'Fox two']);
  });

  it('Discard on the page question drops the dialog and lets the navigation through', async () => {
    const r = await renderQuiz(server(), { page: true });
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const nav = navigate('/item-discarded');
    await settle();
    await click(byName(foot(), 'Discard'));
    await nav;
    await settle();
    expect([location.pathname, dialogOpen(), r.anyDirty()]).toEqual(['/item-discarded', false, 'false']);
  });

  it('⌘S with focus on <body> saves once', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    const e = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    await settle();
    expect([e.defaultPrevented, boardWrites(s).length, lines()]).toEqual([true, 1, ['Fox two → 1']]);
  });
});

describe('BoardItems: an item dialog whose picture went meanwhile', () => {
  const PICTURE_REMOVED = 'The picture was removed meanwhile. Choose a picture first.';
  const DELETED = 'This item was deleted meanwhile. Choose a picture first to add it back.';
  const saveOff = () => { const b = byName(foot(), 'Save')!; return [b.disabled, b.title]; };

  it('a new item, the picture removed elsewhere: after the reload Save is off and says why', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    s.questions[0]!.board!.background = null;
    await saveDialog();
    expect(saveOff()).toEqual([true, PICTURE_REMOVED]);
    expect(text(topPanel().querySelector('.item-err'))).toBe(PICTURE_REMOVED);
    // Enter submits too; the picture check still holds.
    press(field('text'), 'Enter');
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
  });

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

  it('a refused Save that turns Save off moves focus from Save to the text', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    s.questions[0]!.board!.background = null;
    byName(foot(), 'Save')!.focus();
    await saveDialog();
    expect(document.activeElement).toBe(field('text'));
  });

  it('a late refresh that removes the picture: focus leaves Save, and its reason replaces an older alert', async () => {
    const s = server([]);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    // An earlier Save failed.
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await saveDialog();
    expect(text(topPanel().querySelector('.item-err'))).toContain('Boom');
    s.questions[0]!.board!.background = null;
    byName(foot(), 'Save')!.focus();
    refresh.release();
    await settle();
    expect(saveOff()).toEqual([true, PICTURE_REMOVED]);
    expect(text(topPanel().querySelector('.item-err'))).toBe(PICTURE_REMOVED);
    expect(document.activeElement).toBe(field('text'));
  });

  it('an imported item deleted elsewhere while edited: Save is off and says why', async () => {
    const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null, zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) })]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items = [OWL];
    await saveDialog();
    expect(saveOff()).toEqual([true, DELETED]);
    expect(text(topPanel().querySelector('.item-err'))).toBe(DELETED);
  });

  it('an imported item deleted by a late refresh: Save is off at once', async () => {
    const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null, zones: [zone(Z1, 1000), zone(Z2, 6000)], items: [FOX, OWL] }) })]);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items = [OWL];
    refresh.release();
    await settle();
    expect(saveOff()).toEqual([true, DELETED]);
    expect(boardWrites(s)).toHaveLength(0);
  });

  // The first Save of "Fox two" is stored, but its answer is lost; then something else happens elsewhere.
  async function lostThen(s: QuizServer, elsewhere: () => void) {
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox two', [Z1]);
    lost.fail(500, 'Boom');
    await settle();
    typeInto(field('text'), 'Fox three');
    elsewhere();
    await saveDialog();
  }

  it('an own lost Save: the text it sent shows as stored, as does a message changed elsewhere', async () => {
    const s = server();
    await lostThen(s, () => { s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox two', [Z1], 'Yes'); });
    expect([text(topPanel().querySelector('.item-err')), field('text').value, field('right').value]).toEqual([STALE, 'Fox two', 'Yes']);
  });

  it('an own lost new item partly undone elsewhere: the undone zone shows as stored, never overwritten', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    zoneBox(Z1)!.click();
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    const sent = (boardWrites(s).at(-1)!.body as { value: AuthorItem }).value;
    s.questions[0]!.board!.items = [item(sent.key, 'Bear', [Z1])];
    lost.fail(500, 'Boom');
    await settle();
    // Elsewhere Bear becomes a decoy.
    s.questions[0]!.board!.items = [item(sent.key, 'Bear', [])];
    await saveDialog();
    expect([text(topPanel().querySelector('.item-err')), field('text').value, zoneBox(Z1)!.checked]).toEqual([STALE, 'Bear', false]);
  });

  it('two failed Saves: every field they tried shows as stored', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox two', [Z1]);
    lost.fail(500, 'Boom');
    await settle();
    typeInto(field('right'), 'Yes');
    s.failNext('PATCH', /\/board$/, 500, 'Boom');
    await saveDialog();
    await saveDialog();
    expect([text(topPanel().querySelector('.item-err')), field('text').value, field('right').value]).toEqual([STALE, 'Fox two', '']);
  });

  it('the item\'s zone deleted elsewhere: its zones show as stored, a zone ticked here goes too', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    zoneBox(Z2)!.click();
    // Elsewhere zone 1 goes, and Fox with it becomes a decoy.
    s.questions[0]!.board!.zones = [zone(Z2, 5000)];
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox', []);
    await saveDialog();
    expect([text(topPanel().querySelector('.item-err')), zoneBox(Z1), zoneBox(Z2)!.checked]).toEqual([STALE, null, false]);
  });

  it('a new item stored by its own lost Save keeps a message typed after it', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    const sent = (boardWrites(s).at(-1)!.body as { value: AuthorItem }).value;
    s.questions[0]!.board!.items = [item(sent.key, 'Bear', [])];
    lost.fail(500, 'Boom');
    await settle();
    typeInto(field('right'), 'Right!');
    // Elsewhere a zone moves, so the next Save is refused.
    s.questions[0]!.board!.zones = [zone(Z1, 1500), zone(Z2, 5000)];
    await saveDialog();
    expect([text(topPanel().querySelector('.item-err')), field('text').value, field('right').value]).toEqual([STALE, 'Bear', 'Right!']);
  });

  it('a new item stored by a lost Save, deleted and restored elsewhere: the restored item shows', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    zoneBox(Z1)!.click();
    typeInto(field('right'), 'Yes');
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    const sent = (boardWrites(s).at(-1)!.body as { value: AuthorItem }).value;
    s.questions[0]!.board!.items = [item(sent.key, 'Bear', [Z1], 'Yes')];
    lost.fail(500, 'Boom');
    await settle();
    // Elsewhere Bear goes, then zone 1: the retry is refused and finds no item.
    s.questions[0]!.board!.items = [];
    s.questions[0]!.board!.zones = [zone(Z2, 5000)];
    await saveDialog();
    // Elsewhere Bear comes back with no message.
    s.questions[0]!.board!.items = [item(sent.key, 'Bear', [])];
    await saveDialog();
    expect([text(topPanel().querySelector('.item-err')), field('text').value, field('right').value]).toEqual([STALE, 'Bear', '']);
  });

  it('an item deleted and then restored elsewhere shows the restored item', async () => {
    const s = server([item('iaaaaaaa1', 'Fox', [Z1], 'Yes')]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items = [];
    await saveDialog();
    // Elsewhere it comes back as a decoy with no messages.
    s.questions[0]!.board!.items = [item('iaaaaaaa1', 'Fox', [])];
    await saveDialog();
    expect([text(topPanel().querySelector('.item-err')), field('text').value, zoneBox(Z1)!.checked, field('right').value]).toEqual([STALE, 'Fox', false, '']);
  });

  it('a new item stored after all, then deleted with the picture: the deleted-item text', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    // The first Save is stored, but its answer is lost.
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    const sent = (boardWrites(s).at(-1)!.body as { value: AuthorItem }).value;
    s.questions[0]!.board!.items = [{ ...item(sent.key, 'Bear', []) }];
    lost.fail(500, 'Boom');
    await settle();
    // The retry finds it stored and reloads it.
    typeInto(field('text'), 'Bear two');
    await saveDialog();
    // The text the lost Save sent shows as stored.
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    expect(field('text').value).toBe('Bear');
    typeInto(field('text'), 'Bear two');
    // Elsewhere: the item and the picture go.
    s.questions[0]!.board!.items = [];
    s.questions[0]!.board!.background = null;
    await saveDialog();
    expect(saveOff()).toEqual([true, DELETED]);
  });

  it('a new item a late refresh shows stored, then deleted with the picture: the deleted-item text', async () => {
    const s = server([]);
    await renderQuiz(s);
    const refresh = await lateRefresh(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Bear');
    // The first Save is stored, but its answer is lost.
    const lost = s.hold('PATCH', /\/board$/);
    await saveDialog();
    const sent = (boardWrites(s).at(-1)!.body as { value: AuthorItem }).value;
    s.questions[0]!.board!.items = [{ ...item(sent.key, 'Bear', []) }];
    lost.fail(500, 'Boom');
    await settle();
    refresh.release();
    await settle();
    // Elsewhere: the item and the picture go.
    s.questions[0]!.board!.items = [];
    s.questions[0]!.board!.background = null;
    typeInto(field('text'), 'Bear two');
    await saveDialog();
    expect(saveOff()).toEqual([true, DELETED]);
  });

  it('(guard) an imported item still saves while it exists', async () => {
    const s = new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ background: null, zones: [zone(Z1, 1000)], items: [FOX] }) })]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect(lines()).toEqual(['Fox two → 1']);
  });
});
