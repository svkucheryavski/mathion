import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

vi.mock('../stores/currentCourse.svelte', async (importOriginal) => {
  const real = await importOriginal<typeof import('../stores/currentCourse.svelte')>();
  return { ...real, reloadCourse: vi.fn(), courseMoved: vi.fn(() => Promise.resolve()) };
});

import { __test__setSlots, courseMoved, currentCourse, recordQuizAttempt, recordQuizResult, reloadCourse } from '../stores/currentCourse.svelte';
import { session } from '../stores/session.svelte';
import { draftKey, getDraft, setDraft, isParked, clearAllDrafts, dropDraftsNotOwnedBy, hasUnsavedDrafts } from '../stores/quizDrafts.svelte';
import { defaultSource, registerStudentSource, __resetStudentSourceForTests } from '../lib/studentSource';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import { api, ApiError } from '../lib/api';
import QuizItem from '../components/items/QuizItem.svelte';
import type {
  Answer, ItemStateEntry, Marks, Question, QuizFinishResponse, QuizItem as QuizItemType, QuizRevealResponse, QuizSubmitResponse,
} from '../lib/types';
import { settle } from './support/settle';

const KEY = draftKey(null, 1);
const CHANGED = 'This quiz has a newer result than this page showed. It is shown now.';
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
function quiz(n = 2): QuizItemType {
  return { id: 1, sequence_id: 100, title: 'Quiz', slug: 'quiz-1', order: 1, type: 'quiz', questions: [single(101, 1), single(102, 2)].slice(0, n) };
}

function seed(n: number, answers: Record<string, Answer> | null, marks: Marks | null, max = 3, slug = 'algebra'): void {
  const e: ItemStateEntry = {
    is_covered: n > 0, time_spent: 0, last_visited_at: null, attempt_count: n, max_attempts: max,
    last_score: n > 0 ? { correct: 1, total: 2 } : null, last_answers: answers, last_marks: marks,
  };
  __test__setSlots({
    slug, versionId: 1, runId: null,
    course: { id: 1, slug, name: 'Linear Algebra' },
    version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: max },
    blocks: [], state: { version_id: 1, run_id: null, items: { '1': e } },
    miniProjectsByBlockId: {}, teachers: [],
  });
}
function reply(over: Partial<QuizSubmitResponse> = {}): QuizSubmitResponse {
  const max = currentCourse.value?.version.max_quiz_attempts ?? 3;
  return { item_id: 1, attempt_count: 2, max_attempts: max, score_correct: 1, score_total: 2, can_retry: true, marks: {}, ...over };
}
/** Another tab's attempt lands in the store (a reload's followDraft included). */
function landed(n: number, answers: Record<string, Answer>, marks: Marks): void {
  const max = currentCourse.value!.version.max_quiz_attempts;
  recordQuizAttempt(reply({ attempt_count: n, can_retry: n < max, marks }), answers);
  flushSync();
}
function finished(over: Partial<QuizFinishResponse> = {}): QuizFinishResponse {
  return { item_id: 1, attempt_count: 3, max_attempts: 3, score_correct: 1, score_total: 2, last_answers: A1, marks: M1, ...over };
}
function revealOf(answers: Record<string, number[]>, marks: Marks): QuizRevealResponse {
  return {
    item_id: 1, run_id: null, attempt_count: 3, score_correct: 1, score_total: 2, marks,
    questions: Object.entries(answers).map(([id, picked]) => ({
      id: Number(id), type: 'single_choice', text_html: '', explanation_html: null,
      correct_option_ids: [Number(id) * 10 + 1], correct_numeric: null, correct_text: null, student_answer: picked,
    })) as QuizRevealResponse['questions'],
  };
}

