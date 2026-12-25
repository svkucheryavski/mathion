import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  QuizServer, q, opt, renderQuiz, cleanup, settle, panel, topPanel, cards, rows, byName, typeInto, press, said as announced,
  toastTexts, text, mkVersion,
} from './support/quizHarness.svelte';
import { DISCARD_PROMPT, FORBIDDEN_TITLE, WAIT_TITLE } from '../lib/quizEdits.svelte';
import { versionPermissions } from '../lib/versionPermissions';
import { DISCARD } from '../lib/editorReasons';
import { toasts } from '../stores/toasts.svelte';

afterEach(cleanup);

const addQ = () => byName(panel(), 'Add question')!;
const area = () => topPanel().querySelector<HTMLTextAreaElement>('textarea')!;
const footBtn = (label: string) =>
  [...topPanel().querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => text(b) === label)!;
const posts = (s: QuizServer) => s.writes().filter((c) => c.method === 'POST' && c.path === '/api/items/7/questions');
const isL3Open = () => document.querySelectorAll('section.modal-panel').length === 2;
const radio = (label: string) =>
  [...topPanel().querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) => text(r.closest('label')) === label)!;

describe('Adding a question (5d T8)', () => {
  it('"+ Add question" waits for the list; it is absent when the version forbids structure', async () => {
    const s = new QuizServer([q({ id: 1 })]);
    const hold = s.hold('GET', /\/items\/7\/questions$/);
    await renderQuiz(s);
    expect(addQ().disabled).toBe(true);
    hold.release();
    await settle();
    expect(addQ().disabled).toBe(false);
    cleanup();
    await renderQuiz(new QuizServer([q({ id: 1 })]), { version: { state: 'published' } });
    expect(byName(panel(), 'Add question')).toBeUndefined();
  });

  it('opens New question directly with focus on the checked type; a type change alone is not a change', async () => {
    const s = new QuizServer([]);
    const r = await renderQuiz(s);
    addQ().click();
    await settle();
    expect(text(topPanel().querySelector('h2'))).toBe('New question');
    expect(document.activeElement).toBe(radio('Single choice'));
    radio('Number').click();
    await settle();
    expect(r.anyDirty()).toBe('false');
    expect(topPanel().querySelector('input[aria-label="Decimals"]')).not.toBeNull();
    footBtn('Cancel').click();
    await settle();
    expect(isL3Open()).toBe(false);
    expect(posts(s)).toEqual([]);
    expect(document.activeElement).toBe(addQ());
  });

  it('typed text is unsaved work; Cancel asks in the footer first (#13)', async () => {
    const r = await renderQuiz(new QuizServer([]));
    addQ().click();
    await settle();
    typeInto(area(), 'Draft');
    expect(r.anyDirty()).toBe('true');
    footBtn('Cancel').click();
    await settle();
    expect(text(topPanel().querySelector('footer.modal-foot .inline-confirm .warning'))).toBe(DISCARD);
    expect(isL3Open()).toBe(true);
  });

  it('choice: one create; the card is added at the end; its "+ Add answer" row opens with focus', async () => {
    const s = new QuizServer([q({ id: 1 })], [opt(11, 1, 'A', true), opt(12, 1, 'B')]);
    await renderQuiz(s);
    const trees = () => s.calls.filter((c) => c.path.endsWith('/admin-tree')).length;
    const before = trees();
    addQ().click();
    await settle();
    expect(footBtn('Add question').disabled).toBe(true);
    typeInto(area(), 'Pick one');
    footBtn('Add question').click();
    await settle();
    await settle();
    expect(posts(s).map((c) => c.body)).toEqual([{ text_md: 'Pick one', type: 'single_choice' }]);
    expect(isL3Open()).toBe(false);
    expect(cards().length).toBe(2);
    expect(trees()).toBe(before + 1);
    expect(document.activeElement).toBe(cards()[1].querySelector('.ans-add input'));
  });

  it('choice whose answers fail to load: focus goes to the new card\'s pencil', async () => {
    const s = new QuizServer([]);
    s.failNext('GET', /\/questions\/1000\/options$/, 500, 'Boom');
    await renderQuiz(s);
    addQ().click();
    await settle();
    typeInto(area(), 'Pick one');
    footBtn('Add question').click();
    await settle();
    await settle();
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
  });

  it('Number: valid only with a number and decimals; one create with both; focus on the new card\'s pencil', async () => {
    const s = new QuizServer([]);
    await renderQuiz(s);
    addQ().click();
    await settle();
    radio('Number').click();
    await settle();
    typeInto(area(), 'How much?');
    expect(footBtn('Add question').disabled).toBe(true);
    typeInto(topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!, '2.5');
    typeInto(topPanel().querySelector<HTMLInputElement>('input[aria-label="Decimals"]')!, '1');
    footBtn('Add question').click();
    await settle();
    expect(posts(s).map((c) => c.body)).toEqual([{ text_md: 'How much?', type: 'numeric_answer', correct_numeric: 2.5, precision: 1 }]);
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
  });

  it('Text: one create with the answer', async () => {
    const s = new QuizServer([]);
    await renderQuiz(s);
    addQ().click();
    await settle();
    radio('Text').click();
    await settle();
    typeInto(area(), 'Name it');
    typeInto(topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!, ' vector ');
    footBtn('Add question').click();
    await settle();
    expect(posts(s).map((c) => c.body)).toEqual([{ text_md: 'Name it', type: 'text_answer', correct_text: 'vector' }]);
  });

  it('Text kinds: a maths answer is drawn and created with its kind; the kind alone is no change', async () => {
    const s = new QuizServer([]);
    const r = await renderQuiz(s);
    addQ().click();
    await settle();
    radio('Text').click();
    await settle();
    radio('Maths formula').click();
    await settle();
    expect(r.anyDirty()).toBe('false');
    expect(text(topPanel().querySelector('.nq-hint'))).toBe('Checked at 20 random points, within 0.001%.');
    typeInto(area(), 'Area?');
    const f = topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!;
    expect([f.maxLength, f.getAttribute('autocapitalize'), f.getAttribute('spellcheck')]).toEqual([500, 'off', 'false']);
    typeInto(f, 'x^');
    await settle();
    expect(f.getAttribute('aria-invalid')).toBe('true');
    expect(text(document.getElementById(f.getAttribute('aria-describedby') ?? ''))).not.toBe('');
    typeInto(f, 'x^2/2');
    await settle();
    expect(topPanel().querySelector('.formula-box math mfrac')).not.toBeNull();
    expect([f.getAttribute('aria-invalid'), f.getAttribute('aria-describedby')]).toEqual([null, null]);
    footBtn('Add question').click();
    await settle();
    expect(posts(s).map((c) => c.body)).toEqual([{ text_md: 'Area?', type: 'text_answer', correct_text: 'x^2/2', text_kind: 'math' }]);
    expect(text(cards()[0].querySelector('.qchip'))).toBe('Text · maths formula');
  });

  it('Text kinds: a maths answer keeps spaces the formula grammar does not know', async () => {
    const s = new QuizServer([]);
    await renderQuiz(s);
    addQ().click();
    await settle();
    radio('Text').click();
    await settle();
    radio('Maths formula').click();
    await settle();
    typeInto(area(), 'Area?');
    typeInto(topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!, ' \u2003x ');
    await settle();
    footBtn('Add question').click();
    await settle();
    expect(posts(s).map((c) => (c.body as { correct_text: string }).correct_text)).toEqual(['\u2003x']);
  });

  it('Text kinds: a chemistry answer gets its hint', async () => {
    await renderQuiz(new QuizServer([]));
    addQ().click();
    await settle();
    radio('Text').click();
    await settle();
    radio('Chemical formula').click();
    await settle();
    expect(text(topPanel().querySelector('.nq-hint'))).toBe('Exact match: capital letters count, spaces do not.');
    const answer = topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!;
    const help = document.getElementById(answer.getAttribute('aria-describedby')!)!;
    expect([...help.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'For example: [Cu(H2O)6]^2+(aq) + 4NH3(aq) <-> [Cu(NH3)4(H2O)2]^2+(aq) + 4H2O(l)',
      'A number after an element is its count (H2O). A charge goes after ^, count first (Fe^3+, e^-). '
        + 'States are (s), (l), (g), (aq). * joins a hydrate (CuSO4*5H2O). -> and <-> are the arrows.',
    ]);
    radio('Maths formula').click();
    await settle();
    expect(topPanel().querySelector('.chem-help')).toBeNull();
  });

  it('fields the chosen type hides are not unsaved work', async () => {
    const r = await renderQuiz(new QuizServer([]));
    addQ().click();
    await settle();
    radio('Number').click();
    await settle();
    typeInto(topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!, '5');
    expect(r.anyDirty()).toBe('true');
    radio('Single choice').click();
    await settle();
    expect(r.anyDirty()).toBe('false');
    footBtn('Cancel').click();
    await settle();
    expect(isL3Open()).toBe(false);
  });

  it('Number errors are linked to their own fields', async () => {
    await renderQuiz(new QuizServer([]));
    addQ().click();
    await settle();
    radio('Number').click();
    await settle();
    const ans = topPanel().querySelector<HTMLInputElement>('input[aria-label="Answer"]')!;
    const dec = topPanel().querySelector<HTMLInputElement>('input[aria-label="Decimals"]')!;
    typeInto(ans, 'abc');
    typeInto(dec, 'x');
    await settle();
    const said = (el: HTMLInputElement) => text(document.getElementById(el.getAttribute('aria-describedby') ?? ''));
    expect(said(ans)).not.toBeNull();
    expect(said(ans)).not.toBe('');
    expect(said(dec)).toBe('Decimals must be a whole number from 0 to 10.');
    expect(said(ans)).not.toBe(said(dec));
  });

  it('a slow answer load for a new choice question does not interrupt work the author moved on to', async () => {
    const s = new QuizServer([q({ id: 1, type: 'numeric_answer', correct_numeric: 5, precision: 0 })]);
    const hold = s.hold('GET', /\/questions\/1000\/options$/);
    await renderQuiz(s);
    addQ().click();
    await settle();
    typeInto(area(), 'Pick one');
    footBtn('Add question').click();
    await settle();
    await settle();
    byName(cards()[0], 'Edit the answer to question 1')!.click();
    await settle();
    const f = cards()[0].querySelector<HTMLInputElement>('input[aria-label="Answer"]')!;
    typeInto(f, '9');
    hold.release();
    await settle();
    await settle();
    expect(panel().querySelector('.inline-confirm')).toBeNull();
    expect(cards()[0].querySelector<HTMLInputElement>('input[aria-label="Answer"]')?.value).toBe('9');
    expect(cards()[1].querySelector('.ans-add input')).toBeNull();
    expect(document.activeElement).toBe(f);
  });

  it('a failed create keeps the modal open with the error inside', async () => {
    const s = new QuizServer([]);
    s.failNext('POST', /\/items\/7\/questions$/, 409, 'Version is not editable');
    await renderQuiz(s);
    addQ().click();
    await settle();
    typeInto(area(), 'Q');
    footBtn('Add question').click();
    await settle();
    expect(isL3Open()).toBe(true);
    expect(text(topPanel().querySelector('.nq-err'))).toBe('Version is not editable');
  });

  it('R10: a 409 on a focused Add question keeps the modal open, the text and error, and focus inside it', async () => {
    const s = new QuizServer([]);
    s.failNext('POST', /\/items\/7\/questions$/, 409, 'Version is not editable');
    const r = await renderQuiz(s);
    addQ().click();
    await settle();
    typeInto(area(), 'Late');
    const add = footBtn('Add question');
    add.focus();
    add.click();
    await settle();
    const published = mkVersion({ state: 'published' });
    r.props.modal.version = published;
    r.props.modal.perms = versionPermissions(published);
    await settle();
    expect(isL3Open()).toBe(true);
    expect(area().value).toBe('Late');
    expect(text(topPanel().querySelector('.nq-err'))).toBe('Version is not editable');
    expect(footBtn('Add question').disabled).toBe(true);
    expect(footBtn('Add question').title).toBe(FORBIDDEN_TITLE);
    expect(document.activeElement).toBe(area());     // never left on the disabled button
  });

  it('⌘S in New question creates once and never reaches the item modal', async () => {
    const s = new QuizServer([]);
    await renderQuiz(s);
    addQ().click();
    await settle();
    typeInto(area(), 'Quick');
    const e = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    const pd = vi.spyOn(e, 'preventDefault');
    area().dispatchEvent(e);
    await settle();
    expect(pd).toHaveBeenCalledTimes(1);
    expect(posts(s).map((c) => c.body)).toEqual([{ text_md: 'Quick', type: 'single_choice' }]);
  });

  it('a stale create success after the page left the version unlocks the modal and announces nothing', async () => {
    const s = new QuizServer([]);
    const hold = s.hold('POST', /\/items\/7\/questions$/);
    const r = await renderQuiz(s);
    addQ().click();
    await settle();
    typeInto(area(), 'New');
    footBtn('Add question').click();
    await settle();
    (r.props.modal as { stillOnVid: () => boolean }).stillOnVid = () => false;
    hold.release();
    await settle();
    expect(await announced()).not.toBe('Saved');
    expect(footBtn('Cancel').disabled).toBe(false);
  });
});

