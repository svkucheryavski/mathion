import { describe, expect, it } from 'vitest';
import { optionalConstants, rowsFrom, settingsBody, syncRows, type VarRow } from '../lib/formula/settings';
import { namesIn } from '../lib/formula/calc';

const typed = (rows: VarRow[], text: string, cs = false) => syncRows(rows, namesIn(text, cs) ?? [], cs);

describe('variable rows', () => {
  it('typing a, al, alpha leaves only alpha', () => {
    let rows: VarRow[] = [];
    for (const t of ['a', 'al', 'alp', 'alpha']) rows = typed(rows, t);
    expect(rows).toEqual([{ name: 'alpha', low: '1', high: '10', auto: true, touched: false }]);
  });

  it('keeps a touched row and an author row the formula no longer uses', () => {
    let rows = typed([], 'x+y');
    rows = rows.map((r) => (r.name === 'y' ? { ...r, low: '2', touched: true } : r));
    rows = [...rows, { name: 'z', low: '1', high: '10', auto: false, touched: false }];
    rows = typed(rows, 'x');
    expect(rows.map((r) => r.name)).toEqual(['x', 'y', 'z']);
  });

  it('keeps a stored X row (spelling and range) for x with case off', () => {
    const rows = rowsFrom({ variables: [{ name: 'X', low: 2, high: 3 }], samples: 20, tolerance: '0.001%', case_sensitive: false });
    expect(typed(rows, 'x^2')).toEqual([{ name: 'X', low: '2', high: '3', auto: false, touched: true }]);
  });

  it('with case on, X and x are two rows', () => {
    const rows = rowsFrom({ variables: [{ name: 'X', low: 2, high: 3 }], samples: 20, tolerance: '0.001%', case_sensitive: true });
    expect(typed(rows, 'x+X', true).map((r) => r.name)).toEqual(['X', 'x']);
  });

  it('a formula that cannot be read changes nothing', () => {
    const rows = typed([], 'x');
    expect(syncRows(rows, namesIn('x+', false) ?? rows.map((r) => r.name), false)).toEqual(rows);
  });
});

describe('constants', () => {
  it('lists e, i, j and pi the formula uses, once each', () => {
    expect(optionalConstants('pi*x + e^x + pi', false)).toEqual(['pi', 'e']);
    expect(optionalConstants('PI', false)).toEqual(['pi']);
    expect(optionalConstants('x+', false)).toEqual([]);
  });
});

describe('settings body', () => {
  it('turns rows and fields into the stored settings', () => {
    const rows: VarRow[] = [{ name: 'x', low: ' 1 ', high: '1e2', auto: true, touched: false }];
    expect(settingsBody(rows, '30', ' 0.5% ', true)).toEqual({
      ok: true, formula: { variables: [{ name: 'x', low: 1, high: 100 }], samples: 30, tolerance: '0.5%', case_sensitive: true },
    });
  });

  it('names the first field that is not a number', () => {
    const rows: VarRow[] = [{ name: 'x', low: 'a', high: '10', auto: true, touched: false }];
    expect(settingsBody(rows, '20', '0.001%', false)).toEqual({ ok: false, message: 'The low value of x must be a number.' });
    expect(settingsBody([], '2.5', '0.001%', false)).toEqual({ ok: false, message: 'Samples must be a whole number from 1 to 100.' });
  });

  it('case off folds x and X into one row', () => {
    const on = syncRows([], namesIn('x+X', true)!, true);
    expect(on.map((r) => r.name)).toEqual(['x', 'X']);
    expect(syncRows(on, namesIn('x+X', false)!, false).map((r) => r.name)).toEqual(['x']);
  });

  it('case off keeps the author-changed row of x and X, whatever its place', () => {
    const on = syncRows([], namesIn('x+X', true)!, true);
    on[1] = { ...on[1]!, high: '5', touched: true };
    expect(syncRows(on, namesIn('x+X', false)!, false).map((r) => [r.name, r.high])).toEqual([['X', '5']]);
  });
});
