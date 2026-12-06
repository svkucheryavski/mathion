import { describe, it, expect, afterEach } from 'vitest';
import { QuizServer, q, renderQuiz, cleanup, settle, cards, byName, text, CHANGED } from './support/quizHarness.svelte';
import { mark } from './support/mark';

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
