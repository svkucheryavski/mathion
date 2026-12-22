import { describe, it, expect, vi } from 'vitest';
import {
  TYPE_LABEL, typeLabel, answerHint, formatNumber, decimalsText, toleranceText, cutName, questionHints, sameNumber,
} from './quizFormat';
import type { AuthoringOption } from './quizAuthoring';

const opt = (id: number, is_correct: boolean): AuthoringOption =>
  ({ id, question_id: 1, text: `A${id}`, text_html: `A${id}`, is_correct, order: id });

describe('quizFormat', () => {
  it('chip labels (and the picker) use the five sans names', () => {
    expect(Object.values(TYPE_LABEL)).toEqual(['Single choice', 'Multiple choice', 'Number', 'Text', 'Drag and drop']);
  });

  it('formatNumber never uses exponent notation', () => {
    expect(formatNumber(1e-7)).toBe('0.0000001');
    expect(formatNumber(5)).toBe('5');
    expect(formatNumber(1234567890.12345)).toBe('1234567890.12345');
    expect(formatNumber(-0.25)).toBe('-0.25');
    expect(formatNumber(-0)).toBe('0');
  });

  it('decimals read "1 decimal" and "N decimals"', () => {
    expect(decimalsText(0)).toBe('0 decimals');
    expect(decimalsText(1)).toBe('1 decimal');
    expect(decimalsText(2)).toBe('2 decimals');
  });

  it('the tolerance prints with decimals + 1 places, never as 5e-7', () => {
    expect(toleranceText(0)).toBe('± 0.5');
    expect(toleranceText(2)).toBe('± 0.005');
    expect(toleranceText(6)).toBe('± 0.0000005');
    expect(toleranceText(10)).toBe('± 0.00000000005');
  });

  it('cutName keeps 40 characters and adds an ellipsis', () => {
    expect(cutName('x'.repeat(40))).toBe('x'.repeat(40));
    expect(cutName('y'.repeat(41))).toBe(`${'y'.repeat(40)}…`);
    expect(cutName('  padded  ')).toBe('padded');
  });

  it('cutName leaves no space before the ellipsis', () => {
    expect(cutName(`${'x'.repeat(39)} tail`)).toBe(`${'x'.repeat(39)}…`);
  });

  it('cutName cuts by characters as people see them: emoji, joined emoji and accents stay whole', () => {
    expect(cutName('🙂'.repeat(45))).toBe(`${'🙂'.repeat(40)}…`);
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    expect(cutName(family.repeat(45))).toBe(`${family.repeat(40)}…`);
    const e = 'e\u0301';
    expect(cutName(e.repeat(45))).toBe(`${e.repeat(40)}…`);
  });

  it('cutName without Intl.Segmenter (Firefox before 125) still works, by code point', async () => {
    // Only Segmenter goes: the module also formats numbers with Intl.
    vi.stubGlobal('Intl', new Proxy(Intl, { get: (t, k) => (k === 'Segmenter' ? undefined : Reflect.get(t, k)) }));
    vi.resetModules();
    try {
      const lib = await import('./quizFormat');
      expect(lib.cutName('🙂'.repeat(45))).toBe(`${'🙂'.repeat(40)}…`);
      // The fallback counts code points: a joined emoji counts as five.
      const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
      expect(lib.cutName(family.repeat(10))).toBe(`${family.repeat(8)}…`);
      expect(lib.cutName('Paris')).toBe('Paris');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('hints wait for the answers to load', () => {
    expect(questionHints('single_choice', null, null)).toEqual([]);
  });

  it('hints for choice questions', () => {
    expect(questionHints('single_choice', [], null)).toEqual(['No answers yet']);
    expect(questionHints('single_choice', [opt(1, true)], null)).toEqual(['Add at least 2 answers']);
    expect(questionHints('multiple_choice', [opt(1, false), opt(2, false)], null)).toEqual(['No correct answer']);
    expect(questionHints('single_choice', [opt(1, true), opt(2, true)], null)).toEqual(['More than one correct']);
    expect(questionHints('multiple_choice', [opt(1, true), opt(2, true)], null)).toEqual([]);
  });

  it('hints for Number and Text', () => {
    expect(questionHints('numeric_answer', null, null)).toEqual(['Decimals not set']);
    expect(questionHints('numeric_answer', null, 2)).toEqual([]);
    expect(questionHints('text_answer', null, null)).toEqual([]);
  });

  it('sameNumber compares canonical forms', () => {
    expect(sameNumber('5.0', 5)).toBe(true);
    expect(sameNumber('5.1', 5)).toBe(false);
    expect(sameNumber('0.0000001', 1e-7)).toBe(true);
    expect(sameNumber('', null)).toBe(true);
    expect(sameNumber('4', null)).toBe(false);
    expect(sameNumber('abc', 5)).toBe(false);
  });
});

describe('text kinds', () => {
  const text = (text_kind: 'plain' | 'math' | 'chem') => ({ type: 'text_answer' as const, text_kind });
  it('labels each kind of text answer', () => {
    expect([typeLabel(text('plain')), typeLabel(text('math')), typeLabel(text('chem'))])
      .toEqual(['Text', 'Text · maths formula', 'Text · chemical formula']);
    expect(typeLabel({ type: 'numeric_answer' })).toBe('Number');
  });
  it('gives each kind its own answer hint', () => {
    expect(answerHint('plain', null)).toBe('Case-insensitive, trimmed match.');
    expect(answerHint('math', null)).toBe('Checked at 20 random points, within 0.001%.');
    expect(answerHint('math', { variables: [], samples: 5, tolerance: '0.1', case_sensitive: true }))
      .toBe('Checked at 5 random points, within 0.1. Capital letters count.');
    expect(answerHint('chem', null)).toBe('Exact match: capital letters count, spaces do not.');
  });
});
