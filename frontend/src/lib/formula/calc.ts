/** Open edX's calculator grammar, the same reader as backend/mathion/formula/calc.py; nothing here evaluates. */

export const FUNCTIONS: ReadonlySet<string> = new Set([
  'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'sqrt', 'log10', 'log2', 'ln', 'exp',
  'arccos', 'arcsin', 'arctan', 'arcsec', 'arccsc', 'arccot', 'abs', 'fact', 'factorial',
  'sinh', 'cosh', 'tanh', 'sech', 'csch', 'coth', 'arcsinh', 'arccosh', 'arctanh', 'arcsech', 'arccsch', 'arccoth',
]);
export const CONSTANTS: ReadonlySet<string> = new Set(['pi', 'e', 'i', 'j']);
export const MAX_LENGTH = 500;
export const MAX_DEPTH = 100;
const SPACE = ' \t\r\n';
const ALLOWED = "+-*/^().%'_|" + SPACE;
const SYNTAX = 'This formula cannot be read: check its signs and brackets.';

export type FNode =
  | { t: 'num'; text: string }
  | { t: 'name'; name: string; isConst: boolean }
  | { t: 'call'; fn: string; arg: FNode }
  | { t: 'sign'; op: '+' | '-'; arg: FNode }
  | { t: 'chain'; level: 'sum' | 'product' | 'parallel'; first: FNode; rest: [string, FNode][] }
  | { t: 'power'; operands: FNode[] };

export type Parsed = { ok: true; node: FNode } | { ok: false; kind: string; message: string };

class FormulaError extends Error {
  constructor(readonly kind: string, message: string) {
    super(message);
  }
}

const syntax = () => new FormulaError('syntax', SYNTAX);
const isDigit = (c: string) => c.length === 1 && c >= '0' && c <= '9';
const isLetter = (c: string) => c.length === 1 && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));

/** A name as messages echo it, cut to 40 characters. */
export function shown(name: string): string {
  const chars = [...name];
  return chars.length <= 40 ? name : chars.slice(0, 39).join('') + '…';
}

class Reader {
  i = 0;
  depth = 0;
  constructor(readonly s: string) {}

  ws(): void {
    while (this.i < this.s.length && SPACE.includes(this.s[this.i])) this.i++;
  }

  peek(): string {
    this.ws();
    return this.i < this.s.length ? this.s[this.i] : '';
  }

  enter(): void {
    this.depth++;
    if (this.depth > MAX_DEPTH) throw new FormulaError('too_deep', 'This formula is nested too deeply.');
  }

  digits(): string {
    const start = this.i;
    while (this.i < this.s.length && isDigit(this.s[this.i])) this.i++;
    return this.s.slice(start, this.i);
  }

  /** A number with an optional sign, exponent and %; spaces may sit between its parts. */
  number(): string | null {
    const save = this.i;
    this.ws();
    let sign = '';
    if (this.i < this.s.length && '+-'.includes(this.s[this.i])) {
      sign = this.s[this.i++];
      this.ws();
    }
    let body = this.digits();
    if (body) {
      if (this.s[this.i] === '.') {
        this.i++;
        body += '.' + this.digits();
      }
    } else if (this.s[this.i] === '.' && isDigit(this.s[this.i + 1] ?? '')) {
      this.i++;
      body = '.' + this.digits();
    } else {
      this.i = save;
      return null;
    }
    let after = this.i;
    this.ws();
    if (this.s[this.i] === 'e' || this.s[this.i] === 'E') {
      const mark = this.s[this.i++];
      this.ws();
      let esign = '';
      if (this.i < this.s.length && '+-'.includes(this.s[this.i])) {
        esign = this.s[this.i++];
        this.ws();
      }
      const exp = this.digits();
      if (exp) {
        body += mark + esign + exp;
        after = this.i;
      } else this.i = after;
    } else this.i = after;
    this.ws();
    if (this.s[this.i] === '%') {
      this.i++;
      body += '%';
    } else this.i = after;
    return sign + body;
  }

  name(): string | null {
    this.ws();
    const start = this.i;
    if (!isLetter(this.s[this.i] ?? '')) return null;
    while (this.i < this.s.length && (isLetter(this.s[this.i]) || isDigit(this.s[this.i]) || this.s[this.i] === '_')) this.i++;
    while (this.s[this.i] === "'") this.i++;
    return this.s.slice(start, this.i);
  }

  sum(): FNode {
    let sign: string | null = null;
    const p = this.peek();
    if (p === '+' || p === '-') {
      sign = p;
      this.i++;
      this.enter();
    }
    let first = this.product();
    if (sign !== null) {
      this.depth--;
      first = { t: 'sign', op: sign === '-' ? '-' : '+', arg: first };
    }
    const rest: [string, FNode][] = [];
    for (let c = this.peek(); c === '+' || c === '-'; c = this.peek()) {
      this.i++;
      rest.push([c, this.product()]);
    }
    return rest.length ? { t: 'chain', level: 'sum', first, rest } : first;
  }

  product(): FNode {
    const first = this.parallel();
    const rest: [string, FNode][] = [];
    for (let c = this.peek(); c === '*' || c === '/'; c = this.peek()) {
      this.i++;
      rest.push([c, this.parallel()]);
    }
    return rest.length ? { t: 'chain', level: 'product', first, rest } : first;
  }

  parallel(): FNode {
    const first = this.power();
    const rest: [string, FNode][] = [];
    while (this.peek() === '|') {
      if (this.s.slice(this.i, this.i + 2) !== '||') throw syntax();
      this.i += 2;
      rest.push(['||', this.power()]);
    }
    return rest.length ? { t: 'chain', level: 'parallel', first, rest } : first;
  }

