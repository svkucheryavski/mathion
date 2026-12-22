/** Chemical formulas drawn as MathML, after Open edX's chemistry input; anything unknown is shown as typed. */
import { el } from './mathml';

const UNKNOWN = 'This formula is shown as typed.';
const STATES = ['(aq)', '(s)', '(l)', '(g)'];

class Unknown extends Error {
  constructor(readonly hint: string) {
    super(hint);
  }
}

function charge(count: string, sign: string): MathMLElement {
  const s = el('mo', sign === '-' ? '−' : '+');
  return count ? el('mrow', el('mn', count), s) : s;
}

/** Puts a charge on the last drawn part, joining a count already there. */
function withCharge(last: MathMLElement, sup: MathMLElement): MathMLElement {
  if (last.localName === 'msub') {
    const [base, sub] = [...last.children];
    return el('msubsup', base, sub, sup);
  }
  return el('msup', last, sup);
}

const MAX = 500;
const SEPARATORS = ['+', '→', '⇌', '·', '(', '['];

function parts(text: string): MathMLElement[] {
  if (text.length > MAX) throw new Unknown(UNKNOWN);
  const out: MathMLElement[] = [];
  const open: string[] = [];
  let i = 0;
  let start = true;                                    // a coefficient may stand here
  while (i < text.length) {
    const rest = text.slice(i);
    const c = text[i];
    if (c === ' ') {
      i++;
      start = true;
      continue;
    }
    const arrow = rest.startsWith('<->') ? '<->' : rest.startsWith('->') ? '->' : null;
    if (arrow) {
      out.push(el('mo', arrow === '->' ? '→' : '⇌'));
      i += arrow.length;
      start = true;
      continue;
    }
    if (c === '+') {
      out.push(el('mo', '+'));
      i++;
      start = true;
      continue;
    }
    if (c === '*') {
      out.push(el('mo', '·'));
      i++;
      start = true;
      continue;
    }
    const state = STATES.find((s) => rest.startsWith(s));
    if (state) {
      out.push(el('mrow', el('mo', '('), el('mi', state.slice(1, -1)), el('mo', ')')));
      i += state.length;
      continue;
    }
    if (c === '^') {
      const signFirst = rest.match(/^\^([+-])(\d+)/);
      if (signFirst) throw new Unknown(`Write the charge count first: ${signFirst[2]}${signFirst[1]}.`);
      const m = rest.match(/^\^(\d*)([+-])/);
      const last = out[out.length - 1];
      if (!m || !last || (last.localName === 'mo' && SEPARATORS.includes(last.textContent ?? ''))) throw new Unknown(UNKNOWN);
      out.push(withCharge(out.pop()!, charge(m[1], m[2])));
      i += m[0].length;
      continue;
    }
    const digits = rest.match(/^\d+/);
    if (digits) {
      if (start) out.push(el('mn', digits[0]));
      else if (out.length) out.push(el('msub', out.pop()!, el('mn', digits[0])));
      else throw new Unknown(UNKNOWN);
      i += digits[0].length;
      start = false;
      continue;
    }
    if (c === '(' || c === '[') open.push(c);
    if (c === ')' || c === ']') {
      if (open.pop() !== (c === ')' ? '(' : '[')) throw new Unknown(UNKNOWN);
    }
    if (c === '(' || c === '[' || c === ')' || c === ']') {
      out.push(el('mo', c));
      i++;
      start = false;
      continue;
    }
    const atom = rest.match(/^[A-Z][a-z]?/) ?? (rest.startsWith('e^-') ? ['e'] : null);
    if (atom) {
      const mi = el('mi', atom[0]);
      mi.setAttribute('mathvariant', 'normal');
      out.push(mi);
      i += atom[0].length;
      start = false;
      continue;
    }
    throw new Unknown(UNKNOWN);
  }
  if (open.length) throw new Unknown(UNKNOWN);
  return out;
}

export function chemFor(text: string): { el: MathMLElement; hint: string | null } {
  const trimmed = text.trim();
  try {
    return { el: el('math', el('mrow', ...parts(trimmed))), hint: null };
  } catch (e) {
    if (e instanceof Unknown) return { el: el('math', el('mtext', trimmed)), hint: e.hint };
    throw e;
  }
}
