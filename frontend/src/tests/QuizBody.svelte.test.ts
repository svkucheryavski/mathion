import { describe, it, expect, afterEach } from 'vitest';
import { QuizServer, q, opt, renderQuiz, cleanup, settle, cards, rows, byName, text, typeInto, CHANGED } from './support/quizHarness.svelte';
import { mark } from './support/mark';
import { toasts } from '../stores/toasts.svelte';

afterEach(cleanup);

const cardAsk = (card: HTMLElement) => card.querySelector<HTMLElement>('.qask .inline-confirm');

describe('QuizBody delete title (math plan T6)', () => {
  it('reads a typeset question as its visible text, never the LaTeX annotation', async () => {
    const html = '<p>a <math><semantics><msup><mi>x</mi><mn>2</mn></msup>'
      + '<annotation encoding="application/x-tex">x^2</annotation></semantics></math></p>';
    await renderQuiz(new QuizServer([q({ id: 1, text_md: 'a $x^2$', text_html: html })]));
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    expect(text(cardAsk(cards()[0])!.querySelector('.warning'))).toBe('Delete question "a x2"? This cannot be undone.');
  });

  it('cuts a long question at 80 characters', async () => {
    const long = 'x'.repeat(90);
    await renderQuiz(new QuizServer([q({ id: 1, text_md: long, text_html: `<p>${long}</p>` })]));
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    expect(text(cardAsk(cards()[0])!.querySelector('.warning'))).toBe(`Delete question "${'x'.repeat(80)}"? This cannot be undone.`);
  });

  it('names a question without text by its number', async () => {
    await renderQuiz(new QuizServer([q({ id: 1 }), q({ id: 2, text_md: '![](a.png)', text_html: '<p><img src="a.png" alt=""></p>' })]));
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    expect(text(cardAsk(cards()[1])!.querySelector('.warning'))).toBe('Delete question "Question 2"? This cannot be undone.');
  });
});