  power(): FNode {
    const operands = [this.atom()];
    let entered = 0;
    while (this.peek() === '^') {
      this.i++;
      this.enter();
      entered++;
      operands.push(this.atom());
    }
    this.depth -= entered;
    return operands.length > 1 ? { t: 'power', operands } : operands[0];
  }

  atom(): FNode {
    if (this.peek() === '(') {
      const inner = this.bracketed();
      this.afterAtom(null);
      return inner;
    }
    const text = this.number();
    if (text !== null) {
      this.afterAtom('number');
      return { t: 'num', text };
    }
    const nm = this.name();
    if (nm === null) throw syntax();
    if (this.peek() === '(') {
      const arg = this.bracketed();
      this.afterAtom(null);
      return { t: 'call', fn: nm, arg };
    }
    this.afterAtom('name');
    return { t: 'name', name: nm, isConst: false };
  }

  bracketed(): FNode {
    this.i++;
    this.enter();
    const inner = this.sum();
    if (this.peek() !== ')') throw syntax();
    this.i++;
    this.depth--;
    return inner;
  }

  /** Two parts side by side need a * between them. */
  afterAtom(kind: 'number' | 'name' | null): void {
    const c = this.peek();
    if (!c) return;
    if (isLetter(c) || c === '(' || (kind !== 'number' && (isDigit(c) || c === '.')))
      throw new FormulaError('implicit_product', 'Put * between the two parts, for example 2*x.');
  }
}

function checkText(text: string): void {
  const chars = [...text];
  if (chars.length > MAX_LENGTH) throw new FormulaError('too_long', `A formula can be at most ${MAX_LENGTH} characters long.`);
  for (const ch of chars) {
    const code = ch.codePointAt(0)!;
    if (code < 128 && (isLetter(ch) || isDigit(ch) || ALLOWED.includes(ch))) continue;
    if ('=<>'.includes(ch)) throw new FormulaError('relation', `A formula cannot use “${ch}”. Write only the expression, for example x^2+1.`);
    if (code < 128) throw syntax();
    const what = code >= 0xd800 && code <= 0xdfff ? 'A character' : `“${ch}”`;
    throw new FormulaError('not_ascii', `${what} cannot be used in a formula.`);
  }
  let depth = 0;
  for (const ch of chars) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (depth < 0) throw new FormulaError('bracket', 'A closing bracket has no opening one.');
  }
  if (depth > 0) throw new FormulaError('bracket', 'A bracket is not closed.');
}

function read(text: string): FNode {
  checkText(text);
  const r = new Reader(text);
  if (!r.peek()) throw syntax();
  const tree = r.sum();
  if (r.peek()) throw syntax();
  return tree;
}

/** Names become variables or constants; calls must name functions. */
function resolve(node: FNode, names: string[] | null, caseSensitive: boolean, used: string[]): FNode {
  const fold = (s: string) => (caseSensitive ? s : s.toLowerCase());
  switch (node.t) {
    case 'name': {
      const n = fold(node.name);
      if (names !== null && names.some((x) => fold(x) === n)) return { t: 'name', name: n, isConst: false };
      if (CONSTANTS.has(n)) return { t: 'name', name: n, isConst: true };
      if (names !== null) throw new FormulaError('unknown_name', `${shown(node.name)} is not a variable of this question.`);
      if (!used.includes(n)) used.push(n);
      return { t: 'name', name: n, isConst: false };
    }
    case 'call': {
      const fn = fold(node.fn);
      if (!FUNCTIONS.has(fn)) throw new FormulaError('not_function', `${shown(node.fn)} is not a function.`);
      return { t: 'call', fn, arg: resolve(node.arg, names, caseSensitive, used) };
    }
    case 'sign':
      return { t: 'sign', op: node.op, arg: resolve(node.arg, names, caseSensitive, used) };
    case 'chain':
      return {
        t: 'chain', level: node.level, first: resolve(node.first, names, caseSensitive, used),
        rest: node.rest.map(([op, n]) => [op, resolve(n, names, caseSensitive, used)]),
      };
    case 'power':
      return { t: 'power', operands: node.operands.map((n) => resolve(n, names, caseSensitive, used)) };
    default:
      return node;
  }
}

function attempt(run: () => FNode): Parsed {
  try {
    return { ok: true, node: run() };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, kind: e.kind, message: e.message };
    throw e;
  }
}

export function parseFormula(text: string, names: string[], caseSensitive: boolean): Parsed {
  return attempt(() => resolve(read(text), names, caseSensitive, []));
}

/** The variables a formula uses, in order of first use; null when it cannot be read. */
export function namesIn(text: string, caseSensitive: boolean): string[] | null {
  const used: string[] = [];
  return attempt(() => resolve(read(text), null, caseSensitive, used)).ok ? used : null;
}

export function prefix(node: FNode): string {
  switch (node.t) {
    case 'num':
      return node.text;
    case 'name':
      return node.name;
    case 'call':
      return `(${node.fn} ${prefix(node.arg)})`;
    case 'sign':
      return `(${node.op === '-' ? 'neg' : 'pos'} ${prefix(node.arg)})`;
    case 'chain':
      return node.rest.reduce((out, [op, n]) => `(${op} ${out} ${prefix(n)})`, prefix(node.first));
    case 'power':
      return node.operands.slice(0, -1).reduceRight((out, n) => `(^ ${prefix(n)} ${out})`, prefix(node.operands[node.operands.length - 1]));
  }
}
