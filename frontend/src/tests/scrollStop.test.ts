import { describe, it, expect, afterEach, vi } from 'vitest';
import { scrollStop } from '../lib/scrollStop';

function box(sizes: { sh?: number; ch?: number; sw?: number; cw?: number }) {
  const el = document.body.appendChild(document.createElement('div'));
  for (const [k, p] of [['sh', 'scrollHeight'], ['ch', 'clientHeight'], ['sw', 'scrollWidth'], ['cw', 'clientWidth']] as const) {
    Object.defineProperty(el, p, { configurable: true, get: () => sizes[k] ?? 0 });
  }
  return el;
}
const attrs = (el: HTMLElement) => [el.getAttribute('tabindex'), el.getAttribute('role'), el.getAttribute('aria-label')];

afterEach(() => { document.body.innerHTML = ''; });

describe('scrollStop', () => {
  it('a box whose text is taller than the box is a named Tab stop', () => {
    const el = box({ sh: 300, ch: 100 });
    const off = scrollStop('Picture description')(el);
    expect(attrs(el)).toEqual(['0', 'region', 'Picture description']);
    off?.();
  });

  it('a box whose text is wider than the box is a named Tab stop', () => {
    const el = box({ sh: 20, ch: 20, sw: 900, cw: 200 });
    scrollStop('Item 2')(el);
    expect(attrs(el)).toEqual(['0', 'region', 'Item 2']);
  });

  it('a box whose text fits, within 1 px either way, is no Tab stop', () => {
    const el = box({ sh: 101, ch: 100, sw: 201, cw: 200 });
    el.tabIndex = 0;
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Old');
    scrollStop('Item 1')(el);
    expect(attrs(el)).toEqual([null, null, null]);
    const wider = box({ sh: 100, ch: 100, sw: 202, cw: 200 });
    scrollStop('Item 1')(wider);
    expect(attrs(wider)).toEqual(['0', 'region', 'Item 1']);
  });

  it('a sideways-only box ignores a text a little taller than the box (a fraction)', () => {
    const el = box({ sh: 25, ch: 22, sw: 100, cw: 100 });
    scrollStop('Item 1', undefined, 'x')(el);
    expect(attrs(el)).toEqual([null, null, null]);
    const wide = box({ sh: 25, ch: 22, sw: 900, cw: 100 });
    scrollStop('Item 2', undefined, 'x')(wide);
    expect(attrs(wide)).toEqual(['0', 'region', 'Item 2']);
  });

  it('every child of the box is watched, not only the first', () => {
    const observed: Element[] = [];
    let fire = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { fire = cb; }
      observe(e: Element) { observed.push(e); }
      disconnect() {}
    });
    try {
      const sizes = { sw: 100 };
      const el = box({ sh: 20, ch: 20, cw: 100 });
      Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => sizes.sw });
      el.innerHTML = '<math></math> and <math></math>';
      scrollStop('Item 1', undefined, 'x')(el);
      expect(observed).toEqual([el, ...el.children]);
      sizes.sw = 400;
      fire();
      expect(attrs(el)).toEqual(['0', 'region', 'Item 1']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('with no label, an overflowing box is a bare Tab stop: no role, no name', () => {
    const el = box({ sh: 20, ch: 20, sw: 900, cw: 200 });
    scrollStop(null, undefined, 'x')(el);
    expect(attrs(el)).toEqual(['0', null, null]);
    const fits = box({ sh: 20, ch: 20, sw: 200, cw: 200 });
    fits.tabIndex = 0;
    scrollStop(null, undefined, 'x')(fits);
    expect(attrs(fits)).toEqual([null, null, null]);
  });

  it('inside a label, a click on the Tab stop goes to the control, once', () => {
    const label = document.body.appendChild(document.createElement('label'));
    const input = label.appendChild(document.createElement('input'));
    input.type = 'checkbox';
    const el = label.appendChild(box({ sh: 20, ch: 20, sw: 900, cw: 200 }));
    const off = scrollStop(null, undefined, 'x')(el);
    const click = () => { const e = new MouseEvent('click', { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; };
    expect([click(), input.checked, document.activeElement === input]).toEqual([true, true, true]);
    expect([click(), input.checked]).toEqual([true, false]);
    input.disabled = true;
    expect([click(), input.checked]).toEqual([true, false]);
    off?.();
    expect(click()).toBe(false);   // the listener is gone
  });

  it('outside a label, or while the text fits, a click is left alone', () => {
    const el = box({ sh: 20, ch: 20, sw: 900, cw: 200 });
    scrollStop('Item 2', undefined, 'x')(el);
    const e = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    const label = document.body.appendChild(document.createElement('label'));
    const input = label.appendChild(document.createElement('input'));
    input.type = 'checkbox';
    const fits = label.appendChild(box({ sh: 20, ch: 20, sw: 200, cw: 200 }));
    scrollStop(null, undefined, 'x')(fits);
    const e2 = new MouseEvent('click', { bubbles: true, cancelable: true });
    fits.dispatchEvent(e2);
    expect([e2.defaultPrevented, input.checked]).toEqual([false, true]);   // the label itself ticks it
  });

  it('a drag that selected text is no click on the answer; a plain click and a double click are', () => {
    const label = document.body.appendChild(document.createElement('label'));
    const input = label.appendChild(document.createElement('input'));
    input.type = 'checkbox';
    const el = label.appendChild(box({ sh: 20, ch: 20, sw: 900, cw: 200 }));
    el.textContent = 'a long text';
    scrollStop(null, undefined, 'x')(el);
    const click = (detail: number) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, detail });
      el.dispatchEvent(e);
      return [e.defaultPrevented, input.checked];
    };
    getSelection()!.removeAllRanges();
    expect(click(1)).toEqual([true, true]);      // nothing selected
    getSelection()!.collapse(el.firstChild, 2);
    expect(click(1)).toEqual([true, false]);     // a caret is no selection
    getSelection()!.selectAllChildren(el);
    expect(getSelection()!.type).toBe('Range');
    expect(click(1)).toEqual([false, false]);    // the drag: left to the label
    expect(click(2)).toEqual([true, true]);      // a double click selects a word, and still counts
    getSelection()!.removeAllRanges();
  });
});

