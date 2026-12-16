import { describe, it, expect } from 'vitest';
import { parseCsv } from '../lib/csv';

describe('parseCsv — error cases', () => {
  it('empty input → ok=false', () => {
    const r = parseCsv('', [], []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('Paste is empty.');
  });

  it('whitespace-only → ok=false', () => {
    const r = parseCsv('   \n  \r\n  ', [], []);
    expect(r.ok).toBe(false);
  });

  it('header promises emails but all blank → No email column', () => {
    const r = parseCsv('Name,Email,Group\nAlice,,A\nBob,,B', [], []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('No email column found.');
  });
});

describe('parseCsv — header + delimiter detection', () => {
  it('detects comma delimiter and header row', () => {
    const r = parseCsv('Name,Email,Group\nAlice,a@x.com,G1', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.delimiter).toBe(',');
      expect(r.hasHeader).toBe(true);
      expect(r.rows[0].parsed).toEqual({ name: 'Alice', email: 'a@x.com', group: 'G1' });
    }
  });

  it('detects tab delimiter when tabs dominate', () => {
    const r = parseCsv('Name\tEmail\tGroup\nAlice\ta@x.com\tG1', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.delimiter).toBe('\t');
  });

  it('tie between tab and comma → tab wins', () => {
    const r = parseCsv('a\tb,c', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.delimiter).toBe('\t');
  });

  it('positional fallback: first cell looks like email → [email, group?]', () => {
    const r = parseCsv('a@x.com,G1\nb@x.com,G2', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.hasHeader).toBe(false);
      expect(r.rows[0].parsed).toEqual({ name: null, email: 'a@x.com', group: 'G1' });
    }
  });

  it('positional fallback: first cell not email → [name, email, group?]', () => {
    const r = parseCsv('Alice,a@x.com,G1', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0].parsed).toEqual({ name: 'Alice', email: 'a@x.com', group: 'G1' });
  });

  it('single-cell paste: bare email lands as {email}', () => {
    const r = parseCsv('a@x.com', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0].parsed).toEqual({ name: null, email: 'a@x.com', group: null });
  });
});

describe('parseCsv — normalization', () => {
  it('strips leading BOM', () => {
    const r = parseCsv('\uFEFFEmail\na@x.com', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0].parsed.email).toBe('a@x.com');
  });

  it('normalizes CRLF and CR line endings', () => {
    const r = parseCsv('Email\r\na@x.com\rb@x.com', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows).toHaveLength(2);
  });

  it('drops blank lines', () => {
    const r = parseCsv('a@x.com\n\n\nb@x.com', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows).toHaveLength(2);
  });

  it('lowercases emails on output', () => {
    const r = parseCsv('A@X.COM', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0].parsed.email).toBe('a@x.com');
  });
  // A sheet row whose first cell is empty starts with a tab; the cells keep
  // their columns (10f row 4: no name, "—").
  it('ignores a leading column that is empty on every row', () => {
    const r = parseCsv('\tAnna\ta@x.com\tG1\n\tBen\tb@x.com\tG2', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows.map((x) => x.valid)).toEqual([true, true]);
      expect(r.rows[0].parsed).toEqual({ name: 'Anna', email: 'a@x.com', group: 'G1' });
    }
  });

  it('a comma paste whose first line starts with a tab stays comma-separated', () => {
    const r = parseCsv('\tAnna,a@x.com\nBen,b@x.com', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0].parsed).toEqual({ name: 'Anna', email: 'a@x.com', group: null });
  });

  it('a trailing tab adds no cell', () => {
    const r = parseCsv('Anna\ta@x.com\tG1\t', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rows[0].parsed).toEqual({ name: 'Anna', email: 'a@x.com', group: 'G1' });
  });

  it('keeps an empty first cell of a tab-separated row', () => {
    const r = parseCsv('Anna\ta@x.com\tG1\n\tb@x.com\tG2', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows[1].valid).toBe(true);
      expect(r.rows[1].parsed).toEqual({ name: null, email: 'b@x.com', group: 'G2' });
    }
  });
});

describe('parseCsv — validation, duplicates, already-enrolled, willCreateGroups', () => {
  it('marks invalid email rows', () => {
    const r = parseCsv('a@x.com\nnotanemail', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows[0].valid).toBe(true);
      expect(r.rows[1].valid).toBe(false);
      expect(r.invalidCount).toBe(1);
    }
  });

  it('flags in-paste duplicate as invalid; first occurrence stays valid', () => {
    const r = parseCsv('a@x.com\nA@x.com', [], []);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows[0].valid).toBe(true);
      expect(r.rows[1].valid).toBe(false);
      expect(r.rows[1].errors[0]).toMatch(/Duplicate in paste/);
      expect(r.duplicateInPasteCount).toBe(1);
    }
  });

  it('marks already-enrolled rows but keeps them valid', () => {
    const r = parseCsv('a@x.com\nb@x.com', [], ['a@x.com']);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows[0].alreadyEnrolled).toBe(true);
      expect(r.rows[0].valid).toBe(true);
      expect(r.alreadyEnrolledEmails).toEqual(['a@x.com']);
    }
  });

  it('willCreateGroups lists only groups not in existing list (case-sensitive, trimmed)', () => {
    const r = parseCsv('a@x.com,Alpha\nb@x.com,Beta\nc@x.com,Beta', ['Alpha'], []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.willCreateGroups).toEqual(['Beta']);
  });
});

