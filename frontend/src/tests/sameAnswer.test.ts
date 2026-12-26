import { describe, it, expect } from 'vitest';
import { sameAnswer, sameAnswers, shownMarks } from '../lib/quiz/sameAnswer';

describe('sameAnswer: the server rule', () => {
  it('compares choice picks as sets, text exactly and boards by placement', () => {
    expect(sameAnswer([3, 1], [1, 3])).toBe(true);
    expect(sameAnswer([1, 1], [1])).toBe(false);
    expect(sameAnswer([10, 2], [2, 10])).toBe(true);          // numeric, not text, order
    expect(sameAnswer('3.0', '3')).toBe(false);
    expect(sameAnswer(' 3', '3')).toBe(false);
    expect(sameAnswer({ a: 'z1', b: 'z2' }, { b: 'z2', a: 'z1' })).toBe(true);
    expect(sameAnswer({ a: 'z1' }, { a: 'z1', b: 'z2' })).toBe(false);
    expect(sameAnswer('1', [1])).toBe(false);
    expect(sameAnswer(undefined, '')).toBe(false);
    expect(sameAnswer(undefined, undefined)).toBe(true);
  });

  it('odd old values compare like the server, without throwing', () => {
    const odd = (v: unknown) => v as string;
    expect(sameAnswer(odd(null), odd(null))).toBe(true);
    expect(sameAnswer(odd(null), { a: 'z' })).toBe(false);
    expect(sameAnswer(odd(1), odd(2))).toBe(false);
    expect(sameAnswer(odd(1), odd(1))).toBe(true);
    const mixed = (v: unknown[]) => v as number[];
    expect(sameAnswer(mixed([2, '1']), mixed(['1', 2]))).toBe(false);      // not sortable: compared as sent
    expect(sameAnswer(mixed([2, '1']), mixed([2, '1']))).toBe(true);
  });

  it('sameAnswers needs every question equal', () => {
    expect(sameAnswers({ q1: [1], q2: '2' }, { q2: '2', q1: [1] })).toBe(true);
    expect(sameAnswers({ q1: [1], q2: '2' }, { q1: [1], q2: '3' })).toBe(false);
    expect(sameAnswers({ q1: [1] }, { q1: [1], q2: '' })).toBe(false);
  });

  it('old saved answers that are not a dict never match', () => {
    const legacy = (v: unknown) => v as Record<string, never>;
    expect(sameAnswers(legacy(null), {})).toBe(false);
    expect(sameAnswers(legacy([]), {})).toBe(false);
    expect(sameAnswers({}, legacy([]))).toBe(false);
    expect(shownMarks({ '0': 'correct' }, legacy([[1]]), { '0': [1] })).toEqual({});
  });
});

describe('shownMarks', () => {
  const saved = { q1: [1], q2: '2', q3: { a: 'z' } };
  const marks = { q1: 'correct', q2: 'incorrect', q3: 'partial' } as const;

  it('keeps a mark only while the answer equals the saved one', () => {
    expect(shownMarks(marks, saved, { q1: [1], q2: '5', q3: { a: 'z' } })).toEqual({ q1: 'correct', q3: 'partial' });
    expect(shownMarks(marks, saved, { ...saved })).toEqual(marks);
  });

  it('shows none without marks or saved answers', () => {
    expect(shownMarks(null, saved, saved)).toEqual({});
    expect(shownMarks(marks, null, saved)).toEqual({});
  });
});
