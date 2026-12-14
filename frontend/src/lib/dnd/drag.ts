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

export type Box = { left: number; top: number; width: number; height: number };

/** The box inside the border, where the zones are drawn; scale is the rect's px per layout px. */
export function innerBox(el: HTMLElement, scale: number): Box {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const px = (v: string) => (parseFloat(v) || 0) * scale;
  const l = px(cs.borderLeftWidth);
  const t = px(cs.borderTopWidth);
  return { left: r.left + l, top: r.top + t, width: r.width - l - px(cs.borderRightWidth), height: r.height - t - px(cs.borderBottomWidth) };
}
