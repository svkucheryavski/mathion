import { describe, it, expect } from 'vitest';
import { DRAG_THRESHOLD, edgeScroll } from '../lib/dnd/drag';

describe('edgeScroll', () => {
  it('scrolls up near the top edge, down near the bottom edge, and not in between', () => {
    expect(edgeScroll(10, 800)).toBe(-12);
    expect(edgeScroll(790, 800)).toBe(12);
    expect(edgeScroll(400, 800)).toBe(0);
  });
  it('starts 40 px from each edge', () => {
    expect(edgeScroll(40, 800)).toBe(-12);
    expect(edgeScroll(41, 800)).toBe(0);
    expect(edgeScroll(760, 800)).toBe(12);
    expect(edgeScroll(759, 800)).toBe(0);
  });
  it('measures the bottom band from the given height', () => {
    expect(edgeScroll(570, 600)).toBe(12);
    expect(edgeScroll(770, 1000)).toBe(0);
  });
});

describe('DRAG_THRESHOLD', () => {
  it('is 5 px of pointer travel', () => {
    expect(DRAG_THRESHOLD).toBe(5);
  });
});
