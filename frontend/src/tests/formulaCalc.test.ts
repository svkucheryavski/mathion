import { describe, expect, it } from 'vitest';
import { namesIn, parseFormula, prefix } from '../lib/formula/calc';

type Case = { input: string; names: string[]; case_sensitive: boolean; prefix?: string; error?: string };
const fs = () => process.getBuiltinModule('node:fs');
const CASES: Case[] = JSON.parse(fs().readFileSync('../backend/tests/fixtures/formula/cases.json', 'utf8'));

describe('the shared calculator cases', () => {
  it('has the cases', () => expect(CASES.length).toBeGreaterThan(70));
  for (const c of CASES) {
    it(JSON.stringify(c.input.slice(0, 40)), () => {
      const got = parseFormula(c.input, c.names, c.case_sensitive);
      if (c.error) {
        expect(got.ok ? 'read' : got.kind).toBe(c.error);
        if (!got.ok) expect(got.message).toBeTruthy();
      } else {
        expect(got.ok ? prefix(got.node) : `${got.kind}: ${got.message}`).toBe(c.prefix);
      }
    });
  }
});

describe('namesIn', () => {
  it('lists the variables a formula uses', () => {
    expect(namesIn('x^2+y*pi', false)).toEqual(['x', 'y']);
    expect(namesIn('X+x', false)).toEqual(['x']);
    expect(namesIn('X+x', true)).toEqual(['X', 'x']);
    expect(namesIn('sin(t)+e', false)).toEqual(['t']);
    expect(namesIn('2x', false)).toBeNull();
  });
});

describe('depth', () => {
  it('counts signs, brackets and powers', () => {
    for (const text of ['-('.repeat(51) + 'x' + ')'.repeat(51), 'x' + '^x'.repeat(101), '('.repeat(101) + 'x' + ')'.repeat(101)]) {
      const got = parseFormula(text, ['x'], false);
      expect(got.ok ? 'read' : got.kind).toBe('too_deep');
    }
    expect(parseFormula('sin('.repeat(95) + 'x' + ')'.repeat(95), ['x'], false).ok).toBe(true);
  });

  it('echoes long names cut to 40 characters, as the server does', () => {
    const got = parseFormula('a'.repeat(100), ['x'], false);
    expect(got.ok ? '' : got.message).toBe('a'.repeat(39) + '… is not a variable of this question.');
  });

  it('says an equation or comparison sign has no place, as the server does', () => {
    const got = parseFormula('x^2-1+2 = 10', ['x'], false);
    expect(got.ok ? '' : got.message).toBe('A formula cannot use “=”. Write only the expression, for example x^2+1.');
    const lt = parseFormula('x<1', ['x'], false);
    expect(lt.ok ? '' : lt.message).toBe('A formula cannot use “<”. Write only the expression, for example x^2+1.');
  });
});