let host: HTMLDivElement;
let app: ReturnType<typeof mount> | null = null;
function render(item: QuizItemType = quiz()): void {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = mount(QuizItem, { target: host, props: { item } });
  flushSync();
}
function leave(): void {
  if (app) unmount(app);
  app = null;
  host.remove();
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
const marks = () => [...host.querySelectorAll('.q-block')].map((b) => {
  const m = b.querySelector('.q-mark');
  return m ? [...m.classList].find((c) => ['correct', 'incorrect', 'partial'].includes(c)) ?? null : null;
});
const result = () => host.querySelector('.result')?.textContent?.replace(/\s+/g, ' ') ?? null;
function click(label: string): void {
  button(label).click();
  flushSync();
}
const posts = () => vi.mocked(api.post).mock.calls;
const toastTexts = () => toasts.list.map((t) => t.message);

const A1 = { '101': [1011], '102': [1021] };
const M1: Marks = { '101': 'correct', '102': 'incorrect' };

let busy = $state(false);

beforeEach(() => {
  session.user = student;
  busy = false;
  registerStudentSource({ ...defaultSource, busy: () => busy });
  vi.mocked(reloadCourse).mockReset();
  vi.mocked(reloadCourse).mockResolvedValue('done');
  vi.mocked(courseMoved).mockClear();
  vi.spyOn(api, 'post').mockResolvedValue(reply());
  vi.spyOn(api, 'get').mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  if (app) unmount(app);
  app = null;
  host?.remove();
  __test__setSlots(null);
  __resetStudentSourceForTests();
  clearAllDrafts();
  clearToasts();
  session.user = null;
  vi.restoreAllMocks();
});

describe('Finish quiz', () => {
  it('finish asks first', () => {
    seed(1, A1, M1);
    render();
    click('Finish quiz');
    expect(host.textContent).toContain("Finish the quiz? You won't be able to try again.");
    expect(posts()).toHaveLength(0);
  });

  it('finish cancelled changes nothing', async () => {
    seed(1, A1, M1);
    render();
    click('Finish quiz');
    click('Cancel');
    await settle();
    expect(posts()).toHaveLength(0);
    expect(host.textContent).not.toContain('Finish the quiz?');
    expect(hasButton('Cancel')).toBe(false);
    expect(document.activeElement).toBe(button('Finish quiz'));
  });

  it('Try again closes the finish confirm', () => {
    seed(1, A1, M1);
    render();
    click('Finish quiz');
    click('Try again');
    click('Back to my result');
    expect(host.textContent).not.toContain('Finish the quiz?');
  });

  it('Try again is off while the quiz is being finished', () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockImplementationOnce(() => new Promise(() => {}));
    render();
    click('Finish quiz');
    click('Finish quiz');
    expect(button('Try again').disabled).toBe(true);
  });

  it('a finish still on its way is not sent again after a remount', () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockImplementationOnce(() => new Promise(() => {}));
    render();
    click('Finish quiz');
    click('Finish quiz');
    leave();
    render();
    expect(button('Finish quiz').disabled).toBe(true);
    expect(posts()).toHaveLength(1);
  });

  it('one finish loads the answers once, also after a remount', async () => {
    seed(1, A1, M1);
    let answer!: (r: QuizFinishResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((res) => { answer = res as never; }));
    render();
    click('Finish quiz');
    click('Finish quiz');
    leave();
    render();
    answer(finished());
    await settle();
    expect(vi.mocked(api.get)).toHaveBeenCalledTimes(1);
  });

  it('a failed finish gives focus back to the card', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(500, 'boom'));
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    expect(document.activeElement).toBe(button('Try again'));
  });

  it('a finish whose answers fail to load gives focus to Show correct answers', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockResolvedValueOnce(finished());
    vi.mocked(api.get).mockRejectedValueOnce(new ApiError(500, 'boom'));
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    await settle();
    expect(document.activeElement).toBe(button('Show correct answers'));
  });

  it('finish confirm closes when a newer attempt lands, focus on the card', async () => {
    seed(1, A1, M1);
    render();
    click('Finish quiz');
    await settle();
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    await settle();
    expect(host.textContent).not.toContain('Finish the quiz?');
    expect(result()).toContain('Attempt 2 of 3');
    expect(document.activeElement).toBe(button('Try again'));
  });

  it('finish after a submit in the same visit loads the answers once', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post)
      .mockResolvedValueOnce(reply({ attempt_count: 2 }))
      .mockResolvedValueOnce(finished());
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    expect(vi.mocked(api.get)).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Correct answer');
  });

  it('a finish that writes the result before it answers (Live preview) still focuses the card', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockImplementationOnce(async () => {
      recordQuizResult(finished());
      return finished();
    });
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    await settle();
    expect(document.activeElement).toBe(host.querySelector('.result'));
  });

  it('a finish refused for a newer attempt gives focus to the card', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, A1, M1);
      return 'done';
    });
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    expect(result()).toContain('Attempt 2 of 3');
    expect(document.activeElement).toBe(button('Try again'));
  });

  it('a finish refused because the quiz is used up focuses the card once the answers load', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(3, A1, M1);
      return 'done';
    });
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    await settle();
    expect(document.activeElement).toBe(host.querySelector('.result'));
  });

  it('a draft coming back closes the finish confirm', async () => {
    seed(1, A1, M1);
    let fail!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    fail(new ApiError(500, 'boom'));
    await settle();
    expect(checked()).toEqual([1011, 1022]);
    click('Back to my result');
    click('Drop');
    expect(host.textContent).not.toContain('Finish the quiz?');
  });

  it('a draft coming back while finishing waits', async () => {
    seed(1, A1, M1);
    let fail!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }))
      .mockImplementationOnce(() => new Promise(() => {}));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    click('Finish quiz');
    fail(new ApiError(500, 'boom'));
    await settle();
    expect(hasButton('Submit answer')).toBe(false);
    expect(button('Try again').disabled).toBe(true);
    leave();
    render();
    expect(hasButton('Submit answer')).toBe(false);
    expect(radio(1011).disabled).toBe(true);
  });

  it('a finish refused while a submit fails keeps that draft behind the newest result', async () => {
    seed(1, A1, M1);
    let fail!: (e: unknown) => void;
    let reloaded!: () => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }))
      .mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(() => new Promise((res) => {
      reloaded = () => { landed(2, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' }); res('done'); };
    }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    fail(new ApiError(500, 'boom'));
    await settle();
    reloaded();
    await settle();
    expect(result()).toContain('Attempt 2 of 3');
    click('Try again');
    expect(checked()).toEqual([1012, 1022]);
  });

  it('a late finish never touches another account\'s draft', async () => {
    seed(1, A1, M1);
    let answer!: (r: QuizFinishResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((res) => { answer = res as never; }));
    render();
    click('Finish quiz');
    click('Finish quiz');
    // The session ends (401) and someone else signs in and writes here, then that session ends too.
    session.user = null;
    session.user = { ...student, id: 8 };
    dropDraftsNotOwnedBy(8);
    setDraft(KEY, { '101': [1012] });
    session.user = null;
    answer(finished());
    await settle();
    expect(getDraft(KEY)).toEqual({ '101': [1012] });
  });

  it('a late last attempt never drops another account\'s pending answers', async () => {
    seed(2, A1, M1);
    let answerA!: (r: QuizSubmitResponse) => void;
    let failB!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((res) => { answerA = res as never; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { failB = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    // A's session ends (401); B signs in on the same device and sends, then B's session ends too.
    session.user = null;
    session.user = { ...student, id: 8 };
    dropDraftsNotOwnedBy(8);
    render();
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    leave();
    session.user = null;
    answerA(reply({ attempt_count: 3, can_retry: false }));
    await settle();
    failB(new ApiError(500, 'boom'));
    await settle();
    expect(getDraft(KEY)).toEqual({ '101': [1012], '102': [1021] });
    expect(hasUnsavedDrafts()).toBe(true);
  });

  it('a late max refusal never drops another account\'s pending answers', async () => {
    seed(2, A1, M1);
    let refuseA!: (e: unknown) => void;
    let failB!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseA = rej; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { failB = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    session.user = null;
    session.user = { ...student, id: 8 };
    dropDraftsNotOwnedBy(8);
    render();
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    leave();
    session.user = null;
    refuseA(new ApiError(409, 'Max attempts reached'));
    await settle();
    failB(new ApiError(500, 'boom'));
    await settle();
    expect(getDraft(KEY)).toEqual({ '101': [1012], '102': [1021] });
  });

  it('an earlier submit refused after a refused finish keeps only edits that still differ', async () => {
    seed(1, A1, M1, 4);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }))
      .mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' });
      return 'done';
    });
    render();
    click('Try again');
    pick(1012);
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    landed(3, { '101': [1011], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    click('Try again');
    expect(checked()).toEqual([1011, 1022]);
  });

  it('an earlier submit refused while a past run is open leaves the draft for this run', async () => {
    seed(1, A1, M1, 4);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }))
      .mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1011], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
      return 'done';
    });
    render();
    click('Try again');
    pick(1012);
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    leave();
    // A past run of the same version, where the quiz is used up.
    const here = currentCourse.value!;
    const past = { ...here.state.items['1']!, attempt_count: 4, last_answers: { '101': [1012], '102': [1022] } };
    __test__setSlots({ ...here, runId: 5, state: { ...here.state, run_id: 5, items: { '1': past } } });
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    __test__setSlots(here);
    landed(3, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' });
    render();
    click('Try again');
    expect(checked()).toEqual([1012, 1022]);
    expect(getDraft(KEY)).toBeDefined();
  });

  it('an earlier submit refused after a finish stays quiet', async () => {
    seed(1, A1, M1);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }))
      .mockResolvedValueOnce(finished());
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    expect(reloadCourse).not.toHaveBeenCalled();
    expect(toastTexts()).toEqual([]);
    expect(getDraft(KEY)).toBeUndefined();
  });

  it('a finish failing after the session ended shows no toast', async () => {
    seed(1, A1, M1);
    let fail!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }));
    render();
    click('Finish quiz');
    click('Finish quiz');
    session.user = null;
    fail(new TypeError('Failed to fetch'));
    await settle();
    expect(toastTexts()).toEqual([]);
  });

  it('a draft coming back over the finish confirm gives focus to the first answer', async () => {
    seed(1, A1, M1);
    let fail!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    await settle();
    fail(new ApiError(500, 'boom'));
    await settle();
    expect(document.activeElement).toBe(radio(1011));
  });

  it('the confirm closed by a last attempt leaves focus on the card through the reveal', async () => {
    seed(2, A1, M1);
    let answer!: (r: QuizSubmitResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((res) => { answer = res as never; }));
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Finish quiz');
    await settle();
    answer(reply({ attempt_count: 3, can_retry: false }));
    await settle();
    await settle();
    expect(document.activeElement).toBe(host.querySelector('.result'));
  });

  it('finish shows the reveal', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockResolvedValueOnce(finished());
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    expect(posts()[0]).toEqual(['/api/items/1/finish', { attempt: 1, run_id: null, user_id: 7 }]);
    expect(currentCourse.value!.state.items['1']!.attempt_count).toBe(3);
    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/items/1/reveal?user_id=7']]);
    expect(host.textContent).toContain('Correct answer');
    expect(hasButton('Try again')).toBe(false);
    expect(hasButton('Finish quiz')).toBe(false);
    expect(result()).toContain('Attempt 3 of 3');
  });

  it('finish off while a preview check runs', () => {
    seed(1, A1, M1);
    busy = true;
    render();
    expect(button('Finish quiz').disabled).toBe(true);
    busy = false;
    flushSync();
    expect(button('Finish quiz').disabled).toBe(false);
  });

  it('late finish reply after sign-out is ignored', async () => {
    seed(1, A1, M1);
    let answer!: (r: QuizFinishResponse) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((res) => { answer = res as never; }));
    render();
    click('Finish quiz');
    click('Finish quiz');
    clearAllDrafts();
    answer(finished());
    await settle();
    expect(currentCourse.value!.state.items['1']!.attempt_count).toBe(1);
    expect(vi.mocked(api.get)).not.toHaveBeenCalled();
  });

  it('finish run_changed moves the course', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, 'Run changed', 'run_changed'));
    render();
    click('Finish quiz');
    click('Finish quiz');
    await settle();
    expect(courseMoved).toHaveBeenCalledTimes(1);
    expect(toastTexts()).toEqual([]);
  });
});

