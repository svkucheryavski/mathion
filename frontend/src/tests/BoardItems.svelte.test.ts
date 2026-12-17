import { describe, it, expect, afterEach } from 'vitest';
import {
  QuizServer, q, board, optHtml, renderQuiz, cleanup, settle, cards, topPanel, byName, typeInto, said, text, press, CHANGED,
} from './support/quizHarness.svelte';
import { WAIT_TITLE } from '../lib/quizEdits.svelte';
import type { AuthorItem, AuthorZone } from '../lib/dnd/authoring';

afterEach(cleanup);

const Z1 = 'zaaaaaaa1';
const Z2 = 'zaaaaaaa2';
const zone = (key: string, x: number): AuthorZone => ({ key, label: '', description: '', x, y: 1000, w: 2000, h: 2000 });
const item = (key: string, t: string, zones: string[], right = '', wrong = ''): AuthorItem => ({
  key, text: t, text_html: optHtml(t), zones, right, right_html: optHtml(right), wrong, wrong_html: optHtml(wrong),
});
const FOX = item('iaaaaaaa1', 'Fox', [Z1]);
const server = (items: AuthorItem[] = [FOX]) =>
  new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [zone(Z1, 1000), zone(Z2, 6000)], items }) })]);

const card = () => cards()[0]!;
const lines = () => [...card().querySelectorAll('.board-items li')]
  .map((li) => `${text(li.querySelector('.board-text'))} ${text(li.querySelector('.board-to'))}`);
const boardWrites = (s: QuizServer) => s.writes().filter((c) => /\/board$/.test(c.path));
const field = (name: string) => topPanel().querySelector<HTMLInputElement & HTMLTextAreaElement>(`[name="${name}"]`)!;
const zoneBox = (key: string) => topPanel().querySelector<HTMLInputElement>(`input[name="zone"][value="${key}"]`);
const dialogOpen = () => !!document.querySelector('section.modal-panel [name="text"]');
const STALE = 'This board changed meanwhile, maybe by your own earlier Save. It now shows the latest; check your change and save again.';

async function openItem(label: string) {
  byName(card(), label)!.click();
  await settle();
}
async function saveDialog() {
  byName(topPanel(), 'Save')!.click();
  await settle();
}

