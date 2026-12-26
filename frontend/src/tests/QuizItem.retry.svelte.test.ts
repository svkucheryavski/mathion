import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { __test__setSlots, currentCourse, recordQuizAttempt } from '../stores/currentCourse.svelte';
import { session } from '../stores/session.svelte';
import {
  draftKey, getDraft, getRetry, setDraft, takeDraft, restoreDraft, endSend, isParked, clearAllDrafts, hasUnsavedDrafts,
} from '../stores/quizDrafts.svelte';
import { api, ApiError } from '../lib/api';
import QuizItem from '../components/items/QuizItem.svelte';
import type { Answer, ItemStateEntry, Marks, Question, QuizItem as QuizItemType, QuizSubmitResponse } from '../lib/types';
import { settle } from './support/settle';

const MAX = 3;
const KEY = draftKey(null, 1);
const student = {
  id: 7, email: 's@x.test', full_name: null, is_superuser: false, is_disabled: false,
  photo: null, has_course_admin: false, has_main_admin: false, has_run_teacher: false,
};

function single(id: number, order: number): Question {
  return {
    id, order, type: 'single_choice', text_md: '', text_html: `<p>Prompt ${id}</p>`,
    options: [{ id: id * 10 + 1, text: 'First', text_html: 'First' }, { id: id * 10 + 2, text: 'Second', text_html: 'Second' }],
  };
}

/** Questions 101 and 102 (options 1011/1012, 1021/1022), or as given. */
function quiz(questions: Question[] = [single(101, 1), single(102, 2)]): QuizItemType {
  return { id: 1, sequence_id: 100, title: 'Quiz', slug: 'quiz-1', order: 1, type: 'quiz', questions };
}

const Z1 = 'zleft0000';
const Z2 = 'zright000';
const IA = 'ialpha000';
const IB = 'ibeta0000';
function board(zones = [Z1, Z2]): Question {
  return {
    id: 301, order: 1, type: 'drag_and_drop', text_md: '', text_html: '<p>Place the words.</p>',
    board: {
      frame: { width: 400, height: 200 },
      background: { url: '/assets/made-up-map.png', description: 'A made-up map' },
      zones: zones.map((key, i) => ({ key, number: i + 1, label: `Zone ${i + 1}`, description: '', x: i * 5000, y: 0, w: 5000, h: 10000 })),
      items: [{ key: IA, text_html: 'Alpha' }, { key: IB, text_html: 'Beta' }],
      one_per_zone: false, show_labels: true, show_borders: true,
    },
  };
}

/** The store holds attempt `n` with these answers and marks (a reload, or another tab). */
function seed(n: number, answers: Record<string, Answer> | null, marks: Marks | null, max = MAX): void {
  const e: ItemStateEntry = {
    is_covered: n > 0, time_spent: 0, last_visited_at: null, attempt_count: n, max_attempts: max,
    last_score: n > 0 ? { correct: 1, total: 2 } : null, last_answers: answers, last_marks: marks,
  };
  __test__setSlots({
    slug: 'algebra', versionId: 1, runId: null,
    course: { id: 1, slug: 'algebra', name: 'Linear Algebra' },
    version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: max },
    blocks: [], state: { version_id: 1, run_id: null, items: { '1': e } },
    miniProjectsByBlockId: {}, teachers: [],
  });
}

function reply(over: Partial<QuizSubmitResponse> = {}): QuizSubmitResponse {
  return { item_id: 1, attempt_count: 2, max_attempts: MAX, score_correct: 1, score_total: 2, can_retry: true, marks: {}, ...over };
}

/** Another tab's attempt lands in the store. */
function landed(n: number, answers: Record<string, Answer>, marks: Marks, correct = 1): void {
  const max = currentCourse.value!.version.max_quiz_attempts;
  recordQuizAttempt(reply({ attempt_count: n, max_attempts: max, can_retry: n < max, marks, score_correct: correct }), answers);
  flushSync();
}

let host: HTMLDivElement;
let app: ReturnType<typeof mount> | null = null;
function render(item: QuizItemType = quiz()): void {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = mount(QuizItem, { target: host, props: { item } });
  flushSync();
}
function remount(item: QuizItemType = quiz()): void {
  if (app) unmount(app);
  host.remove();
  render(item);
}

