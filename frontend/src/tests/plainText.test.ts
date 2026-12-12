import { describe, it, expect } from 'vitest';
import { plainText } from '../lib/plainText';

describe('plainText', () => {
  it('reads entities as characters and drops tags', () => {
    expect(plainText('<p>a &amp; <b>b</b></p>')).toBe('a & b');
  });

  it('leaves out TeX annotations of formulas', () => {
    expect(plainText(
      '<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>',
    )).toBe('x');
  });

  it('folds whitespace runs and trims', () => {
    expect(plainText('<p> a \n  b </p>')).toBe('a b');
  });
});
