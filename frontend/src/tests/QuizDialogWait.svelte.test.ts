// Item 5: a dialog opener waits for a checked write, so a refusal's question never opens behind a dialog.
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  QuizServer, q, opt, board, refusal, renderQuiz, cleanup, settle, panel, cards, rows, byName, typeInto, press,
} from './support/quizHarness.svelte';
import { DIALOG_WAIT_MS } from '../lib/quizEdits.svelte';
import { navigate } from '../lib/router.svelte';

afterEach(cleanup);

const dialogs = () => document.querySelectorAll('section.modal-panel').length - 1;
const marker = (r: HTMLElement) => r.querySelector<HTMLButtonElement>('button.ans-mark')!;
const keyLine = (c: HTMLElement) => c.querySelector<HTMLElement>('.ans-ask .inline-confirm');
// Past the openers' 50 ms poll, then settled.
const settle3 = async () => { await new Promise((r) => setTimeout(r, 120)); for (let i = 0; i < 3; i++) await settle(); };
const tap = async (b: HTMLButtonElement | null | undefined) => { b!.focus(); b!.click(); await settle(); };
const server = () => new QuizServer(
  [q({ id: 1, type: 'multiple_choice' }), q({ id: 2 }), q({ id: 3, type: 'drag_and_drop', board: board() })],
  [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C')],
);
// A marker save of question 1, held until the test answers it.
async function heldMark(s: QuizServer) {
  const gate = s.hold('PATCH', /\/api\/options\/12$/);
  marker(rows(cards()[0]!)[1]!).click();
  await settle();
  return gate;
}

describe('item 5: dialog openers wait for a checked write', () => {
  it('Edit question during a refused save: no dialog, the question has the focus', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
    gate.fail(412, refusal());
    await settle3();
    expect(dialogs()).toBe(0);
    const ask = keyLine(cards()[0]!);
    expect(ask).not.toBeNull();
    expect(ask!.contains(document.activeElement)).toBe(true);
  });

  it('Edit question during a save that succeeds: the dialog opens after it', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
    gate.release();
    await settle3();
    expect(dialogs()).toBe(1);
  });

  it('a 500 during the save: the dialog opens after it', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    gate.fail(500, 'boom');
    await settle3();
    expect(dialogs()).toBe(1);
  });

  it.each([
    ['Add explanation', () => byName(cards()[1]!, 'Add explanation to question 2')],
    ['Add question', () => byName(panel(), 'Add question')],
    ['a board dialog', () => byName(cards()[2]!, 'Add zone to question 3')],
  ])('%s waits for the save, then opens', async (_, opener) => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(opener());
    expect(dialogs()).toBe(0);
    gate.release();
    await settle3();
    expect(dialogs()).toBe(1);
  });

  it('a board dialog during a refused save does not open', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[2]!, 'Add zone to question 3'));
    gate.fail(412, refusal());
    await settle3();
    expect(dialogs()).toBe(0);
    expect(keyLine(cards()[0]!)).not.toBeNull();
  });

  it('while the question waits, ✎ does nothing; after Cancel a click opens', async () => {
    const s = server();
    await renderQuiz(s);
    s.refuseNext('PATCH', /\/api\/options\/12$/);
    marker(rows(cards()[0]!)[1]!).click();
    await settle3();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
    await tap(byName(keyLine(cards()[0]!)!, 'Cancel'));
    await settle3();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(1);
  });

  it('Keep mine: openers stay absorbed through the resend', async () => {
    const s = server();
    await renderQuiz(s);
    s.refuseNext('PATCH', /\/api\/options\/12$/);
    marker(rows(cards()[0]!)[1]!).click();
    await settle3();
    const resend = s.hold('PATCH', /\/api\/options\/12$/);
    await tap(byName(keyLine(cards()[0]!)!, 'Keep mine'));
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
    resend.release();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Reload: the window is rebuilt and nothing opens', async () => {
    const s = server();
    const r = await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    gate.fail(412, refusal());
    await settle3();
    await tap(byName(keyLine(cards()[0]!)!, 'Reload'));
    await settle3();
    expect(dialogs()).toBe(0);
    expect(r.remounts()).toBe(1);
  });

  it('two openers during one save: only the newer opens', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(panel(), 'Add question'));
    await tap(byName(cards()[2]!, 'Add zone to question 3'));
    let most = 0;
    let older = false;                                  // the replaced opener's dialog, even for a moment
    const seen = new MutationObserver(() => {
      most = Math.max(most, dialogs());
      older ||= document.querySelector('.nq-title') !== null;
    });
    seen.observe(document.body, { childList: true, subtree: true });
    gate.release();
    await settle3();
    seen.disconnect();
    expect(most).toBe(1);
    expect(older).toBe(false);
    expect(dialogs()).toBe(1);
    expect(document.querySelectorAll('section.modal-panel')[1]?.textContent).toContain('zone');
  });

  it(`a save held past ${DIALOG_WAIT_MS / 1000} s: nothing opens after it`, async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    const start = Date.now();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    vi.spyOn(Date, 'now').mockReturnValue(start + DIALOG_WAIT_MS + 1000);
    await settle3();
    vi.restoreAllMocks();
    gate.release();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('the editor closed while an opener waits: nothing opens, no error', async () => {
    const s = server();
    const r = await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    r.closeModal();
    gate.release();
    await settle3();
    expect(document.querySelectorAll('section.modal-panel').length).toBe(0);
  });

  it('while the delete question shows, ✎ does nothing', async () => {
    const s = server();
    await renderQuiz(s);
    await tap(byName(cards()[0]!, 'Delete question 1'));
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
  });

  it('Codex r1 I1: a second opener during the first one\'s D10 question: the first opens after Discard', async () => {
    const s = server();
    await renderQuiz(s);
    await tap(rows(cards()[0]!)[0]!.querySelector<HTMLButtonElement>('button.ans-edit'));
    typeInto(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!, 'changed');
    await settle();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    await tap(byName(cards()[1]!, 'Add explanation to question 2'));
    await tap(cards()[0]!.querySelector<HTMLElement>('.inline-row .inline-confirm')!.querySelector<HTMLButtonElement>('button.confirm'));
    await settle3();
    expect(dialogs()).toBe(1);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('Codex r1 I2: a refusal answered before the next poll: nothing opens', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    gate.fail(412, refusal());
    await settle(); await settle();
    await tap(byName(keyLine(cards()[0]!)!, 'Cancel'));
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Codex r1 I3: a card deleted while its opener waits: nothing opens, a newer field stays open', async () => {
    const s = new QuizServer(
      [q({ id: 1, type: 'multiple_choice' }), q({ id: 2 })],
      [opt(11, 1, 'A', true), opt(21, 2, 'X', true)],
    );
    await renderQuiz(s);
    const gate = s.hold('DELETE', /\/api\/questions\/1$/);
    await tap(byName(cards()[0]!, 'Delete question 1'));
    await tap(cards()[0]!.querySelector<HTMLElement>('.qask .inline-confirm')!.querySelector<HTMLButtonElement>('button.confirm'));
    await tap(byName(cards()[0]!, 'Edit question 1'));
    await tap(rows(cards()[1]!)[0]!.querySelector<HTMLButtonElement>('button.ans-edit'));
    expect(cards()[1]!.querySelector('input.inline-input')).not.toBeNull();
    gate.release();
    await settle3();
    expect(dialogs()).toBe(0);
    expect(cards().length).toBe(1);
    expect(cards()[0]!.querySelector('input.inline-input')).not.toBeNull();
  });

  it('Codex r1 I4: an opener waiting on the item delete does not open over its refusal', async () => {
    const s = server();
    const r = await renderQuiz(s);
    const { ApiError } = await import('../lib/api');
    let refuse!: (e: unknown) => void;
    r.onDeleteItem.mockImplementation(() => new Promise((_, j) => { refuse = j; }));
    await tap(byName(panel(), 'Delete item'));
    await tap(panel().querySelector<HTMLButtonElement>('[data-action="confirm-delete-item"]'));
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
    refuse(new ApiError(412, 'Someone else changed this meanwhile.', 'changed_elsewhere',
      { unit: 'item', by: 'Lars Holm', at: new Date().toISOString(), no: 8 }));
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Codex r1 M1: a save that ends past the limit, before the next poll: nothing opens', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    const start = Date.now();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    vi.spyOn(Date, 'now').mockReturnValue(start + DIALOG_WAIT_MS + 1000);
    gate.release();
    await settle3();
    vi.restoreAllMocks();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Codex r1 M4: while "Change the answer key?" shows, ✎ does nothing', async () => {
    const s = server();
    await renderQuiz(s, { version: { state: 'published' } });
    marker(rows(cards()[0]!)[1]!).click();
    await settle();
    expect(keyLine(cards()[0]!)).not.toBeNull();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    expect(dialogs()).toBe(0);
  });

  const titleInput = () => panel().querySelector<HTMLInputElement>('header input, .modal-head input')!;

  it('Codex r2 I1: a title save refused and cancelled while an opener waits: nothing opens', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Edit question 2'));
    await tap(byName(panel(), 'Edit title'));
    const was = titleInput().value;
    typeInto(titleInput(), 'New title');
    s.refuseNext('PATCH', /^\/api\/items\/7$/);
    press(titleInput(), 'Enter');
    await settle(); await settle();
    await tap(byName(panel().querySelector<HTMLElement>('.inline-confirm')!, 'Cancel'));
    typeInto(titleInput(), was);
    press(titleInput(), 'Escape');
    await settle();
    gate.release();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Codex r2 I2: a published key confirmation while an opener waits: nothing opens', async () => {
    const s = new QuizServer(
      [q({ id: 1, type: 'multiple_choice' }), q({ id: 2 }), q({ id: 3, type: 'numeric_answer', correct_numeric: 1 })],
      [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C')],
    );
    await renderQuiz(s, { version: { state: 'published' } });
    const gate = s.hold('PATCH', /\/api\/options\/12$/);
    marker(rows(cards()[0]!)[1]!).click();
    await settle();
    await tap(keyLine(cards()[0]!)!.querySelector<HTMLButtonElement>('button.confirm'));
    await tap(byName(cards()[1]!, 'Edit question 2'));
    await tap(byName(cards()[2]!, 'Edit the answer to question 3'));
    const field = cards()[2]!.querySelector<HTMLInputElement>('input.key-input[aria-label="Answer"]')!;
    typeInto(field, '2');
    press(field, 'Enter');
    await settle();
    await tap(cards()[2]!.querySelector<HTMLElement>('.inline-confirm')!.querySelector<HTMLButtonElement>('button.confirm'));
    await settle3();
    gate.release();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Codex r2 I3: the page\'s navigation question while an opener waits: nothing opens after it', async () => {
    const s = server();
    await renderQuiz(s, { page: true });
    const gate = await heldMark(s);
    await tap(byName(panel(), 'Edit title'));
    typeInto(titleInput(), 'Dirty title');
    await settle();
    await tap(byName(cards()[1]!, 'Edit question 2'));
    void navigate('/item5-elsewhere');
    await settle();
    const pageAsk = panel().querySelector<HTMLElement>('.inline-confirm');
    expect(pageAsk).not.toBeNull();
    const shown = pageAsk!.textContent;
    gate.release();
    await settle3();
    // Discard answers whatever shows; the waiting opener never opens a dialog during the navigation.
    expect(panel().querySelector<HTMLElement>('.inline-confirm')?.textContent).toBe(shown);
    await tap(panel().querySelector<HTMLElement>('.inline-confirm')!.querySelector<HTMLButtonElement>('button.confirm'));
    await settle3();
    expect(document.querySelectorAll('section.modal-panel').length).toBeLessThanOrEqual(1);   // the item window, or none
  });

  it('Codex r2 I4: a board item gone while its opener waits: nothing opens', async () => {
    const owl = { key: 'iaaaaaaa1', text: 'Owl', text_html: 'Owl', zones: [], right: '', right_html: '', wrong: '', wrong_html: '' };
    const s = new QuizServer(
      [q({ id: 1, type: 'multiple_choice' }), q({ id: 2 }), q({ id: 3, type: 'drag_and_drop', board: board({ items: [owl] }) })],
      [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C')],
    );
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[2]!, 'Edit item "Owl"'));
    s.questions[2]!.board = board();                            // another author removed the item
    s.failNext('PUT', /\/api\/items\/7\/questions\/reorder$/, 500, 'boom');
    s.failNext('POST', /\/api\/items\/7\/questions\/reorder$/, 500, 'boom');
    await tap(byName(cards()[1]!, 'Move question 2 down'));
    await settle3();
    expect(cards()[2]!.textContent).not.toContain('Owl');
    gate.release();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it('Codex r3 I2: another action\'s D10 question while an opener waits: nothing asks or opens after it', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Add answer to question 2'));
    typeInto(cards()[1]!.querySelector<HTMLInputElement>('input.inline-input')!, 'Unsaved');
    await settle();
    await tap(byName(cards()[2]!, 'Edit question 3'));
    await tap(byName(panel(), 'Edit title'));
    const d10 = () => cards()[1]!.querySelector<HTMLElement>('.inline-confirm');
    expect(d10()).not.toBeNull();
    await tap(d10()!.querySelector<HTMLButtonElement>('button.cancel'));
    expect(d10()).toBeNull();
    gate.release();
    await settle3();
    expect(d10()).toBeNull();
    expect(dialogs()).toBe(0);
  });

  it('Codex r3 M1: Add item clicked at 39 items; a 40th arrives while it waits: nothing opens', async () => {
    const it40 = (n: number) => ({ key: `i${String(n).padStart(8, '0')}`, text: `I${n}`, text_html: `I${n}`, zones: [], right: '', right_html: '', wrong: '', wrong_html: '' });
    const s = new QuizServer(
      [q({ id: 1, type: 'multiple_choice' }), q({ id: 2 }),
        q({ id: 3, type: 'drag_and_drop', board: board({ items: Array.from({ length: 39 }, (_, n) => it40(n)) }) })],
      [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C')],
    );
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[2]!, 'Add item to question 3'));
    s.questions[2]!.board = board({ items: Array.from({ length: 40 }, (_, n) => it40(n)) });
    s.failNext('PUT', /\/api\/items\/7\/questions\/reorder$/, 500, 'boom');
    s.failNext('POST', /\/api\/items\/7\/questions\/reorder$/, 500, 'boom');
    await tap(byName(cards()[1]!, 'Move question 2 down'));
    await settle3();
    gate.release();
    await settle3();
    expect(dialogs()).toBe(0);
  });

  it.each(['Add item to question 3', 'Add zone to question 3', 'Arrange zones of question 3'])(
    'a refresh that removes the picture while %s waits: nothing opens', async (name) => {
      const s = new QuizServer(
        [q({ id: 1, type: 'multiple_choice' }), q({ id: 2 }), q({ id: 3, type: 'drag_and_drop', board: board() })],
        [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C')],
      );
      await renderQuiz(s);
      const gate = await heldMark(s);
      await tap(byName(cards()[2]!, name));
      s.questions[2]!.board = board({ background: null });
      s.failNext('PUT', /\/api\/items\/7\/questions\/reorder$/, 500, 'boom');
      s.failNext('POST', /\/api\/items\/7\/questions\/reorder$/, 500, 'boom');
      await tap(byName(cards()[1]!, 'Move question 2 down'));
      await settle3();
      expect(byName(cards()[2]!, 'Add item to question 3')).toBeUndefined();
      gate.release();
      await settle3();
      expect(dialogs()).toBe(0);
    });

  it('Codex r3 M2: an answer deleted while another card\'s refusal shows: focus stays in the refusal', async () => {
    const s = new QuizServer(
      [q({ id: 1, type: 'multiple_choice' }), q({ id: 2, type: 'multiple_choice' })],
      [opt(11, 1, 'A', true), opt(12, 1, 'B'), opt(13, 1, 'C'), opt(21, 2, 'X', true), opt(22, 2, 'Y')],
    );
    await renderQuiz(s);
    const del = s.hold('DELETE', /\/api\/options\/13$/);
    await tap(byName(cards()[0]!, 'Delete answer "C"'));
    const confirm = cards()[0]!.querySelector<HTMLElement>('.inline-confirm');
    if (confirm) await tap(confirm.querySelector<HTMLButtonElement>('button.confirm'));
    s.refuseNext('PATCH', /\/api\/options\/22$/);
    marker(rows(cards()[1]!)[1]!).click();
    await settle3();
    const ask = keyLine(cards()[1]!);
    expect(ask).not.toBeNull();
    expect(ask!.contains(document.activeElement)).toBe(true);
    del.release();
    await settle3();
    expect(keyLine(cards()[1]!)!.contains(document.activeElement)).toBe(true);
  });

  it('Codex r4 I1: ✎ clicked while a D10 question shows does nothing, then or after it', async () => {
    const s = server();
    await renderQuiz(s);
    const gate = await heldMark(s);
    await tap(byName(cards()[1]!, 'Add answer to question 2'));
    typeInto(cards()[1]!.querySelector<HTMLInputElement>('input.inline-input')!, 'Unsaved');
    await settle();
    await tap(byName(panel(), 'Edit title'));
    const d10 = () => cards()[1]!.querySelector<HTMLElement>('.inline-confirm');
    expect(d10()).not.toBeNull();
    await tap(byName(cards()[2]!, 'Edit question 3'));
    expect(d10()!.contains(document.activeElement)).toBe(true);   // R53: its Cancel
    await tap(d10()!.querySelector<HTMLButtonElement>('button.cancel'));
    gate.release();
    await settle3();
    expect(d10()).toBeNull();
    expect(dialogs()).toBe(0);
  });
});
