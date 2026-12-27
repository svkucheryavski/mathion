import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});
vi.mock('../stores/toasts.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/toasts.svelte')>();
  return { ...actual, pushToast: vi.fn() };
});

import { api, ApiError } from '../lib/api';
import { pushToast } from '../stores/toasts.svelte';
import { currentCourse } from '../stores/currentCourse.svelte';
import { createPreviewSource, PREVIEW_CHANGED, PREVIEW_GONE } from '../lib/preview/previewSource';
import { startOver, previewKey, previewMeta, previewChecking } from '../lib/preview/previewState.svelte';
import { VID, UID, snapshot, dndContent, entry, deferred, fakeStorage, throwingStorage, useStorage, stubAssign, Z1, Z2, IA, IB } from './previewFixture';

const item = (id: number) => currentCourse.value!.state.items[String(id)];
const ANSWERS = { '101': [1001], '102': '3' };
const OTHER = { '101': [1002], '102': '3' };
const MARKS = { '101': 'correct', '102': 'incorrect' } as const;

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(pushToast).mockClear();
  currentCourse.value = snapshot();
  previewMeta.value = { versionId: VID, userId: UID, label: 'L' };
  previewChecking.clear();
});

async function rejection(p: Promise<unknown>): Promise<ApiError> {
  const e = await p.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(ApiError);
  return e as ApiError;
}