describe('QuizBody — a refused question delete (overwrite protection P4)', () => {
  const btn = (card: HTMLElement, k: 'confirm' | 'cancel') => cardAsk(card)!.querySelector<HTMLButtonElement>(`button.${k}`)!;
  const bases = (s: QuizServer) => s.writes().filter((c) => c.method === 'DELETE').map((c) => c.base);
  const treeGets = (s: QuizServer) => s.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/admin-tree')).length;

  it('shows its replacement question in the card and answers it: Delete anyway resends with the named number', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    expect(text(cardAsk(cards()[0])!.querySelector('.warning'))).toBe(`${CHANGED} Delete anyway?`);
    expect(cardAsk(cards()[1])).toBeNull();
    btn(cards()[0], 'confirm').click();
    await settle(); await settle();
    expect(bases(s)).toEqual(['4', '8']);
    expect(s.questions.map((x) => x.id)).toEqual([2]);
  });

  it('Cancel on the refusal keeps the card, reloads the tree and returns focus to its trash', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    const before = treeGets(s);
    btn(cards()[0], 'cancel').click();
    await settle();
    expect(cards().length).toBe(2);
    expect(treeGets(s)).toBe(before + 1);
    expect(document.activeElement).toBe(byName(cards()[0], 'Delete question 1'));
    expect(bases(s)).toEqual(['4']);
  });

  it('Cancel also re-fetches the questions', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    const qGets = () => s.calls.filter((c) => c.method === 'GET' && c.path === '/api/items/7/questions').length;
    const before = qGets();
    btn(cards()[0], 'cancel').click();
    await settle();
    expect(qGets()).toBe(before + 1);
  });

  it('Cancel after someone reordered the questions: focus stays on the card\'s trash', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    s.questions[0]!.order = 2; s.questions[1]!.order = 1;   // Lars reordered them
    btn(cards()[0], 'cancel').click();
    await settle(); await settle();
    const card1 = document.querySelector<HTMLElement>('li.qcard[data-q-id="1"]')!;
    expect(cards()[1]).toBe(card1);
    expect(document.activeElement).toBe(byName(card1, 'Delete question 2'));
  });

  it('the questions re-fetched after Cancel hold the quiz lock: a move waits for them', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    const g = s.hold('GET', /^\/api\/items\/7\/questions$/);
    btn(cards()[0], 'cancel').click();
    await settle();
    expect(byName(cards()[1], 'Move question 2 up')!.disabled).toBe(true);
    expect(byName(cards()[0], 'Delete question 1')!.disabled).toBe(false);   // the control that started it
    g.release();
    await settle(); await settle();
    expect(byName(cards()[1], 'Move question 2 up')!.disabled).toBe(false);
  });

  it('Cancel while another card holds unsaved text keeps that card; the rebuild waits for it', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/2$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    btn(cards()[1], 'confirm').click();
    await settle();
    expect(cardAsk(cards()[1])).not.toBeNull();
    byName(cards()[0], 'Add answer to question 1')!.click();   // an inline field: dialogs wait for the question (item 5)
    await settle();
    const area = cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!;
    typeInto(area, 'Mine, not saved');
    await settle();
    s.questions.splice(0, 1);                                   // Lars deleted question 1
    const qGets = () => s.calls.filter((c) => c.method === 'GET' && c.path === '/api/items/7/questions').length;
    const before = qGets();
    btn(cards()[1], 'cancel').click();
    await settle(); await settle();
    expect(cards().length).toBe(2);
    expect(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!.value).toBe('Mine, not saved');
    expect(qGets()).toBe(before);
    expect(r.remounts()).toBe(0);
    typeInto(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!, '');   // back to the saved (empty) text
    await settle(); await settle(); await settle();
    expect(r.remounts()).toBe(1);
    expect(cards().map((c) => c.dataset.qId)).toEqual(['2']);
  });

  it('Delete anyway waiting for an answer write, then the window closes: the delete is never sent, and a toast says so', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })], [opt(11, 1, 'Eleven', true), opt(12, 1, 'Twelve')]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    const mv = s.hold('PATCH', /^\/api\/options\/12$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    cards()[0]!.querySelectorAll<HTMLButtonElement>('li.ans-row button.ans-mark')[1]!.click();
    await settle();
    expect(s.calls.some((c) => c.method === 'PATCH' && c.path === '/api/options/12')).toBe(true);
    btn(cards()[0], 'confirm').click();
    await settle();
    const before = toasts.list.length;
    r.closeModal();
    mv.release();
    await new Promise((res) => setTimeout(res, 120));
    await settle(); await settle();
    expect(bases(s)).toEqual(['4']);
    expect(toasts.list.slice(before).map((t) => t.message)).toEqual(['Not saved: the editor closed before this change was sent.']);
  });

  it('text typed into another card while Cancel re-fetches keeps that card; the rebuild waits for it', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/2$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[1], 'Delete question 2')!.click();
    await settle();
    btn(cards()[1], 'confirm').click();
    await settle();
    byName(cards()[0], 'Add answer to question 1')!.click();   // an inline field: dialogs wait for the question (item 5)
    await settle();
    const g = s.hold('GET', /^\/api\/items\/7\/questions$/);
    const qGets = () => s.calls.filter((c) => c.method === 'GET' && c.path === '/api/items/7/questions').length;
    const before = qGets();
    btn(cards()[1], 'cancel').click();
    await settle();
    expect(qGets()).toBe(before + 1);                            // Cancel's re-fetch is under way
    typeInto(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!, 'Typed meanwhile');
    await settle();
    s.questions.splice(0, 1);                                   // Lars deleted question 1
    g.release();
    await settle(); await settle();
    expect(cards().length).toBe(2);
    expect(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!.value).toBe('Typed meanwhile');
    expect(r.remounts()).toBe(0);
    typeInto(cards()[0]!.querySelector<HTMLInputElement>('input.inline-input')!, '');   // back to the saved (empty) text
    await settle(); await settle(); await settle();
    expect(r.remounts()).toBe(1);                               // the rebuild ran once the card was calm
    expect(cards().map((c) => c.dataset.qId)).toEqual(['2']);
  });

  it('Delete anyway loads the tree once: the rebuild\'s load', async () => {
    const s = new QuizServer([q({ id: 1 }), q({ id: 2 })]);
    s.refuseNext('DELETE', /^\/api\/questions\/1$/);
    const r = await renderQuiz(s, { item: { change: mark(4) } });
    byName(cards()[0], 'Delete question 1')!.click();
    await settle();
    btn(cards()[0], 'confirm').click();
    await settle();
    const before = treeGets(s);
    btn(cards()[0], 'confirm').click();
    await settle(); await settle(); await settle();
    expect(r.remounts()).toBe(1);
    expect(treeGets(s)).toBe(before + 1);
  });
});

describe('QuizBody — the answer key question follows the block (block publishing)', () => {
  const single = () => new QuizServer([q({ id: 1 })], [opt(11, 1, 'Eleven', true), opt(12, 1, 'Twelve')]);
  const marker = (r: HTMLElement) => r.querySelector<HTMLButtonElement>('button.ans-mark')!;
  const keyAsk = () => cards()[0].querySelector<HTMLElement>('.ans-ask .inline-confirm');
  const optWrites = (s: QuizServer) => s.writes().filter((c) => /\/options/.test(c.path));
  afterEach(cleanup);

  it('a quiz in a published block asks before its key changes', async () => {
    const s = single();
    await renderQuiz(s, { version: { state: 'published' }, block: { published_at: '2026-12-03T10:00:00Z' } });
    marker(rows(cards()[0])[1]).click();
    await settle();
    expect(text(keyAsk()?.querySelector('.warning strong'))).toBe('Change the answer key?');
    expect(optWrites(s)).toEqual([]);
  });

  it('a quiz in an unpublished block of a published version changes its key at once', async () => {
    const s = single();
    await renderQuiz(s, { version: { state: 'published' }, block: { published_at: null } });
    marker(rows(cards()[0])[1]).click();
    await settle();
    expect(keyAsk()).toBeNull();
    expect(optWrites(s).length).toBeGreaterThan(0);
  });
});