const radio = (id: number) => host.querySelector<HTMLInputElement>(`input[type="radio"][value="${id}"]`)!;
const checked = () => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((r) => r.checked).map((r) => Number(r.value));
function pick(id: number): void {
  radio(id).click();
  flushSync();
}
function button(label: string): HTMLButtonElement {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no button "${label}"`);
  return b;
}
const hasButton = (label: string) => [...host.querySelectorAll('button')].some((x) => x.textContent?.trim() === label);
const submit = () => button('Submit answer');
/** The mark shown on each question, in order (null for none). */
const marks = () => [...host.querySelectorAll('.q-block')].map((b) => {
  const m = b.querySelector('.q-mark');
  return m ? [...m.classList].find((c) => ['correct', 'incorrect', 'partial'].includes(c)) ?? null : null;
});
function tryAgain(): void {
  button('Try again').click();
  flushSync();
}
const sent = () => (vi.mocked(api.post).mock.calls.at(-1)![1] as { answers: Record<string, Answer>; attempt: number });

const A1 = { '101': [1011], '102': [1021] };
const M1: Marks = { '101': 'correct', '102': 'incorrect' };

beforeEach(() => {
  session.user = student;
  vi.spyOn(api, 'post').mockResolvedValue(reply());
  vi.spyOn(api, 'get').mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  if (app) unmount(app);
  app = null;
  host?.remove();
  __test__setSlots(null);
  clearAllDrafts();
  session.user = null;
  vi.restoreAllMocks();
});

describe('Try again keeps the answers', () => {
  it('try again keeps answers', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    expect(checked()).toEqual([1011, 1021]);
    expect(radio(1011).disabled).toBe(false);
  });

  it('try again drops answers to deleted questions and options', async () => {
    seed(1, { '101': [1013], '102': [1021], '999': [1] }, M1);
    render();
    tryAgain();
    expect(checked()).toEqual([1021]);
    expect(submit().disabled).toBe(true);
    pick(1011);
    submit().click();
    await settle();
    expect(sent().answers).toEqual({ '101': [1011], '102': [1021] });
  });

  it('try again creates no draft', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    expect(getDraft(KEY)).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('try again drops a placement in a deleted zone', async () => {
    seed(1, { '301': { [IA]: Z2, [IB]: Z1 } }, { '301': 'partial' });
    render(quiz([board([Z1])]));
    tryAgain();
    expect([...host.querySelectorAll<HTMLButtonElement>('button.dnd-chip')].map((c) => c.dataset.key)).toEqual([IB]);
    // One placement gone: the answer differs, so it can be sent.
    submit().click();
    await settle();
    expect(sent().answers).toEqual({ '301': { [IB]: Z1 } });
  });

  it('focus after try again on a full board', async () => {
    seed(1, { '301': { [IA]: Z1, [IB]: Z2 } }, { '301': 'partial' });
    render(quiz([board()]));
    button('Try again').focus();
    tryAgain();
    await settle();
    expect(document.activeElement?.matches('button.dnd-chip')).toBe(true);
  });
});

describe('marks during a retry', () => {
  it('an entry saved without marks shows none', () => {
    seed(1, A1, null);
    delete (currentCourse.value!.state.items['1'] as Partial<ItemStateEntry>).last_marks;
    render();
    tryAgain();
    expect(marks()).toEqual([null, null]);
  });

  it('reloaded stored result shows marks', () => {
    seed(1, A1, M1);
    render();
    expect(marks()).toEqual(['correct', 'incorrect']);
    expect(radio(1011).disabled).toBe(true);
  });

  it('marks stay on unchanged questions and go on changed ones', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    expect(marks()).toEqual(['correct', 'incorrect']);
    pick(1022);
    expect(marks()).toEqual(['correct', null]);
  });

  it('changing back brings the mark back', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    pick(1021);
    expect(marks()).toEqual(['correct', 'incorrect']);
    expect(getDraft(KEY)).toBeUndefined();
  });
});

describe('Submit needs a change', () => {
  it('submit off until an answer changes', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    expect(submit().disabled).toBe(true);
    expect(submit().title).toBe('Change at least one answer first.');
    expect(host.textContent).toContain('Change at least one answer first.');
    pick(1022);
    expect(submit().disabled).toBe(false);
    expect(host.textContent).not.toContain('Change at least one answer first.');
  });

  it('submit sends the attempt', async () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    submit().click();
    await settle();
    expect(sent()).toMatchObject({ answers: { '101': [1011], '102': [1022] }, attempt: 1 });
  });
});

describe('drafts of a retry', () => {
  it('remount keeps edits and marks', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    expect(getRetry(KEY)).toEqual({ base: 1, edited: ['102'] });
    remount();
    expect(checked()).toEqual([1011, 1022]);
    expect(marks()).toEqual(['correct', null]);
    expect(submit().disabled).toBe(false);
  });

  it('emptied answer survives a remount', () => {
    seed(1, { '101': [1011], '102': [1021] }, M1);
    const item = quiz([single(101, 1), { ...single(102, 2), type: 'multiple_choice' } as Question]);
    render(item);
    tryAgain();
    host.querySelector<HTMLInputElement>('input[type="checkbox"][value="1021"]')!.click();
    flushSync();
    expect(getDraft(KEY)).toEqual({ '101': [1011], '102': [] });
    remount(item);
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"][value="1021"]')!.checked).toBe(false);
    expect(hasButton('Try again')).toBe(false);
  });

  it('newer attempt refreshes unedited questions and keeps edited ones (mounted)', async () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    expect(checked()).toEqual([1012, 1022]);
    expect(marks()).toEqual(['incorrect', null]);
    expect(getRetry(KEY)).toEqual({ base: 2, edited: ['102'] });
    submit().click();
    await settle();
    expect(sent()).toMatchObject({ answers: { '101': [1012], '102': [1022] }, attempt: 2 });
  });

  it('newer attempt refreshes unedited questions and keeps edited ones (remounted)', async () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    if (app) unmount(app);
    app = null;
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    remount();
    expect(checked()).toEqual([1012, 1022]);
    submit().click();
    await settle();
    expect(sent()).toMatchObject({ answers: { '101': [1012], '102': [1022] }, attempt: 2 });
  });

  it('reverted edit takes the newer answer', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1012);
    pick(1022);
    pick(1011);
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    expect(checked()).toEqual([1012, 1022]);
  });

  it('edit equal to the newer attempt clears the draft', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    landed(2, { '101': [1011], '102': [1022] }, { '101': 'correct', '102': 'correct' });
    expect(getDraft(KEY)).toBeUndefined();
    expect(checked()).toEqual([1011, 1022]);
    expect(submit().disabled).toBe(true);
  });

  it('partial merge saves the smaller edit list', () => {
    seed(1, A1, M1, 4);
    render();
    tryAgain();
    pick(1012);
    pick(1022);
    if (app) unmount(app);
    app = null;
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' });
    expect(getRetry(KEY)).toEqual({ base: 2, edited: ['102'] });
    landed(3, { '101': [1011], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    remount();
    expect(checked()).toEqual([1011, 1022]);
  });

  it('parked draft comes back on Try again', () => {
    seed(1, A1, M1);
    setDraft(KEY, { '101': [1011], '102': [1022] }, { base: 1, edited: ['102'] });
    const held = takeDraft(KEY);
    restoreDraft(KEY, held, { parked: true });
    endSend(held);
    // A reload brings attempt 2 without rebasing the draft: its 101 is stale.
    seed(2, { '101': [1012], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    render();
    expect(hasButton('Try again')).toBe(true);
    expect(checked()).toEqual([1012, 1021]);
    tryAgain();
    expect(checked()).toEqual([1012, 1022]);
    expect(isParked(KEY)).toBe(false);
  });

  it('a parked draft keeps only answers that still fit', () => {
    seed(1, A1, M1);
    setDraft(KEY, { '101': [1013], '102': [1022], '999': [1] }, { base: 1, edited: ['101', '102', '999'] });
    const held = takeDraft(KEY);
    restoreDraft(KEY, held, { parked: true });
    endSend(held);
    render();
    tryAgain();
    expect(getDraft(KEY)).toEqual({ '101': [], '102': [1022] });
    expect(getRetry(KEY)).toEqual({ base: 1, edited: ['101', '102'] });
    expect(submit().disabled).toBe(true);
  });

  it('a parked draft with no edits left is cleared on Try again', () => {
    seed(1, A1, M1);
    setDraft(KEY, { '101': [1011], '102': [1021] }, { base: 1, edited: ['102'] });
    const held = takeDraft(KEY);
    restoreDraft(KEY, held, { parked: true });
    endSend(held);
    render();
    tryAgain();
    expect(getDraft(KEY)).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('a draft parked during an open retry waits for Try again', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    setDraft(KEY, { '101': [1011], '102': [1022] }, { base: 1, edited: ['102'] });
    const held = takeDraft(KEY);
    restoreDraft(KEY, held, { parked: true });
    endSend(held);
    flushSync();
    expect(checked()).toEqual([1011, 1021]);
  });

  it('a restored draft drops answers that no longer fit', async () => {
    seed(1, A1, M1);
    setDraft(KEY, { '101': [1013], '102': [1022], '999': [1] }, { base: 1, edited: ['101', '102', '999'] });
    render();
    expect(checked()).toEqual([1022]);
    expect(submit().disabled).toBe(true);
    pick(1011);
    submit().click();
    await settle();
    expect(sent().answers).toEqual({ '101': [1011], '102': [1022] });
  });

  it('a remount saves the fitted draft, so a newer attempt refreshes a no longer edited answer', async () => {
    const item = quiz([{ ...single(101, 1), type: 'multiple_choice' } as Question, single(102, 2)]);
    seed(1, A1, M1);
    setDraft(KEY, { '101': [1011, 1013], '102': [1022] }, { base: 1, edited: ['101', '102'] });
    render(item);
    expect(getRetry(KEY)).toEqual({ base: 1, edited: ['102'] });
    expect(getDraft(KEY)).toEqual({ '101': [1011], '102': [1022] });
    if (app) unmount(app);
    app = null;
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    remount(item);
    submit().click();
    await settle();
    expect(sent()).toMatchObject({ answers: { '101': [1012], '102': [1022] }, attempt: 2 });
  });

  it('a single choice saved with two picks counts as unanswered', () => {
    seed(1, { '101': [1011, 1012], '102': [1021] }, M1);
    render();
    tryAgain();
    pick(1022);
    expect(submit().disabled).toBe(true);
    expect(submit().title).toBe('Answer every question first');
  });

  it('a multiple choice saved with a repeated pick sends it once', async () => {
    const item = quiz([{ ...single(101, 1), type: 'multiple_choice' } as Question, single(102, 2)]);
    seed(1, { '101': [1011, 1011], '102': [1021] }, M1);
    render(item);
    tryAgain();
    pick(1022);
    submit().click();
    await settle();
    expect(sent().answers).toEqual({ '101': [1011], '102': [1022] });
  });

  it('a draft equal to the newest attempt is cleared, not taken', () => {
    seed(1, A1, M1);
    setDraft(KEY, { ...A1 });
    render();
    expect(hasButton('Try again')).toBe(true);
    expect(getDraft(KEY)).toBeUndefined();
  });

  it('failed send restores the draft over copied answers', async () => {
    seed(1, A1, M1);
    let fail!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }));
    render();
    tryAgain();
    pick(1022);
    submit().click();
    flushSync();
    remount();
    tryAgain();
    expect(checked()).toEqual([1011, 1021]);
    fail(new ApiError(500, 'boom'));
    await settle();
    expect(checked()).toEqual([1011, 1022]);
    expect(submit().disabled).toBe(false);
  });
});

describe('Back to my result', () => {
  it('back to my result drops edits after a confirm', async () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    await settle();
    pick(1022);
    button('Back to my result').click();
    flushSync();
    expect(host.textContent).toContain('Drop your changes?');
    button('Drop').click();
    flushSync();
    await settle();
    expect(getDraft(KEY)).toBeUndefined();
    expect(hasButton('Try again')).toBe(true);
    expect(document.activeElement).toBe(button('Try again'));
    expect(checked()).toEqual([1011, 1021]);
  });

  it('submit closes the drop confirm', async () => {
    seed(1, A1, M1);
    let answer!: (r: QuizSubmitResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((res) => { answer = res; }));
    render();
    tryAgain();
    pick(1022);
    button('Back to my result').click();
    flushSync();
    submit().click();
    flushSync();
    expect(hasButton('Drop')).toBe(false);
    answer(reply({ attempt_count: 2 }));
    await settle();
    tryAgain();
    expect(host.textContent).not.toContain('Drop your changes?');
    expect(hasButton('Back to my result')).toBe(true);
  });

  it('cancel keeps the edits and goes back to the button', async () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    await settle();
    pick(1022);
    button('Back to my result').click();
    flushSync();
    button('Cancel').click();
    flushSync();
    await settle();
    expect(document.activeElement).toBe(button('Back to my result'));
    expect(checked()).toEqual([1011, 1022]);
    expect(getDraft(KEY)).toEqual({ '101': [1011], '102': [1022] });
  });

  it('back to my result without edits needs no confirm', () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    button('Back to my result').click();
    flushSync();
    expect(hasButton('Try again')).toBe(true);
  });

  it('back to my result clears formula errors', async () => {
    const maths: Question = {
      id: 7, order: 1, type: 'text_answer', text_md: '', text_html: '<p>Area?</p>', text_kind: 'math',
      formula: { names: ['x'], case_sensitive: false },
    } as Question;
    seed(1, { '7': 'x' }, { '7': 'incorrect' });
    const body = { detail: 'Question 1: cannot be read.', error_code: 'formula_unreadable', question_id: 7 };
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(422, body.detail, body.error_code, body));
    render(quiz([maths]));
    tryAgain();
    const f = host.querySelector('input')!;
    f.value = 'x+1';
    f.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    submit().click();
    await settle();
    expect(submit().title).toBe('Fix the formula in question 1');
    button('Back to my result').click();
    flushSync();
    button('Drop').click();
    flushSync();
    tryAgain();
    expect(host.querySelector('input')!.getAttribute('aria-invalid')).toBeNull();
  });
});

describe('the hint and the newest result', () => {
  it('hint is read with Try again', () => {
    seed(1, A1, M1);
    render();
    const ids = button('Try again').getAttribute('aria-describedby')!.split(' ');
    expect(ids).toHaveLength(3);
    expect(document.getElementById(ids[2]!)?.textContent).toBe('Your answers are kept. Change the ones marked incorrect or partly correct.');
  });

  it('hint short form when all correct', () => {
    seed(1, A1, { '101': 'correct', '102': 'correct' });
    render();
    const ids = button('Try again').getAttribute('aria-describedby')!.split(' ');
    expect(document.getElementById(ids[2]!)?.textContent).toBe('Your answers are kept.');
  });

  it('older reply never replaces a newer stored result', async () => {
    seed(1, A1, M1, 4);
    let answer!: (r: QuizSubmitResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((res) => { answer = res; }));
    render();
    tryAgain();
    pick(1022);
    submit().click();
    flushSync();
    landed(3, { '101': [1012], '102': [1022] }, { '101': 'incorrect', '102': 'correct' }, 0);
    answer(reply({ attempt_count: 2, score_correct: 2, marks: { '101': 'correct', '102': 'correct' } }));
    await settle();
    expect(host.querySelector('.result')?.textContent).toContain('Attempt 3 of 4');
    expect(host.querySelector('.result')?.textContent).toContain('0 / 2');
    expect(checked()).toEqual([1012, 1022]);
    expect(marks()).toEqual(['incorrect', 'correct']);
    tryAgain();
    expect(checked()).toEqual([1012, 1022]);
    pick(1011);
    submit().click();
    await settle();
    expect(sent()).toMatchObject({ answers: { '101': [1011], '102': [1022] }, attempt: 3 });
  });

  it('show correct answers shows the newest attempt', async () => {
    seed(1, A1, M1);
    render();
    tryAgain();
    pick(1022);
    submit().click();
    await settle();
    landed(3, { '101': [1012], '102': [1022] }, { '101': 'incorrect', '102': 'correct' });
    expect(checked()).toEqual([1012, 1022]);
    const q = (id: number, picked: number[]) => ({
      id, type: 'single_choice', text_html: '', explanation_html: null, correct_option_ids: [id * 10 + 1],
      correct_numeric: null, correct_text: null, student_answer: picked,
    });
    vi.mocked(api.get).mockResolvedValueOnce({
      item_id: 1, run_id: null, attempt_count: 3, score_correct: 1, score_total: 2,
      questions: [q(101, [1012]), q(102, [1022])], marks: { '101': 'incorrect', '102': 'correct' },
    });
    button('Show correct answers').click();
    await settle();
    expect(checked()).toEqual([1012, 1022]);
  });
});

