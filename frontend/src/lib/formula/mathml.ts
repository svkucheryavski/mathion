/** A calculator formula drawn as MathML elements; student text only ever becomes text nodes. */
import type { FNode, Parsed } from './calc';

export const MATHML = 'http://www.w3.org/1998/Math/MathML';

export function el(tag: string, ...kids: (Node | string)[]): MathMLElement {
  const e = document.createElementNS(MATHML, tag) as MathMLElement;
  for (const k of kids) e.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return e;
}

const mo = (s: string) => el('mo', s);
const row = (...kids: Node[]) => el('mrow', ...kids);
const bracketed = (inner: Node) => row(mo('('), inner, mo(')'));
const NAMED: Record<string, string> = { pi: 'π' };
const OPS: Record<string, string> = { '+': '+', '-': '−', '*': '·', '||': '∥' };

/** A number as typed; its sign is drawn as a minus sign. */
function num(text: string): MathMLElement {
  if (text.startsWith('-') || text.startsWith('+')) return row(mo(text[0] === '-' ? '−' : '+'), el('mn', text.slice(1)));
  return el('mn', text);
}

/** x_1 as a subscript and x' with a prime. */
function name(text: string): MathMLElement {
  const primes = text.match(/'*$/)![0];
  const base = text.slice(0, text.length - primes.length);
  const shown = (Object.hasOwn(NAMED, base) ? NAMED[base] : base) + '′'.repeat(primes.length);
  const cut = base.indexOf('_');
  if (cut > 0 && cut < base.length - 1) {
    const sub = base.slice(cut + 1);
    return el('msub', el('mi', base.slice(0, cut) + '′'.repeat(primes.length)), el(/^\d+$/.test(sub) ? 'mn' : 'mi', sub));
  }
  return el('mi', shown);
}

function call(fn: string, arg: FNode): MathMLElement {
  if (fn === 'sqrt') return el('msqrt', draw(arg));
  if (fn === 'abs') return row(mo('|'), draw(arg), mo('|'));
  if (fn === 'fact' || fn === 'factorial') return row(atomic(arg) ? draw(arg) : bracketed(draw(arg)), mo('!'));
  const head = fn === 'log10' || fn === 'log2' ? el('msub', el('mi', 'log'), el('mn', fn.slice(3))) : el('mi', fn);
  return row(head, bracketed(draw(arg)));
}

/** Drawn without brackets as a power's base or beside a sign. */
function atomic(n: FNode): boolean {
  if (n.t === 'name') return true;
  if (n.t === 'num') return /^\d*\.?\d*$/.test(n.text);
  return n.t === 'call' && n.fn !== 'fact' && n.fn !== 'factorial';
}

/** Whether an operand of this level must keep its brackets to show what is computed. */
function needsBrackets(level: 'sum' | 'product' | 'parallel', m: FNode, first: boolean): boolean {
  if (m.t === 'sign') return level !== 'sum' || !first;
  if (m.t !== 'chain') return false;
  if (level === 'sum') return m.level === 'sum' && !first;
  if (level === 'product') return m.level !== 'product';
  return true;                                          // anything chained inside a parallel
}

function chain(n: Extract<FNode, { t: 'chain' }>): MathMLElement {
  // a fraction groups by itself; other operands keep the brackets they need
  const inner = (m: FNode, first = false) => (needsBrackets(n.level, m, first) ? bracketed(draw(m)) : draw(m));
  let out: MathMLElement = inner(n.first, true);
  for (const [op, m] of n.rest) {
    if (op === '/') out = el('mfrac', out, draw(m));
    else out = row(out, mo(OPS[op]), inner(m));
  }
  return out;
}

function draw(n: FNode): MathMLElement {
  switch (n.t) {
    case 'num':
      return num(n.text);
    case 'name':
      return name(n.name);
    case 'call':
      return call(n.fn, n.arg);
    case 'sign': {
      const arg = n.arg.t === 'chain' && n.arg.level === 'sum' ? bracketed(draw(n.arg)) : draw(n.arg);
      return row(mo(n.op === '-' ? '−' : '+'), arg);
    }
    case 'chain':
      return chain(n);
    case 'power': {
      let out = draw(n.operands[n.operands.length - 1]);
      for (const b of n.operands.slice(0, -1).reverse()) out = el('msup', atomic(b) ? draw(b) : bracketed(draw(b)), out);
      return out;
    }
  }
}

export function mathFor(node: FNode): MathMLElement {
  const math = el('math', draw(node));
  math.setAttribute('displaystyle', 'true');   // full-size fractions, still inline
  return math;
}

/** The preview's wording for two common slips; null when the formula reads. */
export function previewMessage(text: string, parsed: Parsed): string | null {
  if (parsed.ok) return null;
  if (parsed.kind === 'syntax') {
    const m = text.match(/([A-Za-z0-9_.]+)\s*\^\s*-\s*([A-Za-z][A-Za-z0-9_]*)/);
    if (m) return `Put a negative power in brackets: ${m[1]}^(-${m[2]}).`;
    if (/\^\s*-\s*\(/.test(text)) return 'Put a negative power in brackets, for example e^(-x).';
  }
  if (parsed.kind === 'implicit_product') {
    // a number then a name, skipping exponents such as 1e3
    for (const m of text.matchAll(/(?:^|[^A-Za-z0-9_.])(\d+(?:\.\d*)?)\s*([A-Za-z][A-Za-z0-9_]*)/g)) {
      if (!/^[eE]\d/.test(m[2])) return `Put * between ${m[1]} and ${m[2]}: ${m[1]}*${m[2]}.`;
    }
  }
  return parsed.message;
}
