import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

import { api, ApiError } from '../lib/api';
import { currentCourse } from '../stores/currentCourse.svelte';
import { coldLoad } from '../lib/preview/coldLoad';
import { previewChecking, previewKey, previewMeta, startSaving, stopSaving } from '../lib/preview/previewState.svelte';
import { flushSync } from 'svelte';
import { createPreviewSource } from '../lib/preview/previewSource';
import { clearAllDrafts, draftKey, getDraft, restoreDraft, setDraft, takeDraft } from '../stores/quizDrafts.svelte';
import { session } from '../stores/session.svelte';
import type { ItemStateEntry } from '../lib/types';
import { VID, UID, snapshot, content, dndContent, entry, deferred, fakeStorage, throwingStorage, useStorage, Z1, IA, IB } from './previewFixture';

let storage: Storage;
const save = (items: Record<string, ItemStateEntry>) => storage.setItem(previewKey(UID, VID), JSON.stringify(items));
const items = () => currentCourse.value!.state.items;

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  currentCourse.value = null;
  previewMeta.value = null;
  storage = fakeStorage();
  useStorage(storage);
  previewChecking.clear();
  clearAllDrafts();
});

describe('preview cold load', () => {
  it('fills the snapshot with preview slug, empty run parts, course id 0', async () => {
    const c = content();
    vi.mocked(api.get).mockResolvedValueOnce(c);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/preview/versions/5/content']]);
    expect(currentCourse.value).toEqual({
      key: 'preview:5', slug: 'preview:5', versionId: 5, runId: null, course: { id: 0, slug: 'alg', name: 'Algebra' },
      version: c.version, blocks: c.blocks, state: { version_id: 5, run_id: null, items: {} },
      miniProjectsByBlockId: {}, teachers: [],
    });
    expect(previewMeta.value).toEqual({ versionId: 5, userId: 1, label: 'L' });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('drops saved items no longer in the content', async () => {
    save({ '11': entry({ time_spent: 4 }), '999': entry() });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({ '11': entry({ time_spent: 4 }) });
  });

  it('re-marks a saved quiz and replaces its score', async () => {
    const answers = { '101': [1002], '102': '4' };
    save({ '12': entry({ attempt_count: 1, last_answers: answers, last_score: { correct: 0, total: 2 } }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2, marks: { '101': 'correct', '102': 'correct' } });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(vi.mocked(api.post).mock.calls).toEqual([['/api/preview/items/12/check', { answers }]]);
    expect(items()['12']).toEqual(entry({
      attempt_count: 1, last_answers: answers, last_score: { correct: 2, total: 2 }, last_marks: { '101': 'correct', '102': 'correct' },
    }));
  });

  it('marks survive a session reload', async () => {
    const answers = { '101': [1001], '102': '4' };
    const marks = { '101': 'incorrect', '102': 'correct' } as const;
    currentCourse.value = snapshot();
    previewMeta.value = { versionId: VID, userId: UID, label: 'L' };
    startSaving(VID);
    try {
      vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks });
      await createPreviewSource(VID).submit(12, answers, null, 0);
      flushSync();
    } finally {
      stopSaving();
    }
    expect(JSON.parse(storage.getItem(previewKey(UID, VID))!)['12']).toMatchObject({ last_marks: marks });
    currentCourse.value = null;
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_marks: marks, last_score: { correct: 1, total: 2 } });
  });

  it('reload re-marks marks with the score', async () => {
    const answers = { '101': [1001], '102': '4' };
    save({ '12': entry({ attempt_count: 1, last_answers: answers, last_score: { correct: 1, total: 2 }, last_marks: { '101': 'incorrect', '102': 'correct' } }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2, marks: { '101': 'correct', '102': 'correct' } });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['12']).toMatchObject({ last_marks: { '101': 'correct', '102': 'correct' }, last_score: { correct: 2, total: 2 } });
  });

  it('clears a quiz whose saved option left that question', async () => {
    save({
      '12': entry({ attempt_count: 1, last_answers: { '101': [1031], '102': '4' } }),
      '13': entry({ attempt_count: 1, last_answers: { '103': [1031, 5555] } }),
      '11': entry({ time_spent: 2 }),
    });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({ '11': entry({ time_spent: 2 }) });
    expect(api.post).not.toHaveBeenCalled();

    // An option moved to another question of the same quiz also clears it.
    const moved = content();
    const quiz = moved.blocks[0]!.sequences[0]!.items[1]!;
    if (quiz.type !== 'quiz') throw new Error('fixture');
    quiz.questions = [
      { id: 101, type: 'single_choice', text_md: '', text_html: 'a', order: 0, options: [{ id: 1002, text: 'y', text_html: 'y' }] },
      { id: 102, type: 'single_choice', text_md: '', text_html: 'b', order: 1, options: [{ id: 1001, text: 'x', text_html: 'x' }] },
    ];
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1001], '102': [1001] } }) });
    vi.mocked(api.get).mockResolvedValueOnce(moved);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
    expect(api.post).not.toHaveBeenCalled();
  });

  it('keeps a saved numeric or text answer: its question has an empty options list', async () => {
    const quiz = content().blocks[0]!.sequences[0]!.items[1]!;
    if (quiz.type !== 'quiz') throw new Error('fixture');
    expect(quiz.questions[1]).toMatchObject({ type: 'numeric_answer', options: [] });
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1002], '102': '4' } }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2 });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_answers: { '101': [1002], '102': '4' } });
  });

  it('clears a quiz whose saved answer is of the wrong kind for its question', async () => {
    // A text answer saved before the question became a choice question.
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': '3', '102': '4' } }), '11': entry({ time_spent: 2 }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({ '11': entry({ time_spent: 2 }) });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('clears a quiz the check refuses with 422', async () => {
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1001] } }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(422, "Missing answers for questions: {'102'}"));
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
  });

  it('network failure during re-check returns retry and assigns nothing', async () => {
    save({
      '12': entry({ attempt_count: 1, last_answers: { '101': [1001], '102': '1' } }),
      '13': entry({ attempt_count: 1, last_answers: { '103': [1031] } }),
    });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 13, score_correct: 1, score_total: 1 });
    expect(await coldLoad(VID, UID)).toEqual({ ok: false, kind: 'retry' });
    expect(currentCourse.value).toBeNull();
    expect(previewMeta.value).toBeNull();

    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(403, 'Access denied'));
    vi.mocked(api.post).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await coldLoad(VID, UID)).toEqual({ ok: false, kind: 'unavailable' });
    expect(currentCourse.value).toBeNull();
  });

  it('disabled and unavailable kinds from the exact 403 details', async () => {
    const cases: [unknown, string][] = [
      [new ApiError(403, 'This version is disabled'), 'disabled'],
      [new ApiError(403, 'Access denied'), 'unavailable'],
      [new ApiError(404, 'Version not found'), 'unavailable'],
      [new ApiError(422, 'Validation error'), 'unavailable'],
      [new ApiError(500, 'Internal Server Error'), 'retry'],
      [new TypeError('Failed to fetch'), 'retry'],
    ];
    for (const [err, kind] of cases) {
      vi.mocked(api.get).mockRejectedValueOnce(err);
      expect(await coldLoad(VID, UID)).toEqual({ ok: false, kind });
    }
    expect(currentCourse.value).toBeNull();
    expect(previewMeta.value).toBeNull();
  });

  it('saved entries take the current attempt limit', async () => {
    save({ '11': entry({ max_attempts: 3 }), '13': entry({ max_attempts: 3, attempt_count: 3 }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect([items()['11']!.max_attempts, items()['13']!.max_attempts]).toEqual([2, 2]);
  });

  it('a version disabled during the re-check reads as disabled', async () => {
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1001], '102': '1' } }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    vi.mocked(api.post).mockRejectedValueOnce(new ApiError(403, 'This version is disabled'));
    expect(await coldLoad(VID, UID)).toEqual({ ok: false, kind: 'disabled' });
    expect(currentCourse.value).toBeNull();
  });

  it('overlapping cold loads share one load, and an overtaken one never fills the store', async () => {
    const first = deferred<unknown>();
    vi.mocked(api.get).mockReturnValueOnce(first.promise as Promise<never>);
    const a = coldLoad(VID, UID);
    const again = coldLoad(VID, UID);
    expect(api.get).toHaveBeenCalledTimes(1);

    storage.setItem(previewKey(2, VID), JSON.stringify({ '11': entry({ time_spent: 8 }) }));
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, 2)).toEqual({ ok: true });
    expect(previewMeta.value?.userId).toBe(2);
    first.resolve(content());
    expect(await a).toEqual({ ok: true });
    expect(await again).toEqual({ ok: true });
    expect(previewMeta.value?.userId).toBe(2);
    expect(items()).toEqual({ '11': entry({ time_spent: 8 }) });
  });

  it('an overtaken load that fails answers with the newest load', async () => {
    const first = deferred<unknown>();
    vi.mocked(api.get).mockReturnValueOnce(first.promise as Promise<never>);
    const a = coldLoad(VID, UID);
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, 2)).toEqual({ ok: true });
    first.reject(new ApiError(401, 'Not authenticated'));
    expect(await a).toEqual({ ok: true });
    expect(previewMeta.value?.userId).toBe(2);
  });

  it('a throwing storage means a fresh start', async () => {
    useStorage(throwingStorage());
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
  });

  it('reads only the signed-in user\'s saved state', async () => {
    storage.setItem(previewKey(2, VID), JSON.stringify({ '11': entry({ time_spent: 9 }) }));
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
  });
});