describe('preview source', () => {
  it('track never covers by time alone', async () => {
    const s = createPreviewSource(VID);
    await s.track(11, { time_spent: 7 }, null);
    await s.track(11, { time_spent: 3 }, null);
    expect(item(11)).toMatchObject({
      is_covered: false, time_spent: 10, attempt_count: 0, max_attempts: 2, last_score: null, last_answers: null,
    });
    expect(item(11)!.last_visited_at).toEqual(expect.any(String));
    currentCourse.value!.state.items['11']!.is_covered = true;
    await s.track(11, { time_spent: 1 }, null);
    expect(item(11)!.is_covered).toBe(true);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('track covers on is_covered true', async () => {
    const s = createPreviewSource(VID);
    await s.track(11, { time_spent: 0, is_covered: true }, null);
    expect(item(11)).toMatchObject({ is_covered: true, time_spent: 0 });
  });

  it('track does nothing without the snapshot', async () => {
    const s = createPreviewSource(VID);
    currentCourse.value = null;
    await s.track(11, { time_spent: 5, is_covered: true }, null);
    expect(currentCourse.value).toBeNull();
    currentCourse.value = { ...snapshot(), slug: 'alg' };
    await s.track(11, { time_spent: 5, is_covered: true }, null);
    expect(currentCourse.value.state.items).toEqual({});
    expect(api.post).not.toHaveBeenCalled();
  });

  it('submit builds the response and records the attempt', async () => {
    const s = createPreviewSource(VID);
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: { '101': 'partial' } });
    const res = await s.submit(12, ANSWERS, null, 0);
    expect(vi.mocked(api.post).mock.calls).toEqual([['/api/preview/items/12/check', { answers: ANSWERS }]]);
    expect(res).toEqual({ item_id: 12, attempt_count: 1, max_attempts: 2, score_correct: 1, score_total: 2, can_retry: true,
      marks: { '101': 'partial' } });
    expect(item(12)).toMatchObject({
      attempt_count: 1, max_attempts: 2, last_answers: ANSWERS, last_score: { correct: 1, total: 2 }, is_covered: true,
      last_marks: { '101': 'partial' },
    });
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    expect(await s.submit(12, OTHER, null, 1)).toMatchObject({ attempt_count: 2, can_retry: false });
    expect(item(12)).toMatchObject({ last_score: { correct: 2, total: 2 }, last_answers: OTHER, last_marks: {} });
  });

  it('identical answers are refused', async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 1, last_answers: ANSWERS }) });
    const e = await rejection(createPreviewSource(VID).submit(12, { '102': '3', '101': [1001] }, null, 1));
    expect([e.status, e.detail]).toEqual([409, 'Change at least one answer first.']);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('stale attempt refused', async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 1, last_answers: ANSWERS }) });
    const s = createPreviewSource(VID);
    for (const p of [s.submit(12, OTHER, null, 0), s.submit(12, OTHER, null, 2), s.finish(12, 2, null)]) {
      const e = await rejection(p);
      expect([e.status, e.errorCode]).toEqual([409, 'quiz_changed']);
    }
    expect(api.post).not.toHaveBeenCalled();
    expect(item(12)!.attempt_count).toBe(1);
  });

  it("submit refuses past the limit with ApiError 409 'Max attempts reached'", async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 2 }) });
    const e = await rejection(createPreviewSource(VID).submit(12, ANSWERS, null, 2));
    expect([e.status, e.detail]).toEqual([409, 'Max attempts reached']);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('second check while one runs is refused', async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 1, last_answers: ANSWERS }) });
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const first = s.submit(12, OTHER, null, 1);
    const e = await rejection(s.submit(12, { '101': [1001], '102': '9' }, null, 1));
    expect([e.status, e.errorCode]).toEqual([409, 'quiz_changed']);
    const f = await rejection(s.finish(12, 1, null));
    expect([f.status, f.errorCode]).toEqual([409, 'quiz_changed']);
    reply.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: {} });
    expect(await first).toMatchObject({ attempt_count: 2, can_retry: false });
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('busy is true while a check runs, also after remount, false after a failed check', async () => {
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    expect(s.busy(12)).toBe(false);
    const sent = s.submit(12, ANSWERS, null, 0);
    expect(s.busy(12)).toBe(true);
    expect(createPreviewSource(VID).busy(12)).toBe(true);
    expect(s.busy(13)).toBe(false);
    reply.reject(new TypeError('Failed to fetch'));
    await expect(sent).rejects.toBeInstanceOf(TypeError);
    expect(createPreviewSource(VID).busy(12)).toBe(false);
  });

  it('late reply after finish is dropped', async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 1, last_answers: ANSWERS, last_score: { correct: 1, total: 2 } }) });
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const sent = s.submit(12, OTHER, null, 1);
    item(12)!.attempt_count = 2; // used up meanwhile, as a finish leaves it
    reply.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    const e = await rejection(sent);
    expect([e.status, e.errorCode]).toEqual([409, 'quiz_changed']);
    expect(item(12)).toMatchObject({ attempt_count: 2, last_answers: ANSWERS, last_score: { correct: 1, total: 2 } });
  });

  it('finish sets count to max and keeps marks', async () => {
    currentCourse.value = snapshot({
      '12': entry({ attempt_count: 1, last_answers: ANSWERS, last_score: { correct: 1, total: 2 }, last_marks: MARKS }),
    });
    const res = await createPreviewSource(VID).finish(12, 1, null);
    expect(res).toEqual({
      item_id: 12, attempt_count: 2, max_attempts: 2, score_correct: 1, score_total: 2, last_answers: ANSWERS, marks: MARKS,
    });
    expect(item(12)).toMatchObject({ attempt_count: 2, max_attempts: 2, last_answers: ANSWERS, last_marks: MARKS });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('finish before any attempt is refused', async () => {
    const e = await rejection(createPreviewSource(VID).finish(12, 0, null));
    expect([e.status, e.detail]).toEqual([409, 'Nothing to finish yet']);
    expect(item(12)).toBeUndefined();
  });

  it('a failed send frees its place under the limit', async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 1 }) });
    const s = createPreviewSource(VID);
    const network = new TypeError('Failed to fetch');
    vi.mocked(api.post).mockRejectedValueOnce(network);
    await expect(s.submit(12, ANSWERS, null, 1)).rejects.toBe(network);
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    expect(await s.submit(12, ANSWERS, null, 1)).toMatchObject({ attempt_count: 2 });
  });

  it('submit without the preview snapshot gives the gone sentence', async () => {
    const s = createPreviewSource(VID);
    currentCourse.value = null;
    const e = await rejection(s.submit(12, ANSWERS, null, 0));
    expect([e.status, e.displayMessage]).toEqual([403, PREVIEW_GONE]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("a late reply never writes into another admin's preview", async () => {
    const storage = fakeStorage();
    useStorage(storage);
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const sent = s.submit(12, ANSWERS, null, 0);
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 1 }) });
    previewMeta.value = { versionId: VID, userId: 2, label: 'L' };
    // The other admin's own send is not held back by the first one's.
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 0, score_total: 2, marks: {} });
    expect(await s.submit(12, ANSWERS, null, 1)).toMatchObject({ attempt_count: 2 });
    reply.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent;
    expect(item(12)).toMatchObject({ attempt_count: 2, last_score: { correct: 0, total: 2 } });
    // It is kept for its sender instead.
    const mine = JSON.parse(storage.getItem(previewKey(UID, VID))!);
    expect(mine['12']).toMatchObject({ attempt_count: 1, last_answers: ANSWERS, last_score: { correct: 2, total: 2 } });
    expect(storage.getItem(previewKey(2, VID))).toBeNull();
  });

  it('a reply landing while signed out is kept for the return', async () => {
    const storage = fakeStorage();
    useStorage(storage);
    storage.setItem(previewKey(UID, VID), JSON.stringify({ '11': entry({ time_spent: 4 }) }));
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const sent = s.submit(12, ANSWERS, null, 0);
    currentCourse.value = null; // a 401 elsewhere cleared the store
    reply.resolve({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await sent).toMatchObject({ attempt_count: 1 });
    const saved = JSON.parse(storage.getItem(previewKey(UID, VID))!);
    expect(saved['11']).toEqual(entry({ time_spent: 4 }));
    expect(saved['12']).toMatchObject({ attempt_count: 1, last_answers: ANSWERS, last_score: { correct: 1, total: 2 }, is_covered: true });
  });

  it('a reply nothing can keep is refused', async () => {
    useStorage(throwingStorage());
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const sent = s.submit(12, ANSWERS, null, 0);
    currentCourse.value = null; // signed out, and storage is blocked
    reply.resolve({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect((await rejection(sent)).errorCode).toBe('quiz_changed');
  });

  it('a reveal that lands after another admin opened the preview is refused', async () => {
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 2, last_answers: ANSWERS, last_score: { correct: 1, total: 2 } }) });
    const reply = deferred<unknown>();
    vi.mocked(api.get).mockReturnValueOnce(reply.promise as Promise<never>);
    const shown = createPreviewSource(VID).reveal(12);
    currentCourse.value = snapshot({ '12': entry({ attempt_count: 2, last_answers: OTHER, last_score: { correct: 2, total: 2 } }) });
    previewMeta.value = { versionId: VID, userId: 2, label: 'L' };
    const q = (id: number, type: string, correct: number[]) => ({
      id, type, text_html: '', explanation_html: null, correct_option_ids: correct, correct_numeric: null, correct_text: null, student_answer: null,
    });
    reply.resolve({ item_id: 12, questions: [q(101, 'single_choice', [1001]), q(102, 'numeric_answer', [])] });
    expect((await rejection(shown)).displayMessage).toBe(PREVIEW_GONE);
  });

  it('submit passes an unreadable formula through', async () => {
    const body = { detail: 'Question 2: Put * between the two parts, for example 2*x.', error_code: 'formula_unreadable', question_id: 102 };
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(422, body.detail, body.error_code, body));
    const e = await rejection(createPreviewSource(VID).submit(12, ANSWERS, null, 0));
    expect([e.status, e.errorCode, e.displayMessage]).toEqual([422, 'formula_unreadable', body.detail]);
    expect(e.body).toEqual(body);
  });

  it('submit maps 422 to the changed sentence', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(422, "Missing answers for questions: {'101'}"));
    const e = await rejection(createPreviewSource(VID).submit(12, ANSWERS, null, 0));
    expect(e.status).toBe(409);
    expect(e.displayMessage).toBe(PREVIEW_CHANGED);
    expect(e.detail).not.toBe('Max attempts reached');
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(409, 'Quiz has no questions'));
    expect((await rejection(createPreviewSource(VID).submit(12, ANSWERS, null, 0))).displayMessage).toBe(PREVIEW_CHANGED);
    expect(item(12)).toBeUndefined();
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('submit maps 404 to the gone sentence', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(404, 'Item not found'));
    const e = await rejection(createPreviewSource(VID).submit(12, ANSWERS, null, 0));
    expect([e.status, e.displayMessage]).toEqual([403, PREVIEW_GONE]);
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(403, 'Access denied'));
    expect((await rejection(createPreviewSource(VID).submit(12, ANSWERS, null, 0))).displayMessage).toBe(PREVIEW_GONE);
    const network = new TypeError('Failed to fetch');
    vi.mocked(api.post).mockRejectedValueOnce(network);
    await expect(createPreviewSource(VID).submit(12, ANSWERS, null, 0)).rejects.toBe(network);
    expect(pushToast).not.toHaveBeenCalled();
  });

  it("a reply after Start over's generation bump writes nothing", async () => {
    useStorage(fakeStorage());
    stubAssign();
    const s = createPreviewSource(VID);
    const reply = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(reply.promise as Promise<never>);
    const sent = s.submit(12, ANSWERS, null, 0);
    startOver(previewKey(UID, VID), VID);
    expect(createPreviewSource(VID).busy(12)).toBe(false);
    reply.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    const e = await rejection(sent);
    expect(e.errorCode).toBe('quiz_changed');
    await s.track(11, { time_spent: 9, is_covered: true }, null);
    expect(currentCourse.value!.state.items).toEqual({});
  });

  it('reveal fills attempt count, score and student answers', async () => {
    currentCourse.value = snapshot({
      '12': entry({ attempt_count: 2, last_score: { correct: 1, total: 2 }, last_answers: ANSWERS, last_marks: MARKS }),
    });
    const q101 = { id: 101, type: 'single_choice', text_html: 'a', explanation_html: '<p>e</p>', correct_option_ids: [1002], correct_numeric: null, correct_text: null, student_answer: null };
    const q102 = { id: 102, type: 'numeric_answer', text_html: 'b', explanation_html: null, correct_option_ids: [], correct_numeric: 4, correct_text: null, student_answer: null };
    vi.mocked(api.get).mockResolvedValueOnce({ item_id: 12, questions: [q101, q102] });
    const res = await createPreviewSource(VID).reveal(12);
    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/preview/items/12/reveal']]);
    expect(res).toEqual({
      item_id: 12, attempt_count: 2, score_correct: 1, score_total: 2, marks: MARKS,
      questions: [{ ...q101, student_answer: [1001] }, { ...q102, student_answer: '3' }],
    });
  });

  it('reveal refuses a key the page cannot draw', async () => {
    const q = (id: number, type: string, correct: number[]) => ({
      id, type, text_html: '', explanation_html: null, correct_option_ids: correct, correct_numeric: null, correct_text: null, student_answer: null,
    });
    const cases = [
      [q(101, 'single_choice', [1001]), q(102, 'numeric_answer', []), q(999, 'text_answer', [])],
      [q(101, 'single_choice', [1001])],
      [q(101, 'single_choice', [1031]), q(102, 'numeric_answer', [])],
      [q(101, 'single_choice', [1001]), q(102, 'single_choice', [1002])],
    ];
    for (const questions of cases) {
      vi.mocked(api.get).mockResolvedValueOnce({ item_id: 12, questions });
      const e = await rejection(createPreviewSource(VID).reveal(12));
      expect([e.status, e.displayMessage]).toEqual([409, PREVIEW_CHANGED]);
    }
    vi.mocked(api.get).mockRejectedValueOnce(new ApiError(404, 'Item not found'));
    expect((await rejection(createPreviewSource(VID).reveal(12))).displayMessage).toBe(PREVIEW_GONE);
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('courseBase and showBackToCourses', async () => {
    const s = createPreviewSource(VID);
    expect(s.courseBase('alg')).toBe('/preview/v/5');
    expect(s.showBackToCourses).toBe(false);
    await expect(s.load('alg')).resolves.toBeUndefined();
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe('preview source: drag and drop', () => {
  const keyRow = (key: string, zones: string[]) => ({ key, zones, right_html: '', wrong_html: '' });
  const reveal105 = (board_key: unknown) => ({
    id: 105, type: 'drag_and_drop', text_html: 'd', explanation_html: null, correct_option_ids: [],
    correct_numeric: null, correct_text: null, student_answer: null, board_key,
  });
  beforeEach(() => {
    currentCourse.value = snapshot({
      '14': entry({ attempt_count: 2, last_score: { correct: 0, total: 1 }, last_answers: { '105': { [IA]: Z2 } } }),
    }, dndContent());
  });

  it("key rows in the author's order, not the board's, still draw", async () => {
    const key = [keyRow(IB, []), keyRow(IA, [Z1])];
    vi.mocked(api.get).mockResolvedValueOnce({ item_id: 14, questions: [reveal105(key)] });
    const res = await createPreviewSource(VID).reveal(14);
    expect(res.questions[0]).toMatchObject({ board_key: key });
  });

  it('the preview reveal draws a board key that fits', async () => {
    const key = [keyRow(IA, [Z1]), keyRow(IB, [])];
    vi.mocked(api.get).mockResolvedValueOnce({ item_id: 14, questions: [reveal105(key)] });
    const res = await createPreviewSource(VID).reveal(14);
    expect(res.questions).toEqual([{ ...reveal105(key), student_answer: { [IA]: Z2 } }]);
  });

  it('a board key with another item set is a changed quiz', async () => {
    const cases = [
      [keyRow(IA, [Z1])],
      [keyRow(IA, [Z1]), keyRow(IB, [Z2]), keyRow('igone0000', [Z1])],
      [keyRow(IA, [Z1]), keyRow('igone0000', [Z2])],
      [keyRow(IA, [Z1]), keyRow(IB, [Z2]), keyRow(IA, [Z2])],
      null,
    ];
    for (const key of cases) {
      vi.mocked(api.get).mockResolvedValueOnce({ item_id: 14, questions: [reveal105(key)] });
      const e = await rejection(createPreviewSource(VID).reveal(14));
      expect([e.status, e.displayMessage]).toEqual([409, PREVIEW_CHANGED]);
    }
  });

  it('a malformed board key is a changed quiz, not a crash', async () => {
    const cases: unknown[] = [
      {}, 'x', [{ key: IA, zones: null }, keyRow(IB, [])], [null, keyRow(IB, [])], [keyRow(IA, [Z1]), { key: IB }],
      [{ key: IA, zones: 'zleft0000' }, keyRow(IB, [])],
      [keyRow(IA, [Z1]), { key: IB, zones: { 0: Z2 } }],
      [{ ...keyRow(IA, [Z1]), wrong_html: 5 }, keyRow(IB, [])],
      [keyRow(IA, [Z1]), { ...keyRow(IB, []), right_html: ['x'] }],
    ];
    for (const key of cases) {
      vi.mocked(api.get).mockResolvedValueOnce({ item_id: 14, questions: [reveal105(key)] });
      const e = await rejection(createPreviewSource(VID).reveal(14));
      expect([e.status, e.displayMessage]).toEqual([409, PREVIEW_CHANGED]);
    }
  });

  it('a key row without messages still draws', async () => {
    const key = [{ key: IA, zones: [Z1] }, { key: IB, zones: [], right_html: null, wrong_html: null }];
    vi.mocked(api.get).mockResolvedValueOnce({ item_id: 14, questions: [reveal105(key)] });
    const res = await createPreviewSource(VID).reveal(14);
    expect(res.questions[0]).toMatchObject({ board_key: key });
  });

  it('a board key naming an unknown zone is a changed quiz', async () => {
    for (const key of [[keyRow(IA, [Z1, 'zgone0000']), keyRow(IB, [])], [keyRow(IA, [Z1]), keyRow(IB, ['zgone0000'])]]) {
      vi.mocked(api.get).mockResolvedValueOnce({ item_id: 14, questions: [reveal105(key)] });
      const e = await rejection(createPreviewSource(VID).reveal(14));
      expect([e.status, e.displayMessage]).toEqual([409, PREVIEW_CHANGED]);
    }
  });
});