describe('BoardItems: saving one item', () => {
  it('add item sends one item with a new key and an empty before', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Fox');
    zoneBox(Z1)!.click();
    await saveDialog();
    const w = boardWrites(s);
    expect(w).toHaveLength(1);
    expect(w[0]!.method).toBe('PATCH');
    expect(w[0]!.path).toBe('/api/questions/1/board');
    expect(w[0]!.base).not.toBeNull();
    expect(w[0]!.body).toEqual({
      part: 'item', before: null,
      value: { key: expect.stringMatching(/^i[a-z0-9]{8}$/), text: 'Fox', zones: [Z1], right: '', wrong: '' },
    });
    expect(dialogOpen()).toBe(false);
    expect(lines()).toEqual(['Fox → 1']);
    expect(await said()).toBe('Saved');
  });

  it('edit item sends the item as loaded as before, zones in board order', async () => {
    const s = server([item('iaaaaaaa1', 'Fox', [], 'Yes', 'No')]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    expect([field('text').value, field('right').value, field('wrong').value]).toEqual(['Fox', 'Yes', 'No']);
    zoneBox(Z2)!.click();
    zoneBox(Z1)!.click();
    await saveDialog();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'item',
      before: { key: 'iaaaaaaa1', text: 'Fox', zones: [], right: 'Yes', wrong: 'No' },
      value: { key: 'iaaaaaaa1', text: 'Fox', zones: [Z1, Z2], right: 'Yes', wrong: 'No' },
    }]);
    expect(lines()).toEqual(['Fox → 1, 2']);
  });

  it('an unchanged item dialog closes without a request', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    await saveDialog();
    expect(boardWrites(s)).toEqual([]);
    expect(dialogOpen()).toBe(false);
  });

  it('a stored item with spaces or zones out of order opens unchanged', async () => {
    const s = server([item('iaaaaaaa1', 'Fox ', [Z2, Z1], ' Yes', 'No ')]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    byName(topPanel(), 'Cancel')!.click();
    await settle();
    expect(dialogOpen()).toBe(false);
    await openItem('Edit item "Fox"');
    await saveDialog();
    expect(boardWrites(s)).toEqual([]);
    expect(dialogOpen()).toBe(false);
  });

  it('a decoy says so in the dialog', async () => {
    await renderQuiz(server([]));
    await openItem('Add item to question 1');
    expect(text(topPanel().querySelector('.item-decoy'))).toBe('No zone: this item is a decoy.');
    zoneBox(Z1)!.click();
    await settle();
    expect(topPanel().querySelector('.item-decoy')).toBeNull();
  });

  it('delete asks first and sends the item as shown', async () => {
    const s = server();
    await renderQuiz(s);
    byName(card(), 'Delete item "Fox"')!.click();
    await settle();
    expect(text(card().querySelector('.board-ask'))).toContain('Delete the item "Fox"?');
    expect(boardWrites(s)).toEqual([]);
    byName(card().querySelector('.board-ask')!, 'Delete')!.click();
    await settle();
    expect(boardWrites(s).map((c) => c.body)).toEqual([{
      part: 'delete_item', key: 'iaaaaaaa1', before: { key: 'iaaaaaaa1', text: 'Fox', zones: [Z1], right: '', wrong: '' },
    }]);
    expect(card().querySelector('.board-items')).toBeNull();
    expect(card().querySelector('.board-ask')).toBeNull();
  });

  it('a stale item shows the stored item in the dialog; an unchanged Save then sends nothing', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    typeInto(field('right'), 'Mine');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z2], 'Yes', 'No');
    await saveDialog();
    expect(lines()).toEqual(['Wolf → 2']);
    expect(dialogOpen()).toBe(true);
    expect([field('text').value, field('right').value, field('wrong').value]).toEqual(['Wolf', 'Yes', 'No']);
    expect([zoneBox(Z1)!.checked, zoneBox(Z2)!.checked]).toEqual([false, true]);
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    await saveDialog();
    expect(boardWrites(s)).toHaveLength(1);
    expect(dialogOpen()).toBe(false);
    expect(lines()).toEqual(['Wolf → 2']);
  });

  it('after a stale item, a new change saves against the stored item', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z1]);
    await saveDialog();
    typeInto(field('text'), 'Wolf two');
    await saveDialog();
    expect(boardWrites(s).map((c) => (c.body as { before: { text: string } }).before.text)).toEqual(['Fox', 'Wolf']);
    expect(lines()).toEqual(['Wolf two → 1']);
    expect(dialogOpen()).toBe(false);
  });

  it('a field changed elsewhere shows the stored value; the own change to another field stays', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox', [Z1], 'Yes');
    await saveDialog();
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    expect([field('text').value, field('right').value]).toEqual(['Fox two', 'Yes']);
    await saveDialog();
    expect(boardWrites(s)[1]!.body).toEqual({
      part: 'item', before: { key: 'iaaaaaaa1', text: 'Fox', zones: [Z1], right: 'Yes', wrong: '' },
      value: { key: 'iaaaaaaa1', text: 'Fox two', zones: [Z1], right: 'Yes', wrong: '' },
    });
  });

  it('a field changed elsewhere and changed back shows the stored value again; it is never overwritten', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox', [Z1], 'No');
    await saveDialog();
    expect(field('right').value).toBe('No');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox', [Z1], '');
    await saveDialog();
    expect([field('text').value, field('right').value]).toEqual(['Fox two', '']);
    await saveDialog();
    expect((boardWrites(s)[2]!.body as { value: unknown }).value).toEqual({ key: 'iaaaaaaa1', text: 'Fox two', zones: [Z1], right: '', wrong: '' });
  });

  it('a ticked zone deleted elsewhere (zone no longer exists) keeps the typing of a stored item', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    zoneBox(Z2)!.click();
    s.questions[0]!.board!.zones = [zone(Z1, 1000)];
    await saveDialog();
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    expect([field('text').value, zoneBox(Z1)!.checked, zoneBox(Z2)]).toEqual(['Fox two', true, null]);
    await saveDialog();
    expect((boardWrites(s)[1]!.body as { value: unknown }).value).toEqual({ key: 'iaaaaaaa1', text: 'Fox two', zones: [Z1], right: '', wrong: '' });
    expect(lines()).toEqual(['Fox two → 1']);
  });

  it('the item\'s own zone deleted elsewhere keeps the typed text; the zone drops out', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    // Elsewhere: zone 1 goes, and the server takes it off the item.
    s.questions[0]!.board!.zones = [zone(Z2, 6000)];
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Fox', []);
    await saveDialog();
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    expect(field('text').value).toBe('Fox two');
    await saveDialog();
    expect((boardWrites(s)[1]!.body as { value: unknown }).value).toEqual({ key: 'iaaaaaaa1', text: 'Fox two', zones: [], right: '', wrong: '' });
  });

  it('an item deleted elsewhere keeps the typed fields, so Save adds it back', async () => {
    const s = server([FOX, item('iaaaaaaa2', 'Owl', [Z2])]);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items.splice(0, 1);
    await saveDialog();
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    expect(field('text').value).toBe('Fox two');
    await saveDialog();
    expect(lines()).toEqual(['Owl → 2', 'Fox two → 1']);
    expect(dialogOpen()).toBe(false);
  });

  it('a stale item whose reload fails does not claim to show the latest', async () => {
    const s = server();
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    s.questions[0]!.board!.items[0] = item('iaaaaaaa1', 'Wolf', [Z1]);
    s.failNext('GET', /\/items\/\d+\/questions$/, 500, 'down');
    await saveDialog();
    expect(dialogOpen()).toBe(true);
    expect(field('text').value).toBe('Fox two');
    expect(text(topPanel().querySelector('.item-err'))).toBe(
      'This board changed meanwhile, and the latest could not be loaded. Close the quiz and open it again.');
    expect(lines()).toEqual(['Fox → 1']);
  });

  it('Enter in the text field saves', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Fox');
    press(field('text'), 'Enter');
    await settle();
    expect(boardWrites(s)).toHaveLength(1);
    expect(dialogOpen()).toBe(false);
  });

  it('zone no longer exists reloads the board and keeps the input', async () => {
    const s = server([]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Fox');
    zoneBox(Z2)!.click();
    s.questions[0]!.board!.zones = [zone(Z1, 1000)];
    await saveDialog();
    expect(dialogOpen()).toBe(true);
    expect(field('text').value).toBe('Fox');
    expect(text(topPanel().querySelector('.item-err'))).toBe(STALE);
    expect(zoneBox(Z2)).toBeNull();
    expect([...card().querySelectorAll('.board-zones li')]).toHaveLength(1);
  });

  it('Keep mine resends the same part with the new number', async () => {
    const s = server();
    s.refuseNext('PATCH', /\/board$/, 8);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect(text(topPanel().querySelector('footer.modal-foot'))).toContain(CHANGED);
    byName(topPanel(), 'Keep mine')!.click();
    await settle();
    const w = boardWrites(s);
    expect(w).toHaveLength(2);
    expect(w[1]!.body).toEqual(w[0]!.body);
    expect(w[1]!.base).toBe('8');
    expect(lines()).toEqual(['Fox two → 1']);
    expect(dialogOpen()).toBe(false);
  });

  it('another failure shows its message and keeps the dialog', async () => {
    const s = server();
    s.failNext('PATCH', /\/board$/, 422, 'an item\'s text must not be empty');
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    await saveDialog();
    expect(dialogOpen()).toBe(true);
    expect(text(topPanel().querySelector('.item-err'))).toBe('an item\'s text must not be empty');
    expect(lines()).toEqual(['Fox → 1']);
  });

  it('limits: text required and capped, messages capped, at most 40 items', async () => {
    await renderQuiz(server([]));
    await openItem('Add item to question 1');
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    typeInto(field('text'), '   ');
    await settle();
    expect(byName(topPanel(), 'Save')!.disabled).toBe(true);
    typeInto(field('text'), 'Fox');
    await settle();
    expect(byName(topPanel(), 'Save')!.disabled).toBe(false);
    expect([field('text').maxLength, field('right').maxLength, field('wrong').maxLength]).toEqual([500, 1000, 1000]);
    cleanup();
    const forty = Array.from({ length: 40 }, (_, n) => item(`i${String(n).padStart(8, '0')}`, `Item ${n}`, []));
    await renderQuiz(server(forty));
    const add = byName(card(), 'Add item to question 1')!;
    expect([add.disabled, add.title]).toEqual([true, 'At most 40 items']);
  });

  it('one save at a time: the trash buttons wait while a save runs', async () => {
    const s = server([FOX, item('iaaaaaaa2', 'Owl', [Z2])]);
    const gate = s.hold('PATCH', /\/board$/);
    await renderQuiz(s);
    await openItem('Edit item "Fox"');
    typeInto(field('text'), 'Fox two');
    byName(topPanel(), 'Save')!.click();
    await settle();
    const trash = () => [...card().querySelectorAll<HTMLButtonElement>('.board-items button[data-glyph="trash"]')];
    expect(trash().map((b) => [b.disabled, b.title])).toEqual([[true, WAIT_TITLE], [true, WAIT_TITLE]]);
    gate.release();
    await settle();
    expect(trash().map((b) => b.disabled)).toEqual([false, false]);
  });

  it('focus: after adding, the new item\'s pencil; after a delete, the next item, else + Add item', async () => {
    const s = server([FOX, item('iaaaaaaa2', 'Owl', [Z2])]);
    await renderQuiz(s);
    await openItem('Add item to question 1');
    typeInto(field('text'), 'Hare');
    await saveDialog();
    expect(document.activeElement).toBe(byName(card(), 'Edit item "Hare"'));
    for (const [gone, next] of [['Fox', 'Edit item "Owl"'], ['Owl', 'Edit item "Hare"'], ['Hare', 'Add item to question 1']]) {
      byName(card(), `Delete item "${gone}"`)!.click();
      await settle();
      byName(card().querySelector('.board-ask')!, 'Delete')!.click();
      await settle();
      expect(document.activeElement).toBe(byName(card(), next!));
    }
  });

  it('an archived version shows no item controls', async () => {
    await renderQuiz(server(), { version: { state: 'archived' } });
    expect(card().querySelectorAll('.board-items button')).toHaveLength(0);
    expect(byName(card(), 'Add item to question 1')).toBeUndefined();
  });
});
