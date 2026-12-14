import { describe, it, expect } from 'vitest';
import { DRAG_THRESHOLD, edgeScroll, innerBox } from '../lib/dnd/drag';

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

describe('innerBox', () => {
  it('innerBox subtracts the borders scaled to the rect', () => {
    const el = document.createElement('div');
    el.style.cssText = 'border-style:solid;border-width:2px 4px 6px 8px';
    document.body.appendChild(el);
    el.getBoundingClientRect = () => ({ left: 100, top: 50, width: 500, height: 300, right: 600, bottom: 350, x: 100, y: 50, toJSON: () => ({}) }) as DOMRect;
    expect(innerBox(el, 1.25)).toEqual({ left: 110, top: 52.5, width: 485, height: 290 });
    expect(innerBox(el, 1)).toEqual({ left: 108, top: 52, width: 488, height: 292 });
    el.remove();
  });
});
