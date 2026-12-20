import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

import { api, ApiError } from '../lib/api';
import { currentCourse } from '../stores/currentCourse.svelte';
import { coldLoad } from '../lib/preview/coldLoad';
import { previewKey, previewMeta } from '../lib/preview/previewState.svelte';
import type { ItemStateEntry } from '../lib/types';
import { VID, UID, content, dndContent, entry, deferred, fakeStorage, throwingStorage, useStorage, Z1, IA, IB } from './previewFixture';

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
});

describe('preview cold load', () => {
  it('fills the snapshot with preview slug, empty run parts, course id 0', async () => {
    const c = content();
    vi.mocked(api.get).mockResolvedValueOnce(c);
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/preview/versions/5/content']]);
    expect(currentCourse.value).toEqual({
      key: 'preview:5', slug: 'preview:5', versionId: 5, runId: null, isActive: true, course: { id: 0, slug: 'alg', name: 'Algebra' },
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
    vi.mocked(api.post).mockResolvedValueOnce({ item_id: 12, score_correct: 2, score_total: 2 });
    expect(await coldLoad(VID, UID)).toEqual({ ok: true });
    expect(vi.mocked(api.post).mock.calls).toEqual([['/api/preview/items/12/check', { answers }]]);
    expect(items()['12']).toEqual(entry({ attempt_count: 1, last_answers: answers, last_score: { correct: 2, total: 2 } }));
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
