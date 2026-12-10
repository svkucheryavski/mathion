import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import HoverListBox from '../components/superuser/HoverListBox.svelte';
import { HoverList } from '../lib/hoverList.svelte';
import { settle } from './support/settle';

// The shared hover list with anchors that are not the Users page's chips (co-admins Task 10).
let list: HoverList;
let target: HTMLElement;
let cmp: ReturnType<typeof mount> | null;
const tip = () => document.querySelector<HTMLElement>('.u-tip');
const hover = (el: HTMLElement) => { el.dispatchEvent(new MouseEvent('mouseenter')); flushSync(); };
const press = (el: HTMLElement, type: 'mousedown' | 'mouseup') => { el.dispatchEvent(new MouseEvent(type, { bubbles: true })); flushSync(); };
const key = (k: string) => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k })); flushSync(); };
const win = (type: 'scroll' | 'resize') => { window.dispatchEvent(new Event(type)); flushSync(); };

function anchor(text: string): { el: HTMLElement; off: () => void } {
  const el = document.createElement('span');
  el.dataset.tip = text;
  el.tabIndex = 0;
  target.appendChild(el);
  return { el, off: list.anchor(el) };
}

beforeEach(() => {
  list = new HoverList();
  target = document.createElement('div');
  document.body.appendChild(target);
  cmp = mount(HoverListBox, { target, props: { list } });
  flushSync();
});
afterEach(() => {
  if (cmp) unmount(cmp);
  vi.useRealTimers();
  document.body.innerHTML = '';
});

it('an anchor with no chip class opens its list on hover', () => {
  const a = anchor('- Anna Holm\n- Ole Dahl');
  expect(tip()).toBeNull();
  a.el.dispatchEvent(new MouseEvent('mouseenter')); flushSync();
  expect(tip()?.textContent).toBe('- Anna Holm\n- Ole Dahl');
});

it('an anchor with no chip class under the open list takes over when the pointer reaches it', () => {
  const a = anchor('- Anna Holm');
  const b = anchor('- Ole Dahl');
  a.el.dispatchEvent(new MouseEvent('mouseenter')); flushSync();
  const t = tip()!;
  t.dispatchEvent(new MouseEvent('mouseenter'));
  const had = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [t, b.el] });
  try {
    t.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 10 })); flushSync();
  } finally {
    if (had) Object.defineProperty(document, 'elementsFromPoint', had); else delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
  }
  expect(tip()?.textContent).toBe('- Ole Dahl');
});

it('an anchor taken off takes its open list with it', () => {
  const a = anchor('- Anna Holm');
  a.el.dispatchEvent(new MouseEvent('mouseenter')); flushSync();
  expect(tip()).not.toBeNull();
  a.off(); flushSync();
  expect(tip()).toBeNull();
});

it('an anchor taken off no longer opens its list', () => {
  const a = anchor('- Anna Holm');
  a.off();
  a.el.dispatchEvent(new MouseEvent('mouseenter')); flushSync();
  expect(tip()).toBeNull();
  a.el.focus(); flushSync();
  expect(tip()).toBeNull();
});

it('keyboard focus keeps the list through a window scroll; after Escape the scroll does not bring it back', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  win('scroll');
  expect(tip()?.textContent).toBe('- Anna Holm');
  key('Escape');
  expect(tip()).toBeNull();
  win('scroll');
  expect(tip()).toBeNull();
});

it('a key other than Escape keeps the open list', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  key('ArrowDown');
  expect(tip()?.textContent).toBe('- Anna Holm');
});

it.each(['scroll', 'resize'] as const)('a window %s closes a hovered list', (type) => {
  hover(anchor('- Anna Holm').el);
  expect(tip()).not.toBeNull();
  win(type);
  expect(tip()).toBeNull();
});

it('a focus that is not keyboard focus does not keep the list through a scroll', () => {
  const a = anchor('- Anna Holm');
  a.el.matches = () => false;
  a.el.focus(); flushSync();
  expect(tip()).not.toBeNull();
  win('scroll');
  expect(tip()).toBeNull();
});

it('the blur of another anchor leaves the open list', () => {
  const a = anchor('- Anna Holm');
  const b = anchor('- Ole Dahl');
  a.el.focus(); flushSync();
  hover(b.el);
  a.el.blur(); flushSync();
  expect(tip()?.textContent).toBe('- Ole Dahl');
});

it('a press released on the list is over: the next blur closes the list', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  press(tip()!, 'mousedown');
  press(tip()!, 'mouseup');
  a.el.blur(); flushSync();
  expect(tip()).toBeNull();
});

it('a press dragged off the list is over: the next blur closes the list', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  press(tip()!, 'mousedown');
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).not.toBeNull();
  a.el.blur(); flushSync();
  expect(tip()).toBeNull();
});