describe('preview cold load: drag and drop', () => {
  it('a saved board answer that still fits is checked again', async () => {
    const answers = { '105': { [IA]: Z1 } };
    save({ '14': entry({ attempt_count: 1, last_answers: answers }) });
    vi.mocked(api.get).mockResolvedValueOnce(dndContent());
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 14, score_correct: 1, score_total: 1 });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(vi.mocked(api.post).mock.calls).toEqual([['/api/preview/items/14/check', { answers }]]);
    expect(items()['14']).toMatchObject({ last_answers: answers, last_score: { correct: 1, total: 1 } });
  });

  it('a saved board answer naming a gone zone or item clears the quiz', async () => {
    const cases: Record<string, string>[] = [{ [IA]: 'zgone0000' }, { izzzzzzzz: Z1 }];
    for (const ans of cases) {
      vi.mocked(api.post).mockReset();
      save({ '14': entry({ attempt_count: 1, last_answers: { '105': ans } }), '11': entry({ time_spent: 2 }) });
      vi.mocked(api.get).mockResolvedValueOnce(dndContent());
      expect(await coldLoad(VID, UID)).toEqual({ ok: true });
      expect(items()).toEqual({ '11': entry({ time_spent: 2 }) });
      expect(api.post).not.toHaveBeenCalled();
    }
  });

  it('a list saved for a board clears the quiz', async () => {
    for (const ans of [[1], [], null, 'x', '', 7, { [IA]: 5 }]) {
      vi.mocked(api.post).mockReset();
      save({ '14': entry({ attempt_count: 1, last_answers: { '105': ans } as never }) });
      vi.mocked(api.get).mockResolvedValueOnce(dndContent());
      expect(await coldLoad(VID, UID)).toEqual({ ok: true });
      expect(items()).toEqual({});
      expect(api.post).not.toHaveBeenCalled();
    }
  });

  it('two items saved in one zone of a board that now takes one per zone clears the quiz', async () => {
    const c = dndContent();
    const quiz = c.blocks[0]!.sequences[0]!.items[3]!;
    if (quiz.type !== 'quiz' || quiz.questions[0]!.type !== 'drag_and_drop') throw new Error('fixture');
    quiz.questions[0]!.board.one_per_zone = true;
    save({ '14': entry({ attempt_count: 1, last_answers: { '105': { [IA]: Z1, [IB]: Z1 } } }) });
    vi.mocked(api.get).mockResolvedValueOnce(c);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
    expect(api.post).not.toHaveBeenCalled();
  });

  it('a numeric or text answer saved as an object clears the quiz', async () => {
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1002], '102': { a: 'b' } } }) });
    vi.mocked(api.get).mockResolvedValueOnce(content());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
    expect(api.post).not.toHaveBeenCalled();
  });

  it('a text answer is kept when it is a string and clears the quiz when it is not', async () => {
    const textContent = () => {
      const c = content();
      const quiz = c.blocks[0]!.sequences[0]!.items[1]!;
      if (quiz.type !== 'quiz') throw new Error('fixture');
      quiz.questions[1]!.type = 'text_answer';
      return c;
    };
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1002], '102': 'four' } }) });
    vi.mocked(api.get).mockResolvedValueOnce(textContent());
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2 });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(items()['12']).toMatchObject({ last_answers: { '101': [1002], '102': 'four' } });

    vi.mocked(api.post).mockReset();
    save({ '12': entry({ attempt_count: 1, last_answers: { '101': [1002], '102': { a: 'b' } } }) });
    vi.mocked(api.get).mockResolvedValueOnce(textContent());
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()).toEqual({});
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('preview cold load: attempt limits and running checks', () => {
  const A = { '101': [1001], '102': '4' };
  const B = { '101': [1002], '102': '4' };
  const limit = (n: number) => { const c = content(); c.version.max_quiz_attempts = n; return c; };
  // The open preview before the reload: its snapshot is live and saved.
  function open(items: Record<string, ItemStateEntry>, max: number): void {
    currentCourse.value = snapshot(items, limit(max));
    previewMeta.value = { versionId: VID, userId: UID, label: 'L' };
    save(items);
  }
  const posts = () => vi.mocked(api.post).mock.calls.length;
  // A load runs only while no preview is open: after signing out and in again.
  const signOutAndBack = () => { currentCourse.value = null; };

  it('used-up quiz stays used up when the limit grows', async () => {
    save({ '13': entry({ attempt_count: 3, max_attempts: 3 }) });
    vi.mocked(api.get).mockResolvedValueOnce(limit(5));
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['13']).toMatchObject({ attempt_count: 5, max_attempts: 5 });
  });

  it('used-up quiz stays used up when the limit shrinks', async () => {
    save({ '13': entry({ attempt_count: 3, max_attempts: 3 }) });
    vi.mocked(api.get).mockResolvedValueOnce(limit(2));
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['13']).toMatchObject({ attempt_count: 2, max_attempts: 2 });
  });

  it('open quiz is clamped when the limit shrinks', async () => {
    save({ '13': entry({ attempt_count: 4, max_attempts: 5 }), '12': entry({ attempt_count: 1, max_attempts: 5 }) });
    vi.mocked(api.get).mockResolvedValueOnce(limit(2));
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['13']).toMatchObject({ attempt_count: 2, max_attempts: 2 });
    expect(items()['12']).toMatchObject({ attempt_count: 1, max_attempts: 2 });
  });

  it('reload drops the draft of a quiz the new limit used up', async () => {
    session.user = { id: UID, email: 'a@x.test', full_name: null, is_superuser: true, is_disabled: false, photo: null,
      has_course_admin: true, has_main_admin: true, has_run_teacher: false };
    try {
      save({ '13': entry({ attempt_count: 2, max_attempts: 5 }), '12': entry({ attempt_count: 1, max_attempts: 5 }) });
      setDraft(draftKey(null, 13), { '103': [1031] });
      setDraft(draftKey(null, 12), { '101': [1002] });
      // A send of quiz 13 still on its way holds its draft.
      const held = takeDraft(draftKey(null, 13));
      vi.mocked(api.get).mockResolvedValueOnce(limit(2));
      expect(await coldLoad(VID, UID)).toEqual({ ok: true });
      restoreDraft(draftKey(null, 13), held);
      expect(getDraft(draftKey(null, 13))).toBeUndefined();
      expect(getDraft(draftKey(null, 12))).toEqual({ '101': [1002] });
    } finally {
      session.user = null;
    }
  });

  it('reload recheck never overwrites a newer submit', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    const recheck = deferred<unknown>();
    vi.mocked(api.get).mockResolvedValueOnce(limit(3));
    vi.mocked(api.post).mockReturnValueOnce(recheck.promise as Promise<never>);
    const loading = coldLoad(VID, UID);
    await vi.waitFor(() => expect(posts()).toBe(2));
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: { '101': 'correct', '102': 'correct' } });
    await sent;
    // The kept attempt is graded again after the install.
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2, marks: { '101': 'correct', '102': 'correct' } });
    recheck.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    expect(await loading).toEqual({ ok: true });
    await vi.waitFor(() => expect(posts()).toBe(3));
    expect(vi.mocked(api.post).mock.calls[2]).toEqual(['/api/preview/items/12/check', { answers: B }]);
    expect(items()['12']).toMatchObject({
      attempt_count: 2, last_answers: B, last_score: { correct: 2, total: 2 }, last_marks: { '101': 'correct', '102': 'correct' },
    });
  });

  it("reload snapshot keeps another quiz's new submit", async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(13, { '103': [1031] }, null, 0);
    signOutAndBack();
    const recheck = deferred<unknown>();
    vi.mocked(api.get).mockResolvedValueOnce(limit(3));
    vi.mocked(api.post).mockReturnValueOnce(recheck.promise as Promise<never>);
    const loading = coldLoad(VID, UID);
    await vi.waitFor(() => expect(posts()).toBe(2));
    check.resolve({ item_id: 13, score_correct: 1, score_total: 1, marks: { '103': 'correct' } });
    await sent;
    recheck.resolve({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await loading).toEqual({ ok: true });
    expect(items()['13']).toMatchObject({ attempt_count: 1, last_answers: { '103': [1031] }, last_marks: { '103': 'correct' } });
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_answers: A });
  });

  it('late check after the limit shrinks is dropped', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    vi.mocked(api.post).mockResolvedValue({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['12']).toMatchObject({ attempt_count: 1, max_attempts: 1, last_answers: A });
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    const e = await sent.then(() => null, (err: unknown) => err as ApiError);
    expect([e?.status, e?.errorCode]).toEqual([409, 'quiz_changed']);
    await vi.waitFor(() => expect(posts()).toBe(3));
    await vi.waitFor(() => expect(items()['12']!.last_marks).toEqual({}));
    expect(items()['12']).toMatchObject({ attempt_count: 1, max_attempts: 1, last_answers: A });
  });

  it('regrade lands after a dropped check', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 }, last_marks: { '101': 'correct', '102': 'incorrect' } }) }, 3);
    const check = deferred<unknown>();
    const regrade = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    // The reload's own check lands while the student's check still runs, so it is dropped.
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    vi.mocked(api.post).mockReturnValueOnce(regrade.promise as Promise<never>);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_score: { correct: 1, total: 2 } });
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent.catch(() => null);
    await vi.waitFor(() => expect(posts()).toBe(3));
    expect(vi.mocked(api.post).mock.calls[2]).toEqual(['/api/preview/items/12/check', { answers: A }]);
    const q = (id: number, type: string, correct: number[]) => ({
      id, type, text_html: '', explanation_html: null, correct_option_ids: correct, correct_numeric: null, correct_text: null, student_answer: null,
    });
    vi.mocked(api.get).mockResolvedValueOnce({ item_id: 12, questions: [q(101, 'single_choice', [1002]), q(102, 'numeric_answer', [])] });
    const shown = await createPreviewSource(VID).reveal(12);
    expect(shown.marks).toEqual({ '101': 'correct', '102': 'incorrect' });
    expect([shown.score_correct, shown.score_total]).toEqual([1, 2]);
    regrade.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    await vi.waitFor(() => expect(items()['12']!.last_score).toEqual({ correct: 0, total: 2 }));
    expect(items()['12']).toMatchObject({ attempt_count: 1, max_attempts: 1, last_marks: { '101': 'incorrect', '102': 'incorrect' } });
    expect(shown.marks).toEqual({ '101': 'incorrect', '102': 'incorrect' });
    expect([shown.score_correct, shown.score_total]).toEqual([0, 2]);
  });

  it('a check that lands during a load past the new limit is not kept', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    const recheck = deferred<unknown>();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    vi.mocked(api.post).mockReturnValueOnce(recheck.promise as Promise<never>);
    const loading = coldLoad(VID, UID);
    await vi.waitFor(() => expect(posts()).toBe(2));
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent;
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    recheck.resolve({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await loading).toEqual({ ok: true });
    await vi.waitFor(() => expect(posts()).toBe(3));
    await vi.waitFor(() => expect(items()['12']!.last_marks).toEqual({}));
    expect(items()['12']).toMatchObject({ attempt_count: 1, max_attempts: 1, last_answers: A });
  });

  it('the regrade waits for the load to finish', async () => {
    open({
      '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }),
      '13': entry({ attempt_count: 1, max_attempts: 3, last_answers: { '103': [1031] } }),
    }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    const slow = deferred<unknown>();
    vi.mocked(api.get).mockResolvedValueOnce(limit(3));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 0, score_total: 2, marks: {} });
    vi.mocked(api.post).mockReturnValueOnce(slow.promise as Promise<never>);
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    const loading = coldLoad(VID, UID);
    await vi.waitFor(() => expect(posts()).toBe(3));
    // The student's check fails before the load installs.
    check.reject(new TypeError('Failed to fetch'));
    await sent.catch(() => null);
    slow.resolve({ item_id: 13, score_correct: 1, score_total: 1, marks: { '103': 'correct' } });
    expect(await loading).toEqual({ ok: true });
    await vi.waitFor(() => expect(items()['12']!.last_score).toEqual({ correct: 0, total: 2 }));
    expect(items()['12']!.last_marks).toEqual({ '101': 'incorrect', '102': 'incorrect' });
  });

  it('an older regrade never overwrites a newer load', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    const old = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    vi.mocked(api.post).mockReturnValueOnce(old.promise as Promise<never>);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent.catch(() => null);
    await vi.waitFor(() => expect(posts()).toBe(3));
    // Signed out and in again: the newer load grades the same answers.
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: { '101': 'correct', '102': 'incorrect' } });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    old.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(items()['12']).toMatchObject({ last_score: { correct: 1, total: 2 }, last_marks: { '101': 'correct', '102': 'incorrect' } });
  });

  it("a regrade never runs for another admin's preview", async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    // Another admin opens the same version before the check settles.
    currentCourse.value = snapshot({}, limit(1));
    previewMeta.value = { versionId: VID, userId: 2, label: 'L' };
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent.catch(() => null);
    await new Promise((r) => setTimeout(r, 0));
    expect(posts()).toBe(2);
  });

  it('a regrade gives way to a newer attempt', async () => {
    const C = { '101': [1001], '102': '7' };
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    const regrade = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(3));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    vi.mocked(api.post).mockReturnValueOnce(regrade.promise as Promise<never>);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent;
    await vi.waitFor(() => expect(posts()).toBe(3));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: { '101': 'correct', '102': 'incorrect' } });
    await createPreviewSource(VID).submit(12, C, null, 2);
    regrade.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(items()['12']).toMatchObject({ attempt_count: 3, last_answers: C, last_score: { correct: 1, total: 2 } });
  });

  // q101 without option 1001: answers naming it no longer fit.
  const without1001 = (n: number) => {
    const c = limit(n);
    const quiz = c.blocks[0]!.sequences[0]!.items[1] as unknown as { questions: { options: { id: number }[] }[] };
    quiz.questions[0]!.options = quiz.questions[0]!.options.filter((o) => o.id !== 1001);
    return c;
  };

  it('a lower limit regrades the kept attempt', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    const recheck = deferred<unknown>();
    vi.mocked(api.get).mockResolvedValueOnce(limit(1));
    vi.mocked(api.post).mockReturnValueOnce(recheck.promise as Promise<never>);
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    const loading = coldLoad(VID, UID);
    await vi.waitFor(() => expect(posts()).toBe(2));
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent;
    recheck.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    expect(await loading).toEqual({ ok: true });
    await vi.waitFor(() => expect(items()['12']!.last_score).toEqual({ correct: 0, total: 2 }));
    expect(items()['12']).toMatchObject({ attempt_count: 1, max_attempts: 1, last_answers: A, last_marks: { '101': 'incorrect', '102': 'incorrect' } });
  });

  it('a late attempt whose answers no longer fit is not kept', async () => {
    const fits = { '101': [1002], '102': '4' };
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: fits, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, A, null, 1);
    signOutAndBack();
    const recheck = deferred<unknown>();
    vi.mocked(api.get).mockResolvedValueOnce(without1001(3));
    vi.mocked(api.post).mockReturnValueOnce(recheck.promise as Promise<never>);
    vi.mocked(api.post).mockResolvedValue({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    const loading = coldLoad(VID, UID);
    await vi.waitFor(() => expect(posts()).toBe(2));
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    await sent;
    recheck.resolve({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await loading).toEqual({ ok: true });
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_answers: fits });
  });

  it('a reply whose answers no longer fit the loaded quiz is dropped', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: B, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, A, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(without1001(3));
    vi.mocked(api.post).mockResolvedValue({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    const e = await sent.then(() => null, (err: unknown) => err as ApiError);
    expect(e?.errorCode).toBe('quiz_changed');
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_answers: B });
  });

  it('a reply for a changed question set is dropped', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: B, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, A, null, 1);
    signOutAndBack();
    // The author deleted question 102 meanwhile.
    const c = limit(3);
    const quiz = c.blocks[0]!.sequences[0]!.items[1] as unknown as { questions: { id: number }[] };
    quiz.questions = quiz.questions.filter((q) => q.id !== 102);
    vi.mocked(api.get).mockResolvedValueOnce(c);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(items()['12']).toBeUndefined();
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    const e = await sent.then(() => null, (err: unknown) => err as ApiError);
    expect(e?.errorCode).toBe('quiz_changed');
    expect(items()['12']).toBeUndefined();
  });

  it('a first attempt for a changed question set is dropped', async () => {
    open({}, 3);
    const check = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, A, null, 0);
    signOutAndBack();
    const c = limit(3);
    const quiz = c.blocks[0]!.sequences[0]!.items[1] as unknown as { questions: { id: number }[] };
    quiz.questions = quiz.questions.filter((q) => q.id !== 102);
    vi.mocked(api.get).mockResolvedValueOnce(c);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    check.resolve({ item_id: 12, score_correct: 2, score_total: 2, marks: {} });
    const e = await sent.then(() => null, (err: unknown) => err as ApiError);
    expect(e?.errorCode).toBe('quiz_changed');
    expect(items()['12']).toBeUndefined();
  });

  it("an overtaken load never sends its admin's answers", async () => {
    save({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A }) });
    const slow = deferred<unknown>();
    vi.mocked(api.get).mockReturnValueOnce(slow.promise as Promise<never>);
    const first = coldLoad(VID, UID);
    vi.mocked(api.get).mockResolvedValueOnce(limit(3));
    expect(await coldLoad(VID, 2)).toEqual({ ok: true });
    slow.resolve(limit(3));
    await first;
    expect(api.post).not.toHaveBeenCalled();
    expect(previewMeta.value?.userId).toBe(2);
  });

  it('a regrade waits out a second failed check', async () => {
    open({ '12': entry({ attempt_count: 1, max_attempts: 3, last_answers: A, last_score: { correct: 1, total: 2 } }) }, 3);
    const check = deferred<unknown>();
    const regrade = deferred<unknown>();
    const again = deferred<unknown>();
    vi.mocked(api.post).mockReturnValueOnce(check.promise as Promise<never>);
    const sent = createPreviewSource(VID).submit(12, B, null, 1);
    signOutAndBack();
    vi.mocked(api.get).mockResolvedValueOnce(limit(3));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 1, score_total: 2, marks: {} });
    vi.mocked(api.post).mockReturnValueOnce(regrade.promise as Promise<never>);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    check.reject(new TypeError('Failed to fetch'));
    await sent.catch(() => null);
    await vi.waitFor(() => expect(posts()).toBe(3));
    vi.mocked(api.post).mockReturnValueOnce(again.promise as Promise<never>);
    const second = createPreviewSource(VID).submit(12, B, null, 1);
    regrade.resolve({ item_id: 12, score_correct: 0, score_total: 2, marks: {} });
    await new Promise((r) => setTimeout(r, 0));
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 0, score_total: 2, marks: { '101': 'incorrect', '102': 'incorrect' } });
    again.reject(new TypeError('Failed to fetch'));
    await second.catch(() => null);
    await vi.waitFor(() => expect(items()['12']!.last_score).toEqual({ correct: 0, total: 2 }));
    expect(items()['12']).toMatchObject({ attempt_count: 1, last_answers: A, last_marks: { '101': 'incorrect', '102': 'incorrect' } });
  });
});
