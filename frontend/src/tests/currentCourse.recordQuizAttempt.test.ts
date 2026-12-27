import { it, expect, afterEach, beforeEach, vi } from 'vitest';
import { __test__setSlots, currentCourse, clearCourse, recordQuizAttempt, recordQuizResult } from '../stores/currentCourse.svelte';
import { clearAllDrafts, draftKey, getDraft, getRetry, isParked, restoreDraft, setDraft, takeDraft } from '../stores/quizDrafts.svelte';
import { session } from '../stores/session.svelte';

function seed(): void {
  __test__setSlots({
    slug: 'algebra',
    versionId: 1, runId: null,
    course: { id: 1, slug: 'algebra', name: 'Linear Algebra' },
    version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: 3 },
    blocks: [],
    state: {
      version_id: 1, run_id: null,
      items: {
        '5': {
          is_covered: false, time_spent: 0, last_visited_at: null, attempt_count: 0,
          max_attempts: 3, last_score: null, last_answers: null, last_marks: null,
        },
      },
    },
    miniProjectsByBlockId: {}, teachers: [],
  });
}

beforeEach(() => {
  session.user = { id: 7, email: 'u@x.test', full_name: null, is_superuser: false, is_disabled: false,
    photo: null, has_course_admin: false, has_main_admin: false, has_run_teacher: false };
});
afterEach(() => { clearCourse(); clearAllDrafts(); session.user = null; });

it('recordQuizAttempt sets attempt_count, max_attempts, last_score, last_answers and is_covered (C13, D89, P118)', () => {
  seed();
  recordQuizAttempt({
    item_id: 5, attempt_count: 2, max_attempts: 3, score_correct: 1, score_total: 2, can_retry: true, marks: {},
  }, { '51': [511], '52': '4' });
  const e = currentCourse.value!.state.items['5']!;
  expect(e.attempt_count).toBe(2);
  expect(e.max_attempts).toBe(3);
  expect(e.last_score).toEqual({ correct: 1, total: 2 });
  expect(e.is_covered).toBe(true);
  expect(e.last_answers).toEqual({ '51': [511], '52': '4' });
});

// A page load straight onto a never-visited quiz (#item= in the address)
// records the visit before the course is loaded, so the store has no entry for
// it; the submit must create one, or a remount shows a stale count (Fable r3).
it('recordQuizAttempt creates the entry when the store does not hold the item', () => {
  seed();
  // The writes must go through the store's proxy, not the literal it wraps
  // (Svelte warns `assignment_value_stale` when they do not; Fable r4).
  const warn = vi.spyOn(console, 'warn');
  recordQuizAttempt({
    item_id: 9, attempt_count: 1, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: true, marks: {},
  }, { '91': [912] });
  const e = currentCourse.value!.state.items['9']!;
  expect(e.attempt_count).toBe(1);
  expect(e.max_attempts).toBe(3);
  expect(e.last_score).toEqual({ correct: 0, total: 1 });
  expect(e.is_covered).toBe(true);
  expect(e.last_answers).toEqual({ '91': [912] });
  expect(e.time_spent).toBe(0);
  expect(e.last_visited_at).not.toBeNull();
  expect(warn.mock.calls.flat().join(' ')).not.toContain('assignment_value_stale');
  warn.mockRestore();
});

it('recordQuizAttempt does nothing without a course snapshot', () => {
  recordQuizAttempt({
    item_id: 5, attempt_count: 1, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: true, marks: {},
  }, {});
  expect(currentCourse.value).toBeNull();
});

// VR-B (polish3 T1): two submits answered out of order must not write the
// older, lower attempt over the newer one, score and answers included.
it('recordQuizAttempt skips a write whose attempt count is lower than the stored one', () => {
  seed();
  recordQuizAttempt({
    item_id: 5, attempt_count: 2, max_attempts: 3, score_correct: 2, score_total: 2, can_retry: true, marks: {},
  }, { '51': [512] });
  recordQuizAttempt({
    item_id: 5, attempt_count: 1, max_attempts: 3, score_correct: 0, score_total: 2, can_retry: true, marks: {},
  }, { '51': [511] });
  const e = currentCourse.value!.state.items['5']!;
  expect(e.attempt_count).toBe(2);
  expect(e.last_score).toEqual({ correct: 2, total: 2 });
  expect(e.last_answers).toEqual({ '51': [512] });
});

