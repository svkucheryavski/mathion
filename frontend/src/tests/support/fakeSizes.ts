// jsdom keeps these sizes on Element.prototype; a test shadows them on HTMLElement.prototype.
type Size = (el: HTMLElement) => number;
const SIZE_PROPS = ['scrollHeight', 'clientHeight', 'scrollWidth', 'clientWidth'] as const;

export function fakeSizes(scroll: Size, client: Size, scrollW: Size = () => 0, clientW: Size = () => 0): void {
  [scroll, client, scrollW, clientW].forEach((f, n) => {
    Object.defineProperty(HTMLElement.prototype, SIZE_PROPS[n]!, { configurable: true, get(this: HTMLElement) { return f(this); } });
  });
}

export function realSizes(): void {
  for (const p of SIZE_PROPS) Reflect.deleteProperty(HTMLElement.prototype, p);
}

// Wide when the text holds "long"; a little taller than its box when it holds "frac".
export function fakeWideAndFraction(): void {
  const has = (el: HTMLElement, w: string) => el.textContent?.includes(w) ?? false;
  fakeSizes((el) => (has(el, 'frac') ? 25 : 0), (el) => (has(el, 'frac') ? 22 : 0),
    (el) => (has(el, 'long') ? 900 : 50), () => 200);
}

export const stopAttrs = (el: Element | null) =>
  el ? [el.getAttribute('tabindex'), el.getAttribute('role'), el.getAttribute('aria-label')] : null;