describe('The list refresh after a failed Add question', () => {
  // A failed create; its question-list refresh waits until release().
  async function failedAdd(s: QuizServer) {
    s.failNext('POST', /^\/api\/items\/7\/questions$/, 500, 'Boom');
    const refresh = s.hold('GET', /^\/api\/items\/7\/questions$/);
    addQ().click();
    await settle();
    typeInto(area(), 'Pick one');
    footBtn('Add question').click();
    await settle();
    footBtn('Cancel').click();
    await settle();
    footBtn('Discard').click();
    await settle();
    expect(isL3Open()).toBe(false);
    return refresh;
  }

  it('a late refresh that removes the focused card moves focus to the nearest card', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    await renderQuiz(s);
    const refresh = await failedAdd(s);
    byName(cards()[0]!, 'Delete question 1')!.focus();
    s.questions.splice(0, 1);   // another author deleted question 1
    refresh.release();
    await settle();
    expect(cards()).toHaveLength(1);
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Edit question 1'));
  });

  it('focus already off the cards stays there when a late refresh removes a card', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    await renderQuiz(s);
    const refresh = await failedAdd(s);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    s.questions.splice(0, 1);
    refresh.release();
    await settle();
    expect(cards()).toHaveLength(1);
    expect(document.activeElement).toBe(document.body);
  });

  it('a late refresh that reorders the cards keeps focus in an open question dialog', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    await renderQuiz(s);
    const refresh = await failedAdd(s);
    byName(cards()[0]!, 'Edit question 1')!.click();
    await settle();
    const box = area();
    box.focus();
    expect(document.activeElement).toBe(box);
    s.questions[0]!.order = 2; s.questions[1]!.order = 1;   // another author swapped them
    refresh.release();
    await settle();
    expect(box.isConnected).toBe(true);
    expect(document.activeElement).toBe(box);
  });

  it('a late refresh that keeps the focused control leaves focus there', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    await renderQuiz(s);
    const refresh = await failedAdd(s);
    const trash = byName(cards()[1]!, 'Delete question 2')!;
    trash.focus();
    s.questions.splice(0, 1);
    refresh.release();
    await settle();
    expect(document.activeElement).toBe(byName(cards()[0]!, 'Delete question 1'));
  });
});