describe('a preview check still running', () => {
  it('submit off while a preview check runs, also after a remount', () => {
    seed(1, A1, M1);
    busy = true;
    render();
    click('Try again');
    pick(1022);
    expect(submit().disabled).toBe(true);
    leave();
    render();
    expect(submit().disabled).toBe(true);
    busy = false;
    flushSync();
    expect(submit().disabled).toBe(false);
  });
});

describe('refusals', () => {
  it('quiz_changed shows the newest result', async () => {
    seed(1, { '101': [1011] }, { '101': 'incorrect' });
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1012] }, { '101': 'correct' });
      return 'done';
    });
    render(quiz(1));
    click('Try again');
    pick(1012);
    submit().click();
    await settle();
    expect(result()).toContain('Attempt 2 of 3');
    expect(marks()).toEqual(['correct']);
    expect(getDraft(KEY)).toBeUndefined();
    expect(toastTexts()).toEqual([CHANGED]);
  });

  it('quiz_changed keeps an edited draft for Try again', async () => {
    seed(1, { '101': [1011] }, { '101': 'incorrect' }, 4);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1011] }, { '101': 'incorrect' });
      return 'done';
    });
    render(quiz(1));
    click('Try again');
    pick(1012);
    submit().click();
    await settle();
    expect(result()).toContain('Attempt 2 of 4');
    expect(isParked(KEY)).toBe(true);
    expect(hasUnsavedDrafts()).toBe(true);
    click('Try again');
    expect(checked()).toEqual([1012]);
    expect(submit().disabled).toBe(false);
  });

  it('quiz_changed with a failed reload keeps the form and draft', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockResolvedValueOnce('failed');
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    expect(checked()).toEqual([1011, 1022]);
    expect(getDraft(KEY)).toEqual({ '101': [1011], '102': [1022] });
    expect(isParked(KEY)).toBe(false);
    expect(submit().disabled).toBe(false);
    expect(toastTexts()).toEqual(['This quiz has a newer result than this page showed.']);
  });

  it('refused edits survive two newer attempts while away', async () => {
    seed(1, A1, M1, 4);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' });
      return 'done';
    });
    render();
    click('Try again');
    pick(1012);
    pick(1022);
    submit().click();
    flushSync();
    leave();
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    landed(3, { '101': [1011], '102': [1021] }, { '101': 'incorrect', '102': 'incorrect' });
    render();
    expect(result()).toContain('Attempt 3 of 4');
    click('Try again');
    expect(checked()).toEqual([1011, 1022]);
  });

  it('first-attempt refusal with a failed reload keeps the draft usable', async () => {
    seed(0, null, null);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }));
    vi.mocked(reloadCourse).mockResolvedValueOnce('failed');
    render();
    pick(1011);
    pick(1021);
    submit().click();
    flushSync();
    leave();
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    render();
    expect(checked()).toEqual([1011, 1021]);
    expect(submit().disabled).toBe(false);
    submit().click();
    await settle();
    expect(posts()).toHaveLength(2);
  });

  it('quiz_changed then remount keeps the newest result shown', async () => {
    seed(1, { '101': [1011] }, { '101': 'incorrect' });
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1011] }, { '101': 'incorrect' });
      return 'done';
    });
    render(quiz(1));
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    leave();
    render(quiz(1));
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    expect(result()).toContain('Attempt 2 of 3');
    expect(marks()).toEqual(['incorrect']);
    click('Try again');
    expect(checked()).toEqual([1012]);
  });

  it('a failed submit\'s draft follows a newer attempt that landed meanwhile', async () => {
    seed(1, A1, M1, 4);
    let fail!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { fail = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    landed(2, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' });
    fail(new ApiError(500, 'boom'));
    await settle();
    expect(getDraft(KEY)).toEqual({ '101': [1012], '102': [1022] });
  });

  it('a refusal landing on an open retry with no edits shows the result, edits kept for Try again', async () => {
    seed(1, A1, M1, 4);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' });
      return 'done';
    });
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Try again');
    expect(checked()).toEqual([1011, 1021]);
    // An answer changed and changed back: no edits left, but the form was touched.
    pick(1012);
    pick(1011);
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    expect(result()).toContain('Attempt 2 of 4');
    click('Try again');
    expect(checked()).toEqual([1012, 1022]);
  });

  it('a first-attempt refusal still reloading keeps its draft parked on remount', async () => {
    seed(0, null, null);
    let refuse!: (e: unknown) => void;
    let reloaded!: () => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }));
    vi.mocked(reloadCourse).mockImplementationOnce(() => new Promise((res) => {
      reloaded = () => { landed(1, { '101': [1012], '102': [1021] }, { '101': 'correct', '102': 'incorrect' }); res('done'); };
    }));
    render();
    pick(1011);
    pick(1021);
    submit().click();
    flushSync();
    leave();
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    render();
    expect(checked()).toEqual([]);
    // Read-only until the reload says what to show.
    expect(radio(1011).disabled).toBe(true);
    reloaded();
    await settle();
    expect(result()).toContain('Attempt 1 of 3');
    click('Try again');
    expect(checked()).toEqual([1011, 1021]);
    expect(submit().disabled).toBe(false);
  });

  it('an older refusal leaves a newer refused draft parked', async () => {
    seed(1, A1, M1, 4);
    let refuseA!: (e: unknown) => void;
    let refuseB!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseA = rej; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseB = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, A1, M1);
      return 'done';
    });
    refuseB(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    expect(isParked(KEY)).toBe(true);
    vi.mocked(reloadCourse).mockResolvedValueOnce('failed');
    refuseA(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    expect(isParked(KEY)).toBe(true);
    expect(result()).toContain('Attempt 2 of 4');
    expect(toastTexts()).toEqual([CHANGED]);
  });

  it('an older refusal still reloading leaves a newer refused draft parked', async () => {
    seed(1, A1, M1, 4);
    let refuseA!: (e: unknown) => void;
    let refuseB!: (e: unknown) => void;
    let reloadA!: (r: 'failed') => void;
    let reloadB!: () => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseA = rej; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseB = rej; }));
    vi.mocked(reloadCourse)
      .mockImplementationOnce(() => new Promise((res) => { reloadA = res; }))
      .mockImplementationOnce(() => new Promise((res) => {
        reloadB = () => { landed(2, A1, M1); res('done'); };
      }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    refuseA(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    leave();
    render();
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    refuseB(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    reloadA('failed');
    await settle();
    expect(isParked(KEY)).toBe(true);
    reloadB();
    await settle();
    expect(isParked(KEY)).toBe(true);
    expect(result()).toContain('Attempt 2 of 4');
    expect(toastTexts()).toEqual([CHANGED]);
  });

  it('two refusals that both find the quiz used up toast once', async () => {
    seed(1, A1, M1);
    let refuseA!: (e: unknown) => void;
    let refuseB!: (e: unknown) => void;
    let reloadA!: () => void;
    let reloadB!: () => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseA = rej; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseB = rej; }));
    vi.mocked(reloadCourse)
      .mockImplementationOnce(() => new Promise((res) => { reloadA = () => { landed(3, A1, M1); res('done'); }; }))
      .mockImplementationOnce(() => new Promise((res) => { reloadB = () => res('done'); }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    refuseA(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    leave();
    render();
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    refuseB(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    reloadA();
    await settle();
    reloadB();
    await settle();
    expect(toastTexts()).toEqual([CHANGED]);
  });

  it('a refusal whose reload signs the student out shows no toast', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      session.user = null;
      return 'skipped';
    });
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    expect(toastTexts()).toEqual([]);
  });

  it('a refusal that finds the quiz used up keeps no draft', async () => {
    seed(1, A1, M1);
    let refuse!: (e: unknown) => void;
    vi.mocked(api.post).mockImplementationOnce(() => new Promise((_, rej) => { refuse = rej; }));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(3, A1, M1);
      return 'done';
    });
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    refuse(new ApiError(409, CHANGED, 'quiz_changed'));
    await settle();
    expect(getDraft(KEY)).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('a refusal that finds the quiz used up gives focus to the card once the answers load', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, CHANGED, 'quiz_changed'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(3, A1, M1);
      return 'done';
    });
    vi.mocked(api.get).mockResolvedValueOnce(revealOf(A1, M1));
    render();
    click('Try again');
    pick(1022);
    submit().focus();
    submit().click();
    await settle();
    await settle();
    expect(document.activeElement).toBe(host.querySelector('.result'));
  });

  it('same-answers refusal reloads', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, 'Change at least one answer first.'));
    vi.mocked(reloadCourse).mockImplementationOnce(async () => {
      landed(2, { '101': [1011], '102': [1022] }, { '101': 'correct', '102': 'correct' });
      return 'done';
    });
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    expect(reloadCourse).toHaveBeenCalledTimes(1);
    expect(result()).toContain('Attempt 2 of 3');
    expect(getDraft(KEY)).toBeUndefined();
    expect(toastTexts()).toEqual(['Change at least one answer first.']);
  });

  it('max refusal drops the draft and reloads', async () => {
    seed(1, A1, M1);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, 'Max attempts reached'));
    let finish!: (r: 'done') => void;
    vi.mocked(reloadCourse).mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    expect(getDraft(KEY)).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(reloadCourse).toHaveBeenCalledTimes(1);
    seed(3, { '101': [1012], '102': [1022] }, { '101': 'incorrect', '102': 'correct' });
    finish('done');
    await settle();
    expect(checked()).toEqual([1012, 1022]);
    expect(vi.mocked(api.get)).toHaveBeenCalled();
  });

  it('final reply after leaving the course drops the draft', async () => {
    seed(2, A1, M1);
    let answerA!: (r: QuizSubmitResponse) => void;
    let refuseB!: (e: unknown) => void;
    vi.mocked(api.post)
      .mockImplementationOnce(() => new Promise((res) => { answerA = res as never; }))
      .mockImplementationOnce(() => new Promise((_, rej) => { refuseB = rej; }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    flushSync();
    leave();
    render();
    click('Try again');
    pick(1012);
    submit().click();
    flushSync();
    leave();
    seed(0, null, null, 3, 'other');
    answerA(reply({ attempt_count: 3, can_retry: false }));
    await settle();
    refuseB(new ApiError(500, 'boom'));
    await settle();
    expect(getDraft(KEY)).toBeUndefined();
    expect(hasUnsavedDrafts()).toBe(false);
  });
});

