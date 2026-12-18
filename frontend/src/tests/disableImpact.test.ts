import { describe, it, expect } from 'vitest';
import { disableWarning } from '../lib/disableImpact';

const w = (students: number, runs: number, ended_runs: number) => disableWarning(5, { students, runs, ended_runs });

describe('disableWarning', () => {
  it('names the students, then the runs that have ended', () => {
    expect(w(34, 3, 3)).toBe('This will suspend access for 34 students. Its 3 runs have ended. Disable version 5?');
  });
  it('is singular for one', () => {
    expect(w(1, 1, 1)).toBe('This will suspend access for 1 student. Its 1 run has ended. Disable version 5?');
  });
  it('only counts the runs when one has not ended', () => {
    expect(w(4, 3, 2)).toBe('This will suspend access for 4 students. It has 3 runs. Disable version 5?');
    expect(w(4, 1, 0)).toBe('This will suspend access for 4 students. It has 1 run. Disable version 5?');
  });
  it('without runs, names only the students', () => {
    expect(w(3, 0, 0)).toBe('This will suspend access for 3 students. Disable version 5?');
  });
  it('with no students, says so', () => {
    expect(w(0, 0, 0)).toBe('No students use version 5. Disable it?');
    expect(w(0, 2, 2)).toBe('No students use version 5. Disable it?');
  });
});
