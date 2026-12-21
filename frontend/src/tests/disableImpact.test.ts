import { describe, it, expect } from 'vitest';
import { disableWarning } from '../lib/disableImpact';

const w = (students: number, runs: number, ended_runs: number) => disableWarning(3, { students, runs, ended_runs });
const THEM = 'Teachers can still read them but can no longer grade or change them.';
const IT = 'Teachers can still read it but can no longer grade or change it.';

describe('disableWarning', () => {
  it('names the students, then the runs that have ended and what teachers keep', () => {
    expect(w(34, 2, 2)).toBe(`This will suspend access for 34 students. Its 2 runs have ended. ${THEM} Disable version 3?`);
  });
  it('is singular for one', () => {
    expect(w(34, 1, 1)).toBe(`This will suspend access for 34 students. Its 1 run has ended. ${IT} Disable version 3?`);
    expect(w(1, 1, 1)).toBe(`This will suspend access for 1 student. Its 1 run has ended. ${IT} Disable version 3?`);
  });
  it('only counts the runs when one has not ended', () => {
    expect(w(34, 3, 2)).toBe(`This will suspend access for 34 students. It has 3 runs. ${THEM} Disable version 3?`);
    expect(w(4, 1, 0)).toBe(`This will suspend access for 4 students. It has 1 run. ${IT} Disable version 3?`);
  });
  it('without runs, names only the students', () => {
    expect(w(3, 0, 0)).toBe('This will suspend access for 3 students. Disable version 3?');
  });
  it('with no students, names the runs and what teachers keep', () => {
    expect(w(0, 2, 2)).toBe(`No students use version 3. It has 2 runs. ${THEM} Disable it?`);
    expect(w(0, 1, 0)).toBe(`No students use version 3. It has 1 run. ${IT} Disable it?`);
  });
  it('with no students and no runs, says so', () => {
    expect(w(0, 0, 0)).toBe('No students use version 3. Disable it?');
  });
});