describe('parseCsv — paste quirks (slice 6b backlog)', () => {
  it('an e-mail-first paste whose first row has a blank e-mail stays e-mail-first', () => {
    const r = parseCsv('\tG1\nb@x.com\tG2', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((x) => x.parsed)).toEqual([
      { name: null, email: '', group: 'G1' },
      { name: null, email: 'b@x.com', group: 'G2' },
    ]);
    expect(r.rows[1].valid).toBe(true);
  });

  it('a line that is just a comma is skipped', () => {
    const r = parseCsv('a@x.com,G1\n,\nb@x.com,G2', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((x) => x.parsed.email)).toEqual(['a@x.com', 'b@x.com']);
    expect(r.invalidCount).toBe(0);
  });

  it('an e-mail-first row with an empty middle cell keeps its group', () => {
    const r = parseCsv('a@x.com\t\tG1', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows[0].parsed).toEqual({ name: null, email: 'a@x.com', group: 'G1' });
  });
});

describe('parseCsv — paste quirks, review r1', () => {
  it('a name-first paste whose first row has a blank name stays name-first', () => {
    const r = parseCsv('\ta@x.com\nb@x.com', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((x) => x.parsed.email)).toEqual(['a@x.com', 'b@x.com']);
    expect(r.validCount).toBe(2);
  });

  it('a header paste whose data lines are only delimiters reads as a header-only paste', () => {
    expect(parseCsv('email,group\n,', [], [])).toEqual(parseCsv('email,group', [], []));
  });
});

describe('parseCsv — paste quirks, the group column', () => {
  it('when any row has a group in cell 2, cell 2 is the group column for the whole paste', () => {
    const r = parseCsv('a@x.com\t\tG1\tX\nb@x.com\tG2\t12345', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((x) => x.parsed.group)).toEqual([null, 'G2']);
  });
});

describe('parseCsv — paste quirks, review r5', () => {
  it('a later row with an empty group cell does not take a third column as its group', () => {
    const r = parseCsv('a@x.com,G1,1001\nb@x.com,,1002', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((x) => x.parsed.group)).toEqual(['G1', null]);
    expect(r.willCreateGroups).toEqual(['G1']);
  });

  it('a comma paste with an empty trailing column keeps the group after an empty middle', () => {
    const r = parseCsv('a@x.com,,G1,', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows[0].parsed.group).toBe('G1');
  });
});

describe('parseCsv — over-long cells', () => {
  it('a cell over the server limit makes its row invalid, so the batch is never refused whole', () => {
    const long = (n: number) => 'x'.repeat(n);
    const r = parseCsv(
      [
        'name,email,group',
        `Anna,${long(250)}@x.dk,G`,
        `${long(201)},bo@x.dk,G`,
        `Cy,cy@x.dk,${long(81)}`,
        `${long(200)},${long(249)}@x.dk,${long(80)}`,
        'Ed,ed@@x.dk,G',
        'Fa,fa@b@x.dk,G',
      ].join('\n'),
      [],
      [],
    );
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((row) => row.errors)).toEqual([
      ['Email is too long'],
      ['Name is too long'],
      ['Group name is too long'],
      [],
      ['Invalid email format'],
      ['Invalid email format'],
    ]);
    expect(r.validCount).toBe(1);
  });
});

describe('parseCsv — a mistyped first address', () => {
  it('a doubled @ in row 1 still reads the paste as email-first; only that row is invalid', () => {
    const r = parseCsv('ed@@x.dk,G1\nbo@x.dk,G1', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((row) => [row.parsed.email, row.valid])).toEqual([
      ['ed@@x.dk', false],
      ['bo@x.dk', true],
    ]);
  });

  it('a blank name and a doubled @ in row 1 still reads the paste as name-first', () => {
    const r = parseCsv(',ed@@x.dk\nbo@x.dk,G', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows[0].parsed.email).toBe('ed@@x.dk');
    expect(r.rows[0].errors).toEqual(['Invalid email format']);
  });

  it('a single cell with a doubled @ is an email, not a name', () => {
    const r = parseCsv('Anna,an@x.dk\nbo@@x.dk', [], []);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows[1].parsed.email).toBe('bo@@x.dk');
    expect(r.rows[1].errors).toEqual(['Invalid email format']);
  });
});