describe('an answer key fixed since', () => {
  it('lets the same answers be sent again when they would now grade differently', async () => {
    seed(1, A1, M1);
    currentCourse.value!.state.items['1'] = { ...currentCourse.value!.state.items['1']!, grade_changed: true };
    vi.mocked(api.post).mockResolvedValueOnce(reply({ attempt_count: 2, score_correct: 2, marks: { '101': 'correct', '102': 'correct' } }));
    render();
    click('Try again');
    expect(checked()).toEqual([1011, 1021]);
    expect(submit().disabled).toBe(false);
    expect(host.textContent).not.toContain('Change at least one answer first.');
    submit().click();
    await settle();
    expect(posts()[0]![1]).toMatchObject({ answers: A1, attempt: 1 });
    expect(marks()).toEqual(['correct', 'correct']);
  });

  it('the hint says the same answers can be sent again', () => {
    seed(1, A1, M1);
    currentCourse.value!.state.items['1'] = { ...currentCourse.value!.state.items['1']!, grade_changed: true };
    render();
    const ids = button('Try again').getAttribute('aria-describedby')!.split(' ');
    expect(document.getElementById(ids[2]!)?.textContent)
      .toBe('The answer key was corrected after this attempt. You can send the same answers again to have them checked.');
  });

  it('keeps Submit off for the same answers otherwise', () => {
    seed(1, A1, M1);
    render();
    click('Try again');
    expect(submit().disabled).toBe(true);
  });
});

