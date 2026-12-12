/** Pointer travel, in px, before a press becomes a drag. */
export const DRAG_THRESHOLD = 5;

const EDGE = 40;
const STEP = 12;

/** Page scroll per 1/60 s while dragging near the window's top or bottom edge. */
export function edgeScroll(clientY: number, viewportHeight: number): number {
  if (clientY <= EDGE) return -STEP;
  if (clientY >= viewportHeight - EDGE) return STEP;
  return 0;
}
