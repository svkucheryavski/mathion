// The editor's side of a maths question's settings: variable rows, constants and the stored body.
import { parseFormula, namesIn, type FNode } from './calc';

export type FormulaVariable = { name: string; low: number; high: number };
export type FormulaSettings = {
  variables: FormulaVariable[]; samples: number; tolerance: string; case_sensitive: boolean;
};
/** One row in the editor; `auto` rows came from the formula, `touched` ones were changed by the author. */
export type VarRow = { name: string; low: string; high: string; auto: boolean; touched: boolean };

export const DEFAULT_SAMPLES = 20;
export const DEFAULT_TOLERANCE = '0.001%';
export const MAX_SAMPLES = 100;

/** Stored rows are the author's: they stay until removed. */
export function rowsFrom(f: FormulaSettings | null | undefined): VarRow[] {
  return (f?.variables ?? []).map((v) => ({ name: v.name, low: String(v.low), high: String(v.high), auto: false, touched: true }));
}

/** Adds the names the formula uses as 1 to 10 rows; drops untouched added rows it no longer uses or repeats. */
export function syncRows(rows: VarRow[], used: string[], caseSensitive: boolean): VarRow[] {
  const fold = (s: string) => (caseSensitive ? s.trim() : s.trim().toLowerCase());
  const uses = (r: VarRow) => used.some((u) => fold(u) === fold(r.name));
  const mine = (r: VarRow) => !r.auto || r.touched;
  // An untouched added row gives way to the author's row of the same name, or to an earlier added one.
  const kept = rows.filter((r, i) => mine(r)
    || (uses(r) && !rows.some((o, k) => k !== i && fold(o.name) === fold(r.name) && (mine(o) || k < i))));
  for (const u of used) {
    if (!kept.some((r) => fold(r.name) === fold(u))) kept.push({ name: u, low: '1', high: '10', auto: true, touched: false });
  }
  return kept;
}

/** e, i, j and pi as the formula uses them, in order of first use. */
export function optionalConstants(text: string, caseSensitive: boolean): string[] {
  const used = namesIn(text, caseSensitive);
  if (used === null) return [];
  const p = parseFormula(text, used, caseSensitive);
  if (!p.ok) return [];
  const out: string[] = [];
  const walk = (n: FNode): void => {
    if (n.t === 'name') { if (n.isConst && !out.includes(n.name)) out.push(n.name); return; }
    if (n.t === 'call' || n.t === 'sign') walk(n.arg);
    else if (n.t === 'chain') { walk(n.first); n.rest.forEach(([, m]) => walk(m)); }
    else if (n.t === 'power') n.operands.forEach(walk);
  };
  walk(p.node);
  return out;
}

const number = (s: string) => (s.trim() === '' ? NaN : Number(s.trim()));

/** The settings to send, or the first field that is not a number; the server checks the rest. */
export function settingsBody(
  rows: VarRow[], samples: string, tolerance: string, caseSensitive: boolean,
): { ok: true; formula: FormulaSettings } | { ok: false; message: string } {
  const fold = (s: string) => (caseSensitive ? s : s.toLowerCase());
  const variables: FormulaVariable[] = [];
  for (const [i, r] of rows.entries()) {
    if (r.name.trim() === '') return { ok: false, message: `Name variable ${i + 1}, or remove it.` };
    if (rows.slice(0, i).some((o) => fold(o.name.trim()) === fold(r.name.trim()))) {
      return { ok: false, message: `Two variables are named ${fold(r.name.trim())}.` };
    }
    const low = number(r.low), high = number(r.high);
    if (!Number.isFinite(low)) return { ok: false, message: `The low value of ${r.name} must be a number.` };
    if (!Number.isFinite(high)) return { ok: false, message: `The high value of ${r.name} must be a number.` };
    variables.push({ name: r.name.trim(), low, high });
  }
  const s = samples.trim();
  if (!/^\d{1,3}$/.test(s) || Number(s) < 1 || Number(s) > MAX_SAMPLES) {
    return { ok: false, message: `Samples must be a whole number from 1 to ${MAX_SAMPLES}.` };
  }
  return { ok: true, formula: { variables, samples: Number(s), tolerance: tolerance.trim(), case_sensitive: caseSensitive } };
}