describe('Moving and deleting questions (5d T8)', () => {
  const two = () => new QuizServer([q({ id: 1 }), q({ id: 2 })], [opt(11, 1, 'A', true), opt(21, 2, 'B', true)]);
  // #12: the delete question under a card's head.
  const cardAsk = (card: HTMLElement) => card.querySelector<HTMLElement>('.qask .inline-confirm');
  async function confirmDelete(i: number, n: number) {
    byName(cards()[i], `Delete question ${n}`)!.click();
    await settle();
    cardAsk(cards()[i])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    await settle();
  }

  it('move down: optimistic, announced, one reorder, focus on the other arrow at the end', async () => {
    const s = two();
    await renderQuiz(s);
    byName(cards()[0], 'Move question 1 down')!.click();
    await settle();
    expect(cards().map((c) => c.dataset.qId)).toEqual(['2', '1']);
    expect(await announced()).toBe('Question moved to position 2 of 2');
    expect(s.writes().map((c) => c.body)).toEqual([{ order: [{ id: 2, order: 1 }, { id: 1, order: 2 }] }]);
    expect(document.activeElement).toBe(byName(cards()[1], 'Move question 2 up'));
  });

  it('a failed move toasts and reloads the list', async () => {
    const s = two();
    s.failNext('POST', /\/questions\/reorder$/, 500, 'Nope');
    await renderQuiz(s);
    byName(cards()[0], 'Move question 1 down')!.click();
    await settle();
    expect(toastTexts()).toEqual(['Nope']);
    expect(cards().map((c) => c.dataset.qId)).toEqual(['1', '2']);
  });

  it('the resync failure toast is info', async () => {
    const s = two();
    await renderQuiz(s);
    s.failNext('POST', /\/questions\/reorder$/, 500, 'Nope');
    s.failNext('GET', /\/items\/7\/questions$/, 500, 'Down');
    byName(cards()[0], 'Move question 1 down')!.click();
    await settle();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([
      ['Nope', 'error'],
      ["Couldn't reload the questions — reload the page to see the latest.", 'info'],
    ]);
  });

  it('a failed move keeps focus on the moved card\'s arrows (both directions)', async () => {
    for (const [label, after] of [['Move question 2 up', 'Move question 2 up'], ['Move question 1 down', 'Move question 1 down']] as const) {
      const s = two();
      s.failNext('POST', /\/questions\/reorder$/, 500, 'Nope');
      await renderQuiz(s);
      const card = cards()[label.includes(' 2 ') ? 1 : 0];
      const b = byName(card, label)!;
      b.focus();
      b.click();
      for (let i = 0; i < 3; i++) await settle();
      expect(cards().map((c) => c.dataset.qId)).toEqual(['1', '2']);
      const want = byName(cards()[label.includes(' 2 ') ? 1 : 0], after)!;
      expect([label, document.activeElement]).toEqual([label, want]);
      expect(want.disabled).toBe(false);
      cleanup();
    }
  });

  it('a delete of a question already deleted elsewhere (404) moves focus to the next card', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 }), q({ id: 3 })]);
    s.failNext('DELETE', /\/api\/questions\/2$/, 404, 'Question not found');
    await renderQuiz(s);
    s.questions = s.questions.filter((x) => x.id !== 2);
    const b = byName(cards()[1], 'Delete question 2')!;
    b.focus();
    b.click();
    await settle();
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    for (let i = 0; i < 3; i++) await settle();
    expect(cards().map((c) => c.dataset.qId)).toEqual(['1', '3']);
    expect(toastTexts()).toEqual(['Question not found']);
    expect(document.activeElement).toBe(byName(cards()[1], 'Edit question 2'));
  });

  it('#12: delete asks under the card\'s head; Cancel returns to the trash; Delete removes it and focus goes to the next card, then the previous, then + Add question', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 }), q({ id: 3 })]);
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    const ask = cardAsk(cards()[1])!;
    expect(text(ask.querySelector('.warning'))).toBe('Delete question "Q2"? This cannot be undone.');
    expect(ask.classList.contains('row')).toBe(true);
    expect(ask.classList.contains('end')).toBe(true);   // D42: under a row, under its actions
    expect(text(ask.querySelector('button.confirm'))).toBe('Delete');
    expect(ask.querySelector('button.confirm')!.classList.contains('danger')).toBe(true);
    expect(document.activeElement).toBe(ask.querySelector('button.cancel'));
    ask.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(cardAsk(cards()[1])).toBeNull();
    expect(document.activeElement).toBe(byName(cards()[1], 'Delete question 2'));
    expect(cards().length).toBe(3);
    expect(s.writes()).toEqual([]);
    await confirmDelete(1, 2);
    expect(cards().map((c) => c.dataset.qId)).toEqual(['1', '3']);
    expect(document.activeElement).toBe(byName(cards()[1], 'Edit question 2'));
    await confirmDelete(1, 2);
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
    await confirmDelete(0, 1);
    expect(document.activeElement).toBe(addQ());
  });

  it('#12 D39: another card\'s trash moves the question there, with focus on its Cancel', async () => {
    await renderQuiz(new QuizServer([q({ id: 1 }), q({ id: 2 })]));
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    expect(document.activeElement).toBe(cardAsk(cards()[0])!.querySelector('button.cancel'));
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    expect(cardAsk(cards()[0])).toBeNull();
    expect(document.activeElement).toBe(cardAsk(cards()[1])!.querySelector('button.cancel'));
    expect(panel().querySelectorAll('.inline-confirm').length).toBe(1);
  });

  it('#12: while the delete runs, focus is on the busy Delete; a failure keeps the card and returns to its trash', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    const hold = s.hold('DELETE', /\/api\/questions\/2$/);
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    const ok = cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!;
    expect(document.activeElement).toBe(ok);
    expect(ok.getAttribute('aria-busy')).toBe('true');
    hold.fail(500, 'Boom');
    for (let i = 0; i < 3; i++) await settle();
    expect(toastTexts()).toEqual(['Boom']);
    expect(cardAsk(cards()[1])).toBeNull();
    expect(cards().length).toBe(2);
    expect(document.activeElement).toBe(byName(cards()[1], 'Delete question 2'));
  });

  it('#12 R57: focus moved away while the delete runs stays there', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    const hold = s.hold('DELETE', /\/api\/questions\/2$/);
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    const elsewhere = byName(panel(), 'Edit title')!;
    elsewhere.focus();
    hold.release();
    for (let i = 0; i < 3; i++) await settle();
    expect(cards().map((c) => c.dataset.qId)).toEqual(['1']);
    expect(document.activeElement).toBe(elsewhere);
  });

  it('the per-quiz lock: during a move, other structure controls wait; the moving card\'s arrows do not', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 }), q({ id: 3 })]);
    const hold = s.hold('POST', /\/questions\/reorder$/);
    await renderQuiz(s);
    byName(cards()[1], 'Move question 2 down')!.click();
    await settle();
    const moved = cards()[2];
    expect(byName(moved, 'Move question 3 up')!.disabled).toBe(false);
    const other = cards()[0];
    for (const b of [byName(other, 'Move question 1 down')!, byName(other, 'Delete question 1')!, addQ()]) {
      expect(b.disabled).toBe(true);
      expect(b.title).toBe(WAIT_TITLE);
    }
    byName(moved, 'Move question 3 up')!.click();
    hold.release();
    await settle();
    expect(s.writes().length).toBe(1);
  });

  it('#12 R49: Delete while another card moves withdraws; the trash is disabled, so focus goes to the card\'s ✎ (never <body>)', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 }), q({ id: 3 })]);
    s.hold('POST', /\/questions\/reorder$/);
    await renderQuiz(s);
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    byName(cards()[1], 'Move question 2 down')!.click();
    await settle();
    expect(byName(cards()[0], 'Delete question 1')!.disabled).toBe(true);
    cardAsk(cards()[0])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    await settle();
    expect(cardAsk(cards()[0])).toBeNull();
    expect(s.writes().filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
  });

  it('#12: Cancel while the trash is disabled (another card moves) returns focus to the card\'s ✎ (never <body>)', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 }), q({ id: 3 })]);
    s.hold('POST', /\/questions\/reorder$/);
    await renderQuiz(s);
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    byName(cards()[1], 'Move question 2 down')!.click();
    await settle();
    const cancel = cardAsk(cards()[0])!.querySelector<HTMLButtonElement>('button.cancel')!;
    cancel.focus();
    cancel.click();
    await settle();
    expect(cardAsk(cards()[0])).toBeNull();
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
  });

  it('#12 R49: the right to delete going while it asks withdraws the question; focus goes to the card\'s ✎', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    const r = await renderQuiz(s);
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    expect(document.activeElement).toBe(cardAsk(cards()[0])!.querySelector('button.cancel'));
    const published = mkVersion({ state: 'published' });
    r.props.modal.version = published;
    r.props.modal.perms = versionPermissions(published);
    await settle();
    expect(byName(cards()[0], 'Delete question 1')).toBeUndefined();
    expect(cardAsk(cards()[0])).toBeNull();
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
    expect(s.writes()).toEqual([]);
  });

  it('#12: focus on the deleting card\'s own trash when the card goes moves to the next card (never <body>)', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 }), q({ id: 3 })]);
    const hold = s.hold('DELETE', /\/api\/questions\/2$/);
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    const own = byName(cards()[1], 'Delete question 2')!;
    expect(own.disabled).toBe(false);
    own.focus();
    hold.release();
    for (let i = 0; i < 3; i++) await settle();
    expect(cards().map((c) => c.dataset.qId)).toEqual(['1', '3']);
    expect(document.activeElement).toBe(byName(cards()[1], 'Edit question 2'));
  });

  it('the per-question lock: an answer write disables that question\'s move and delete', async () => {
    const s = two();
    const hold = s.hold('PATCH', /\/api\/options\/11$/);
    await renderQuiz(s);
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    typeInto(cards()[0].querySelector<HTMLInputElement>('input.inline-input')!, 'A2');
    press(cards()[0].querySelector('input.inline-input')!, 'Enter');
    await settle();
    expect(byName(cards()[0], 'Move question 1 down')!.disabled).toBe(true);
    expect(byName(cards()[0], 'Delete question 1')!.title).toBe(WAIT_TITLE);
    expect(byName(cards()[1], 'Move question 2 up')!.disabled).toBe(false);
    hold.release();
    await settle();
  });

  it('#14: deleting the question that holds a changed edit asks the discard question first, at the edit', async () => {
    const s = two();
    await renderQuiz(s);
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    const f = cards()[0].querySelector<HTMLInputElement>('input.inline-input')!;
    typeInto(f, 'changed');
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    const d10 = cards()[0].querySelector<HTMLElement>('.inline-row .inline-confirm')!;
    expect(text(d10.querySelector('.warning'))).toBe(DISCARD_PROMPT);
    expect(document.activeElement).toBe(d10.querySelector('button.cancel'));
    d10.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(document.activeElement).toBe(f);
    expect(f.value).toBe('changed');
    expect(s.writes()).toEqual([]);
  });

  it('#14 then #12: on Discard the delete question follows under the card\'s head; its Cancel returns to the trash', async () => {
    const s = two();
    await renderQuiz(s);
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    typeInto(cards()[0].querySelector<HTMLInputElement>('input.inline-input')!, 'changed');
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    expect(cardAsk(cards()[0])).toBeNull();
    cards()[0].querySelector<HTMLButtonElement>('.inline-row .inline-confirm button.confirm')!.click();
    await settle();
    expect(cards()[0].querySelector('input.inline-input')).toBeNull();
    expect(document.activeElement).toBe(cardAsk(cards()[0])!.querySelector('button.cancel'));
    cardAsk(cards()[0])!.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(document.activeElement).toBe(byName(cards()[0], 'Delete question 1'));
    expect(s.writes()).toEqual([]);
  });

  it('Delete after a dirty edit opened elsewhere asks D10', async () => {
    const s = two();
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    const f = cards()[0].querySelector<HTMLInputElement>('input.inline-input')!;
    typeInto(f, 'changed');
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    // One question on screen: the delete question gives way to D10 at the edit.
    expect(cardAsk(cards()[1])).toBeNull();
    const d10 = cards()[0].querySelector<HTMLElement>('.inline-row .inline-confirm')!;
    expect(text(d10.querySelector('.warning'))).toBe(DISCARD_PROMPT);
    expect(document.activeElement).toBe(d10.querySelector('button.cancel'));
    expect(s.writes()).toEqual([]);
    d10.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle();
    expect(document.activeElement).toBe(f);
    expect(f.value).toBe('changed');
    expect(cards().length).toBe(2);
    expect(s.writes()).toEqual([]);
  });

  it('Delete after a dirty edit opened elsewhere: Discard drops the edit and the delete runs', async () => {
    const s = two();
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    typeInto(cards()[0].querySelector<HTMLInputElement>('input.inline-input')!, 'changed');
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    cards()[0].querySelector<HTMLButtonElement>('.inline-row .inline-confirm button.confirm')!.click();
    await settle();
    await settle();
    expect(cards()[0].querySelector('input.inline-input')).toBeNull();
    expect(s.writes().map((c) => [c.method, c.path])).toEqual([['DELETE', '/api/questions/2']]);
    expect(cards().map((c) => c.dataset.qId)).toEqual(['1']);
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
  });

  it('Delete after a D10 Discard that fails returns focus to the trash', async () => {
    const s = two();
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    typeInto(cards()[0].querySelector<HTMLInputElement>('input.inline-input')!, 'changed');
    const hold = s.hold('DELETE', /\/questions\/2$/);
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    cards()[0].querySelector<HTMLButtonElement>('.inline-row .inline-confirm button.confirm')!.click();
    await settle();
    // Never <body> while the delete runs: the card's trash.
    expect(document.activeElement).toBe(byName(cards()[1], 'Delete question 2'));
    hold.fail(500, 'Nope');
    await settle();
    await settle();
    expect(cards().length).toBe(2);
    expect(document.activeElement).toBe(byName(cards()[1], 'Delete question 2'));
  });

  it('Delete while the edit already asks D10 gives way to that question (R53)', async () => {
    const s = two();
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    typeInto(cards()[0].querySelector<HTMLInputElement>('input.inline-input')!, 'changed');
    // Another inline opener asks D10 (dialogs wait for the delete question, item 5).
    byName(cards()[0], 'Add answer to question 1')!.click();
    await settle();
    const d10 = () => cards()[0].querySelector<HTMLElement>('.inline-row .inline-confirm');
    expect(d10()).not.toBeNull();
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    // The question already open wins: the delete goes, focus returns to it.
    expect(cardAsk(cards()[1])).toBeNull();
    expect(document.activeElement).toBe(d10()!.querySelector('button.cancel'));
    expect(s.writes()).toEqual([]);
    expect(cards().length).toBe(2);
  });

  it('Delete after a clean edit opened elsewhere closes that edit', async () => {
    const s = two();
    await renderQuiz(s);
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!.click();
    await settle();
    cardAsk(cards()[1])!.querySelector<HTMLButtonElement>('button.confirm')!.click();
    await settle();
    await settle();
    expect(s.writes().map((c) => [c.method, c.path])).toEqual([['DELETE', '/api/questions/2']]);
    expect(cards()[0].querySelector('input.inline-input')).toBeNull();
  });

  it('structure controls are absent when published, archived and disabled', async () => {
    for (const v of [{ state: 'published' as const }, { state: 'archived' as const }, { is_disabled: true }]) {
      await renderQuiz(two(), { version: v });
      expect(byName(cards()[0], 'Move question 1 down')).toBeUndefined();
      expect(byName(cards()[0], 'Delete question 1')).toBeUndefined();
      expect(byName(panel(), 'Add question')).toBeUndefined();
      cleanup();
    }
  });
});