describe('scrollStop: gate review', () => {
  it('a click on a link inside the Tab stop follows the link, as on a plain label', () => {
    const label = document.body.appendChild(document.createElement('label'));
    const input = label.appendChild(document.createElement('input'));
    input.type = 'radio';
    const el = label.appendChild(box({ sh: 20, ch: 20, sw: 900, cw: 200 }));
    const a = el.appendChild(document.createElement('a'));
    a.href = '#made-up';
    const inner = a.appendChild(document.createElement('span'));
    scrollStop(null, undefined, 'x')(el);
    const e = new MouseEvent('click', { bubbles: true, cancelable: true });
    inner.dispatchEvent(e);
    expect([e.defaultPrevented, input.checked]).toEqual([false, false]);
    // The text beside the link still picks the answer.
    const beside = el.appendChild(document.createElement('span'));
    const e2 = new MouseEvent('click', { bubbles: true, cancelable: true });
    beside.dispatchEvent(e2);
    expect([e2.defaultPrevented, input.checked]).toEqual([true, true]);
  });

  it('a link around the whole answer, outside the box, does not stop the hand-off', () => {
    const outer = document.body.appendChild(document.createElement('a'));
    const label = outer.appendChild(document.createElement('label'));
    const input = label.appendChild(document.createElement('input'));
    input.type = 'radio';
    const el = label.appendChild(box({ sh: 20, ch: 20, sw: 900, cw: 200 }));
    scrollStop(null, undefined, 'x')(el);
    const e = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    expect([e.defaultPrevented, input.checked]).toEqual([true, true]);
  });
});
