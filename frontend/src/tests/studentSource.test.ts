import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});
vi.mock('../stores/currentCourse.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/currentCourse.svelte')>();
  return { ...actual, loadCourse: vi.fn() };
});

import { api } from '../lib/api';
import { loadCourse } from '../stores/currentCourse.svelte';
import {
  defaultSource,
  studentSource,
  registerStudentSource,
  __resetStudentSourceForTests,
  type StudentSource,
} from '../lib/studentSource';
import { session } from '../stores/session.svelte';
import type { User } from '../lib/types';
import { createCoverageTracker } from '../lib/coverage.svelte';

beforeEach(() => {
  session.user = null;
  __resetStudentSourceForTests();
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(loadCourse).mockReset();
});

describe('studentSource', () => {
  it("defaults call today's endpoints with today's arguments", async () => {
    const s = studentSource();
    expect(s).toBe(defaultSource);
    session.user = { id: 7 } as User;

    const loaded = Promise.resolve();
    vi.mocked(loadCourse).mockReturnValueOnce(loaded);
    const p = s.load('algebra');
    // Called synchronously, like the pages call loadCourse today.
    expect(vi.mocked(loadCourse).mock.calls).toEqual([['algebra']]);
    await p;

    vi.mocked(api.post).mockResolvedValueOnce(undefined);
    await s.track(7, { time_spent: 5 }, 31);
    expect(vi.mocked(api.post).mock.calls).toEqual([['/api/items/7/track', { time_spent: 5, run_id: 31, user_id: 7 }]]);

    const submitted = { item_id: 9, attempt_count: 1, max_attempts: 3, score_correct: 1, score_total: 2, can_retry: true };
    vi.mocked(api.post).mockResolvedValueOnce(submitted);
    expect(await s.submit(9, { '1': [2], '3': '4' }, null)).toBe(submitted);
    expect(vi.mocked(api.post).mock.calls[1]).toEqual(['/api/items/9/submit', { answers: { '1': [2], '3': '4' }, run_id: null, user_id: 7 }]);

    const revealed = { item_id: 9, attempt_count: 1, score_correct: 1, score_total: 2, questions: [] };
    vi.mocked(api.get).mockResolvedValueOnce(revealed);
    expect(await s.reveal(9)).toBe(revealed);
    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/items/9/reveal?user_id=7']]);

    expect(s.courseBase('algebra')).toBe('/courses/algebra');
    expect(s.showBackToCourses).toBe(true);
  });

  it('a save after the sign-out is not sent', async () => {
    await expect(defaultSource.track(7, { time_spent: 5 }, 31)).rejects.toThrow('Nobody is signed in');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('a registered source answers instead', async () => {
    const other: StudentSource = {
      load: vi.fn(async () => {}),
      track: vi.fn(async () => {}),
      submit: vi.fn(),
      reveal: vi.fn(),
      courseBase: (slug: string) => `/preview/x/${slug}`,
      showBackToCourses: false,
    };
    registerStudentSource(other);
    expect(studentSource()).toBe(other);
    await studentSource().load('algebra');
    expect(other.load).toHaveBeenCalledWith('algebra');
    expect(loadCourse).not.toHaveBeenCalled();
    expect(studentSource().courseBase('algebra')).toBe('/preview/x/algebra');

    __resetStudentSourceForTests();
    expect(studentSource()).toBe(defaultSource);
  });

  it('the coverage tracker posts through the source asked at send time', async () => {
    const t = createCoverageTracker(42, { now: () => 0, runId: 31 });
    const other: StudentSource = { ...defaultSource, track: vi.fn(async () => {}) };
    registerStudentSource(other);
    await t.markCovered();
    expect(other.track).toHaveBeenCalledWith(42, expect.objectContaining({ is_covered: true }), 31);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('registering twice throws', () => {
    registerStudentSource({ ...defaultSource });
    expect(() => registerStudentSource({ ...defaultSource })).toThrow();
  });
});