describe('Unsaved work across edit kinds (5d T8)', () => {
  it('each edit kind reports unsaved work only when changed; a page discard closes it', async () => {
    const s = new QuizServer(
      [q({ id: 1 }), q({ id: 2, type: 'numeric_answer', correct_numeric: 5, precision: 0 }),
       q({ id: 3, type: 'text_answer', correct_text: 'v' })],
      [opt(11, 1, 'A', true)],
    );
    const r = await renderQuiz(s);
    // A draft's Text answer edits in its answer dialog.
    const FIELDS = 'input.inline-input, input[aria-label="Answer"], input[aria-label="Correct answer"]';
    const field = () => document.querySelector<HTMLInputElement>(FIELDS)!;
    const openers: [string, () => HTMLButtonElement][] = [
      ['answer text', () => rows(cards()[0])[0].querySelector<HTMLButtonElement>('button.ans-edit')!],
      ['add answer', () => cards()[0].querySelector<HTMLButtonElement>('button.ans-add-btn')!],
      ['Number', () => byName(cards()[1], 'Edit the answer to question 2')!],
      ['Text', () => byName(cards()[2], 'Edit the answer to question 3')!],
    ];
    for (const [kind, opener] of openers) {
      opener().click();
      await settle();
      expect([kind, r.anyDirty()]).toEqual([kind, 'false']);
      typeInto(field(), `${kind} changed`);
      expect([kind, r.anyDirty()]).toEqual([kind, 'true']);
      r.registry().discardAll();
      await settle();
      expect([kind, r.anyDirty(), document.querySelector(FIELDS)])
        .toEqual([kind, 'false', null]);
    }
    addQ().click();
    await settle();
    typeInto(area(), 'Draft');
    expect(r.anyDirty()).toBe('true');
    r.registry().discardAll();
    await settle();
    expect(isL3Open()).toBe(false);
    expect(s.writes()).toEqual([]);
  });
});