// --- quiz marks -------------------------------------------------------------------

const KEY = draftKey(null, 5);
const finished = (count: number, marks = { '51': 'correct' as const }) => ({
  item_id: 5, attempt_count: count, max_attempts: 3, score_correct: 1, score_total: 2,
  last_answers: { '51': [511] }, marks,
});

it('a new attempt clears grade_changed', () => {
  seed();
  currentCourse.value!.state.items['5'] = { ...currentCourse.value!.state.items['5']!, grade_changed: true };
  recordQuizAttempt({ item_id: 5, attempt_count: 2, max_attempts: 3, score_correct: 1, score_total: 2, can_retry: true, marks: {} }, { '51': [511] });
  expect(currentCourse.value!.state.items['5']!.grade_changed).toBe(false);
});

it('a finish clears grade_changed', () => {
  seed();
  currentCourse.value!.state.items['5'] = { ...currentCourse.value!.state.items['5']!, grade_changed: true };
  recordQuizResult(finished(3));
  expect(currentCourse.value!.state.items['5']!.grade_changed).toBe(false);
});

it('recordQuizAttempt writes the marks', () => {
  seed();
  recordQuizAttempt({
    item_id: 5, attempt_count: 1, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: true,
    marks: { '51': 'incorrect' },
  }, { '51': [512] });
  expect(currentCourse.value!.state.items['5']!.last_marks).toEqual({ '51': 'incorrect' });
});

it('recordQuizResult writes the finished result and drops the draft', () => {
  seed();
  setDraft(KEY, { '51': [512] }, { base: 1, edited: ['51'] });
  recordQuizResult(finished(3));
  const e = currentCourse.value!.state.items['5']!;
  expect(e).toMatchObject({ attempt_count: 3, max_attempts: 3, last_score: { correct: 1, total: 2 },
    last_answers: { '51': [511] }, last_marks: { '51': 'correct' }, is_covered: true });
  expect(getDraft(KEY)).toBeUndefined();
});

it('recordQuizResult with a lower count than stored is ignored', () => {
  seed();
  currentCourse.value!.state.items['5']!.attempt_count = 3;
  currentCourse.value!.state.items['5']!.last_answers = { '51': [999] };
  recordQuizResult(finished(2));
  expect(currentCourse.value!.state.items['5']!.last_answers).toEqual({ '51': [999] });
});

it('recordQuizAttempt on the last attempt drops the draft', () => {
  seed();
  setDraft(KEY, { '51': [512] });
  recordQuizAttempt({
    item_id: 5, attempt_count: 3, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: false, marks: {},
  }, { '51': [511] });
  expect(getDraft(KEY)).toBeUndefined();
});

it('the draft of the course run is the one that follows the attempt', () => {
  seed();
  currentCourse.value!.runId = 9;
  setDraft(draftKey(9, 5), { '51': [512] });
  setDraft(KEY, { '51': [513] });
  recordQuizAttempt({
    item_id: 5, attempt_count: 3, max_attempts: 3, score_correct: 0, score_total: 1, can_retry: false, marks: {},
  }, { '51': [511] });
  expect(getDraft(draftKey(9, 5))).toBeUndefined();
  expect(getDraft(KEY)).toEqual({ '51': [513] });
});

it('recordQuizAttempt rebases a parked draft of that quiz', () => {
  seed();
  setDraft(KEY, { '51': [512], '52': 'old' }, { base: 1, edited: ['51'] });
  restoreDraft(KEY, takeDraft(KEY), { parked: true });
  recordQuizAttempt({
    item_id: 5, attempt_count: 2, max_attempts: 3, score_correct: 0, score_total: 2, can_retry: true, marks: {},
  }, { '51': [511], '52': 'new' });
  expect(getDraft(KEY)).toEqual({ '51': [512], '52': 'new' });
  expect(getRetry(KEY)).toEqual({ base: 2, edited: ['51'] });
  expect(isParked(KEY)).toBe(true);
});
