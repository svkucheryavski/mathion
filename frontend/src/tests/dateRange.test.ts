import { describe, it, expect } from 'vitest';
import { dateRange } from '../lib/dateRange';

describe('dateRange', () => {
  it.each([
    ['2025-09-01', '2025-12-20', '1 Sep – 20 Dec 2025'],
    ['2025-09-01', '2026-01-20', '1 Sep 2025 – 20 Jan 2026'],
    ['2025-03-05', '2025-03-05', '5 Mar 2025'],
  ])('%s to %s', (from, to, words) => expect(dateRange(from, to)).toBe(words));
});