describe('403/409 and the focus fallback (5d T8)', () => {
  it('a 409 on save keeps the field open with its text and reloads the tree; it survives the permission flip', async () => {
    const s = new QuizServer([q({ id: 1, type: 'text_answer', correct_text: 'old' })]);
    s.failNext('PATCH', /\/api\/questions\/1$/, 409, 'Version is not editable');
    // Published: a plain Text answer edits in place there.
    const r = await renderQuiz(s, { version: { state: 'published' } });
    const trees = () => s.calls.filter((c) => c.path.endsWith('/admin-tree')).length;
    const before = trees();
    byName(cards()[0], 'Edit the answer to question 1')!.click();
    await settle();
    const f = () => cards()[0].querySelector<HTMLInputElement>('input[aria-label="Answer"]')!;
    typeInto(f(), 'new');
    press(f(), 'Enter');
    await settle();
    cards()[0].querySelector<HTMLButtonElement>('.inline-confirm button.confirm')!.click();
    await settle();
    expect(trees()).toBe(before + 1);
    expect(f().value).toBe('new');
    expect(text(cards()[0].querySelector('.inline-err'))).toBe('Version is not editable');
    // The reloaded tree says archived: controls the state forbids disappear, the open field stays.
    const archived = mkVersion({ state: 'archived' });
    r.props.modal.version = archived;
    r.props.modal.perms = versionPermissions(archived);
    await settle();
    expect(byName(cards()[0], 'Edit question 1')).toBeUndefined();
    expect(f().value).toBe('new');
    // R10: the field can now only be cancelled — ✓ is disabled and Enter sends nothing.
    const sent = s.writes().length;
    expect(byName(cards()[0], FORBIDDEN_TITLE)!.disabled).toBe(true);
    press(f(), 'Enter');
    await settle();
    expect(s.writes().length).toBe(sent);
    expect(f().value).toBe('new');
    press(f(), 'Escape');
    await settle();
    expect(document.activeElement).toBe(panel().querySelector('header.modal-head button[aria-label="Close"]'));
  });

  it('a 409 that removed the focused control moves focus to the card\'s ✎ (R6)', async () => {
    const s = new QuizServer([q({ id: 1 })], [opt(11, 1, 'Eleven', true), opt(12, 1, 'Twelve')]);
    const hold = s.hold('POST', /\/options\/reorder$/);
    const r = await renderQuiz(s);
    byName(rows(cards()[0])[0], 'Move answer "Eleven" down')!.click();
    await settle();
    // Eleven is now last, so its "down" is disabled and focus sits on its "up".
    expect(document.activeElement).toBe(byName(rows(cards()[0])[1], 'Move answer "Eleven" up'));
    // The reload says published: the arrows go (D13), and focus with them.
    const published = mkVersion({ state: 'published' });
    r.props.modal.version = published;
    r.props.modal.perms = versionPermissions(published);
    hold.fail(409, 'Version is not editable');
    for (let i = 0; i < 3; i++) await settle();   // reject → tree reload → tick → fallback
    expect(document.activeElement).toBe(byName(cards()[0], 'Edit question 1'));
    expect(toastTexts()).toEqual(['Version is not editable']);
  });

  it('a failed write\'s re-fetch is skipped when its question is gone', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })], [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(21, 2, 'C', true)]);
    const hold = s.hold('PATCH', /\/api\/options\/12$/);
    s.failNext('POST', /\/questions\/reorder$/, 500, 'Nope');
    await renderQuiz(s);
    rows(cards()[0])[1].querySelector<HTMLButtonElement>('button.ans-mark')!.click();
    await settle();
    // Question 1 is deleted elsewhere; a failed move re-syncs the list without it.
    s.questions = s.questions.filter((x) => x.id !== 1);
    byName(cards()[1], 'Move question 2 up')!.click();
    await settle();
    expect(cards().map((c) => c.dataset.qId)).toEqual(['2']);
    const gets = () => s.calls.filter((c) => c.method === 'GET' && c.path === '/api/questions/1/options').length;
    const before = gets();
    hold.fail(404, 'Option not found');
    await settle();
    expect(gets()).toBe(before);
    expect(toastTexts()).toEqual(['Nope', 'Option not found']);
  });
});
