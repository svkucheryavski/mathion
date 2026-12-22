import { describe, expect, it } from 'vitest';
import { parseFormula } from '../lib/formula/calc';
import { mathFor, previewMessage } from '../lib/formula/mathml';
import { chemFor } from '../lib/formula/chem';

function draw(text: string, names: string[] = ['x', 'y']): MathMLElement {
  const p = parseFormula(text, names, false);
  if (!p.ok) throw new Error(p.message);
  return mathFor(p.node);
}

const flat = (el: Element) => (el.textContent ?? '').replace(/\s+/g, '');

describe('maths drawing', () => {
  it('is a MathML math element', () => {
    const m = draw('x');
    expect(m.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
    expect(m.localName).toBe('math');
  });

  it('draws fractions, powers, roots and subscripts', () => {
    const m = draw('x^2/2');
    expect(m.querySelector('mfrac > msup')).not.toBeNull();
    expect(draw('sqrt(x)').querySelector('msqrt')).not.toBeNull();
    const sub = draw('x_1', ['x_1']).querySelector('msub');
    expect(sub && flat(sub)).toBe('x1');
  });

  it('draws constants and operators as signs', () => {
    expect(flat(draw('pi'))).toBe('π');
    expect(flat(draw('2*x'))).toBe('2·x');
    expect(flat(draw('x-y'))).toBe('x−y');
    expect(flat(draw('abs(x)'))).toBe('|x|');
    const log = draw('log10(x)').querySelector('msub');
    expect(log && flat(log)).toBe('log10');
  });

  it('draws a signed number raised to a power with brackets', () => {
    expect(flat(draw('(-3)^2'))).toBe('(−3)2');
    expect(flat(draw('-3^2'))).toBe('−32');                // -(3^2), as Open edX computes it
    expect(flat(draw('2*-3^2'))).toBe('2·(−3)2');
    expect(flat(draw('(x+1)*y'))).toBe('(x+1)·y');
    expect(flat(draw('(x+1)^2'))).toBe('(x+1)2');
    expect(flat(draw('sin(x)'))).toBe('sin(x)');
  });

  it('draws fractions at full size', () => {
    expect(draw('x^2/2').getAttribute('displaystyle')).toBe('true');
  });

  it('keeps brackets that change the result', () => {
    expect(flat(draw('1-(2+3)'))).toBe('1−(2+3)');
    expect(flat(draw('(2*3)||4'))).toBe('(2·3)∥4');
    expect(flat(draw('2*3||4'))).toBe('2·(3∥4)');
    expect(flat(draw('constructor', ['constructor']))).toBe('constructor');
  });

  it('keeps student text as text', () => {
    const m = draw('img', ['img']);
    expect(m.querySelector('img')).toBeNull();
    expect(flat(m)).toBe('img');
  });

  it('gives friendlier messages for two common slips', () => {
    expect(previewMessage('2x', parseFormula('2x', ['x'], false))).toBe('Put * between 2 and x: 2*x.');
    expect(previewMessage('e^-x', parseFormula('e^-x', ['x'], false))).toBe('Put a negative power in brackets: e^(-x).');
    expect(previewMessage('x', parseFormula('x', ['x'], false))).toBeNull();
    expect(previewMessage('1e3+2x', parseFormula('1e3+2x', ['x'], false))).toBe('Put * between 2 and x: 2*x.');
    expect(previewMessage('2^-3+e^-x', parseFormula('2^-3+e^-x', ['x'], false))).toBe('Put a negative power in brackets: e^(-x).');
  });
});

describe('chemistry drawing', () => {
  it('draws charges as superscripts, count first', () => {
    const { el, hint } = chemFor('SO4^2-');
    expect(hint).toBeNull();
    const sup = el.querySelector('msubsup, msup');
    expect(sup && flat(sup)).toBe('O42−');
  });

  it('draws hydrates, complexes, electrons and arrows', () => {
    expect(flat(chemFor('CuSO4*5H2O').el)).toBe('CuSO4·5H2O');
    const fe = chemFor('[Fe(CN)6]^3-');
    expect(fe.hint).toBeNull();
    expect(flat(fe.el)).toBe('[Fe(CN)6]3−');
    expect(flat(chemFor('e^-').el)).toBe('e−');
    expect(flat(chemFor('2H2 + O2 -> 2H2O').el)).toBe('2H2+O2→2H2O');
    expect(flat(chemFor('N2 + 3H2 <-> 2NH3').el)).toBe('N2+3H2⇌2NH3');
    expect(chemFor('NaCl(aq)').hint).toBeNull();
    expect(chemFor('H2O').el.querySelector('msub')).not.toBeNull();
  });

  it('hints at a charge written sign first and draws it as typed', () => {
    const { el, hint } = chemFor('SO4^-2');
    expect(hint).toBe('Write the charge count first: 2-.');
    expect(flat(el)).toBe('SO4^-2');
  });

  it('gives a hint for charges on a separator, unpaired brackets and huge input', () => {
    expect(chemFor('H+^+').hint).toBeTruthy();
    expect(chemFor('((').hint).toBeTruthy();
    expect(chemFor('Ca(OH2').hint).toBeTruthy();
    expect(chemFor('H'.repeat(200000)).hint).toBeTruthy();
  });

  it('shows anything else as typed with a hint, never as markup', () => {
    const { el, hint } = chemFor('<img src=x>');
    expect(hint).toBeTruthy();
    expect(el.querySelector('img')).toBeNull();
    expect(flat(el)).toBe('<imgsrc=x>');
  });
});