describe('a used-up quiz', () => {
  it('last attempt shows submit marks before the reveal', async () => {
    seed(2, A1, M1);
    vi.mocked(api.post).mockResolvedValueOnce(reply({ attempt_count: 3, can_retry: false, marks: { '101': 'correct', '102': 'correct' } }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    expect(marks()).toEqual(['correct', 'correct']);
    expect(checked()).toEqual([1011, 1022]);
    expect(hasButton('Show correct answers')).toBe(true);
  });

  it('reveal marks replace different submit marks', async () => {
    seed(2, A1, M1);
    vi.mocked(api.post).mockResolvedValueOnce(reply({ attempt_count: 3, can_retry: false, marks: { '101': 'correct', '102': 'correct' } }));
    vi.mocked(api.get).mockResolvedValueOnce(revealOf({ '101': [1011], '102': [1022] }, { '101': 'correct', '102': 'incorrect' }));
    render();
    click('Try again');
    pick(1022);
    submit().click();
    await settle();
    click('Show correct answers');
    await settle();
    expect(marks()).toEqual(['correct', 'incorrect']);
  });

  it('failed reveal keeps the saved marks', async () => {
    seed(3, A1, M1);
    vi.mocked(api.get).mockRejectedValueOnce(new ApiError(500, 'boom'));
    render();
    await settle();
    expect(marks()).toEqual(['correct', 'incorrect']);
    expect(checked()).toEqual([1011, 1021]);
    expect(result()).toContain('Attempt 3 of 3');
  });

  it('reopened used-up quiz shows saved answers while the reveal loads', () => {
    seed(3, A1, M1);
    render();
    expect(checked()).toEqual([1011, 1021]);
    expect(radio(1011).disabled).toBe(true);
    expect(marks()).toEqual(['correct', 'incorrect']);
    expect(result()).toContain('Score: 1 / 2');
    expect(vi.mocked(api.get)).toHaveBeenCalledTimes(1);
  });
});