it('a press ended by Escape is over: the next blur closes the list', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  press(tip()!, 'mousedown');
  key('Escape');
  a.el.blur(); a.el.focus(); flushSync();
  expect(tip()).not.toBeNull();
  a.el.blur(); flushSync();
  expect(tip()).toBeNull();
});

it('a focus cancels the close that a mouse-out started', () => {
  vi.useFakeTimers();
  const a = anchor('- Anna Holm');
  const b = anchor('- Ole Dahl');
  b.el.matches = () => false;
  hover(a.el);
  a.el.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  b.el.focus(); flushSync();
  vi.advanceTimersByTime(200); flushSync();
  expect(tip()?.textContent).toBe('- Ole Dahl');
});

it('taking the box away cancels a pending close', () => {
  vi.useFakeTimers();
  const a = anchor('- Anna Holm');
  hover(a.el);
  a.el.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(vi.getTimerCount()).toBe(1);
  unmount(cmp!); cmp = null;
  expect(vi.getTimerCount()).toBe(0);
});

it('placing the list again on the same anchor keeps its scroll position', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  tip()!.scrollTop = 40;
  win('resize');
  expect(tip()!.scrollTop).toBe(40);
});

it('a closed list does not come back with follow()', async () => {
  const a = anchor('- Anna Holm');
  hover(a.el);
  key('Escape');
  list.follow();
  await settle();
  expect(tip()).toBeNull();
});

// A press on the list moves focus to the list box, as a mouse press does.
function pressList(): void {
  press(tip()!, 'mousedown');
  tip()!.focus(); flushSync();
  press(tip()!, 'mouseup');
}

it('a press on the list of a keyboard-focused anchor hands focus back to it when the list closes, list closed', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  pressList();
  expect(tip()).not.toBeNull();
  const focus = vi.spyOn(a.el, 'focus');
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).toBe(a.el);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true, focusVisible: true });
  win('scroll');
  expect(tip()).toBeNull();
});

it('Escape after a press on the list hands focus back to the keyboard-focused anchor', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  pressList();
  key('Escape');
  expect(tip()).toBeNull();
  expect(document.activeElement).toBe(a.el);
});

it('a press on a hovered list does not move focus to its anchor when the list closes', () => {
  const a = anchor('- Anna Holm');
  hover(a.el);
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).not.toBe(a.el);
});

it('focus moved on after a press on the list stays where it went when the list closes', () => {
  const a = anchor('- Anna Holm');
  const other = document.createElement('button');
  target.appendChild(other);
  a.el.focus(); flushSync();
  pressList();
  other.focus(); flushSync();
  key('Escape');
  expect(document.activeElement).toBe(other);
});

it('after a press on the list, tabbing on through another anchor does not pull focus back', () => {
  const a = anchor('- Anna Holm');
  const b = anchor('- Ole Dahl');
  a.el.focus(); flushSync();
  pressList();
  b.el.focus(); flushSync();
  expect(tip()?.textContent).toBe('- Ole Dahl');
  b.el.blur(); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).not.toBe(a.el);
});

it('a press on the list that leaves focus on the anchor does not pull it back when Tab moves on', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  press(tip()!, 'mousedown');
  press(tip()!, 'mouseup');
  a.el.blur(); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).not.toBe(a.el);
});

it('a press on a hovered anchor\'s list hands focus back to the anchor the keyboard is on', () => {
  const a = anchor('- Anna Holm');
  const b = anchor('- Ole Dahl');
  a.el.focus(); flushSync();
  hover(b.el);
  expect(tip()?.textContent).toBe('- Ole Dahl');
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).toBe(a.el);
});

it('the hand-back works again on the next press on the same anchor\'s list', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(document.activeElement).toBe(a.el);
  hover(a.el);
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).toBe(a.el);
});

it('after Escape, a press on the anchor\'s hovered list still hands focus back to it', () => {
  const a = anchor('- Anna Holm');
  a.el.focus(); flushSync();
  key('Escape');
  hover(a.el);
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).toBe(a.el);
});

it('an anchor the keyboard has left does not get focus back from a later press on its list', () => {
  const a = anchor('- Anna Holm');
  const other = document.createElement('button');
  target.appendChild(other);
  a.el.focus(); flushSync();
  other.focus(); flushSync();
  hover(a.el);
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).not.toBe(a.el);
});

it('a press on the list of a mouse-focused anchor does not hand focus back to it', () => {
  const a = anchor('- Anna Holm');
  a.el.matches = () => false;
  a.el.focus(); flushSync();
  pressList();
  tip()!.dispatchEvent(new MouseEvent('mouseleave')); flushSync();
  expect(tip()).toBeNull();
  expect(document.activeElement).not.toBe(a.el);
});
