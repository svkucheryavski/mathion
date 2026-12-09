import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import ItemRow from '../components/editor/ItemRow.svelte';
import ItemMark from '../components/course/ItemMark.svelte';
import type { AdminTreeItem } from '../lib/types';
import { mark } from './support/mark';

const item = (over: Partial<AdminTreeItem> = {}): AdminTreeItem => ({
  id: 1, sequence_id: 9, title: 'Pop quiz', slug: 'pop-quiz', order: 1,
  type: 'quiz', content_md: null, content_html: null, video_url: null,
  script_url: null, questions_count: 3, change: mark(), ...over,
});

let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; document.body.innerHTML = ''; });

function mountRow(over: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = $state({
    item: item(), index: 1, canStructure: true, canReorderUp: true,
    canReorderDown: true, busy: false,
    onMoveUp: vi.fn(), onMoveDown: vi.fn(), onOpen: vi.fn(), onDelete: vi.fn(), ...over,
  });
  const cmp = mount(ItemRow, { target, props });
  cleanup = () => unmount(cmp);
  return { target, props };
}
const count = (t: HTMLElement) => t.querySelector('[data-testid="item-question-count"]');
/** The title as seen: without the hidden type prefix. */
const seenTitle = (t: HTMLElement) => { const c = t.querySelector('.item-title')!.cloneNode(true) as HTMLElement; c.querySelector('.vh')?.remove(); return c.textContent; };

it('a quiz item row shows its questions_count (plural)', () => {
  const { target } = mountRow({ item: item({ questions_count: 3 }) });
  flushSync();
  expect(count(target)?.textContent?.trim()).toBe('3 questions');
});

it('a single-question quiz uses the singular noun', () => {
  const { target } = mountRow({ item: item({ questions_count: 1 }) });
  flushSync();
  expect(count(target)?.textContent?.trim()).toBe('1 question');
});

it('a zero-question quiz still renders the count (plural)', () => {
  const { target } = mountRow({ item: item({ questions_count: 0 }) });
  flushSync();
  expect(count(target)?.textContent?.trim()).toBe('0 questions');
});

it('non-quiz item types do NOT render a question count', () => {
  const { target } = mountRow({ item: item({ type: 'static_page', questions_count: 0 }) });
  flushSync();
  expect(count(target)).toBeNull();
});

it('the count updates reactively when questions_count changes (the post-delete refresh path)', () => {
  const { target, props } = mountRow({ item: item({ questions_count: 3 }) });
  flushSync();
  expect(count(target)?.textContent?.trim()).toBe('3 questions');
  props.item = item({ questions_count: 2 });   // loadAdminTree refresh replaces the item prop
  flushSync();
  expect(count(target)?.textContent?.trim()).toBe('2 questions');
});

// Slice-5a T6: ItemMark replaces the emoji glyph; four fixed icon slots.
const slot = (t: HTMLElement, glyph: string) => t.querySelector<HTMLButtonElement>(`.actions button[data-glyph="${glyph}"]`)!;
const EMOJI = /\p{Extended_Pictographic}/u;

describe('ItemRow — 3b treatment (T6)', () => {
  it('leads with a not-yet ItemMark of the item type and carries no emoji', () => {
    const { target } = mountRow({ item: item({ type: 'video' }) });
    flushSync();
    const mark = target.querySelector('.item-row > .item-mark')!;
    expect(mark.classList.contains('not-yet')).toBe(true);
    expect(target.querySelector('.glyph')).toBeNull();
    expect(EMOJI.test(target.textContent ?? '')).toBe(false);
  });

  it('title, and for a quiz the faint separator + mono count', () => {
    const { target } = mountRow();
    flushSync();
    expect(seenTitle(target)).toBe('Pop quiz');
    expect(target.querySelector('.sep')!.getAttribute('aria-hidden')).toBe('true');
    expect(count(target)!.classList.contains('mono')).toBe(true);
  });

  it('four slots in order ↑ ↓ open delete, named after the item', () => {
    const { target } = mountRow();
    flushSync();
    const slots = [...target.querySelectorAll<HTMLButtonElement>('.actions button')];
    expect(slots.map((b) => b.dataset.glyph)).toEqual(['up', 'down', 'pencil', 'trash']);
    expect(slots.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Move item up: Pop quiz', 'Move item down: Pop quiz', 'Open Pop quiz', 'Delete Pop quiz',
    ]);
    expect(slots.map((b) => b.title)).toEqual(['Move up', 'Move down', 'Open', 'Delete']);
    expect(slots.every((b) => !b.disabled)).toBe(true);
  });

  it('the only item shows no arrows (owner, 2026-12-09)', () => {
    const { target } = mountRow({ canReorderUp: false, canReorderDown: false });
    flushSync();
    expect(target.querySelector('[data-glyph="up"]')).toBeNull();
    expect(target.querySelector('[data-glyph="down"]')).toBeNull();
    expect(target.querySelector('[data-glyph="pencil"]')).not.toBeNull();
  });

  it('a first or last item keeps both arrows, the blocked one disabled with its reason', () => {
    let { target } = mountRow({ canReorderUp: false });
    flushSync();
    expect(slot(target, 'up').disabled).toBe(true);
    expect(slot(target, 'up').title).toBe('Move up — already first');
    expect(slot(target, 'down').disabled).toBe(false);
    cleanup?.(); cleanup = null; target.remove();
    ({ target } = mountRow({ canReorderDown: false }));
    flushSync();
    expect(slot(target, 'down').disabled).toBe(true);
    expect(slot(target, 'down').title).toBe('Move down — already last');
    expect(slot(target, 'up').disabled).toBe(false);
  });

  it('the mark is the item\'s own type (compared with a standalone ItemMark)', () => {
    for (const type of ['quiz', 'video'] as const) {
      const { target } = mountRow({ item: item({ type }) });
      flushSync();
      const ref = document.createElement('div');
      const m = mount(ItemMark, { target: ref, props: { type, state: 'not-yet' } });
      flushSync();
      expect(target.querySelector('.item-row > .item-mark')!.outerHTML).toBe(ref.querySelector('.item-mark')!.outerHTML);
      unmount(m);
      cleanup?.(); cleanup = null; document.body.innerHTML = '';
    }
  });

  it('with no title and no slug: "(item N)" visibly, slot names end in the plain placeholder', () => {
    const { target } = mountRow({ item: item({ title: '', slug: '' }), index: 2 });
    flushSync();
    expect(seenTitle(target)).toBe('(item 2)');
    expect([...target.querySelectorAll('.actions button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Move item up: item 2', 'Move item down: item 2', 'Open item 2', 'Delete item 2',
    ]);
  });

  it('busy disables Open and the trash; the arrows stay focusable, blocked, and ignore presses (Task 17)', () => {
    const onMoveUp = vi.fn(), onMoveDown = vi.fn();
    const { target } = mountRow({ busy: true, onMoveUp, onMoveDown });
    flushSync();
    expect(slot(target, 'pencil').disabled).toBe(true);
    expect(slot(target, 'trash').disabled).toBe(true);
    for (const b of [slot(target, 'up'), slot(target, 'down')]) {
      expect(b.disabled).toBe(false);
      expect(b.getAttribute('aria-disabled')).toBe('true');
      b.click();
    }
    expect(onMoveUp).not.toHaveBeenCalled();
    expect(onMoveDown).not.toHaveBeenCalled();
  });

  it('busy at the end of the list: that arrow stays natively disabled (Task 17)', () => {
    const { target } = mountRow({ busy: true, canReorderUp: false });
    flushSync();
    expect(slot(target, 'up').disabled).toBe(true);
  });

  it('a press begun while busy does not move the item when it ends after (Codex, Task 17)', () => {
    const onMoveUp = vi.fn(), onMoveDown = vi.fn();
    const { target, props } = mountRow({ busy: true, onMoveUp, onMoveDown });
    flushSync();
    slot(target, 'up').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    slot(target, 'down').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    props.busy = false; flushSync();
    slot(target, 'up').click();
    slot(target, 'down').click();
    expect(onMoveUp).not.toHaveBeenCalled();
    expect(onMoveDown).not.toHaveBeenCalled();
    slot(target, 'down').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    slot(target, 'down').click();
    expect(onMoveDown).toHaveBeenCalledTimes(1);
  });

  it('a mouse press on up and a Space press on down, begun while busy, do not move the item (Codex, Task 17)', () => {
    const onMoveUp = vi.fn(), onMoveDown = vi.fn();
    const { target, props } = mountRow({ busy: true, onMoveUp, onMoveDown });
    flushSync();
    slot(target, 'up').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    slot(target, 'down').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    props.busy = false; flushSync();
    slot(target, 'up').click();
    slot(target, 'down').click();
    expect(onMoveUp).not.toHaveBeenCalled();
    expect(onMoveDown).not.toHaveBeenCalled();
  });

  it('the arrows carry ids from the item id (Task 17)', () => {
    const { target, props } = mountRow();
    flushSync();
    expect(slot(target, 'up').id).toBe(`item-${props.item.id}-up`);
    expect(slot(target, 'down').id).toBe(`item-${props.item.id}-down`);
  });

  it('each enabled slot calls its handler', () => {
    const onMoveUp = vi.fn(), onMoveDown = vi.fn(), onOpen = vi.fn(), onDelete = vi.fn();
    const { target } = mountRow({ onMoveUp, onMoveDown, onOpen, onDelete });
    flushSync();
    slot(target, 'up').click();
    slot(target, 'down').click();
    slot(target, 'pencil').click();
    slot(target, 'trash').click();
    expect([onMoveUp, onMoveDown, onOpen, onDelete].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1]);
  });
});

describe('ItemRow — Slice-5c T3', () => {
  it('no slug in the row', () => {
    const { target } = mountRow();
    flushSync();
    expect(target.querySelector('.item-slug')).toBeNull();
    expect(target.textContent).not.toContain('/');
  });

  it('canStructure false (published / archived): ✎ only — no ↑ ↓ trash', () => {
    const { target } = mountRow({ canStructure: false });
    flushSync();
    const labels = [...target.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual([expect.stringMatching(/^Open /)]);
  });

  it('canStructure true: ↑ ↓ ✎ trash in that order', () => {
    const { target } = mountRow();
    flushSync();
    const glyphs = [...target.querySelectorAll('button')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs).toEqual(['up', 'down', 'pencil', 'trash']);
  });
});

it('the title is read with its type first, as hidden text', () => {
  const { target } = mountRow({ item: item({ type: 'static_page', title: 'Intro' }) });
  // Inside the title span, so VoiceOver reads "Page: Intro" as one stop.
  expect(target.querySelector('.item-title .vh')?.textContent).toBe('Page: ');
  expect(target.querySelector('.item-title')?.textContent).toBe('Page: Intro');
});

describe('ItemRow — the name opens the item', () => {
  const name = (t: HTMLElement) => t.querySelector<HTMLElement>('.item-title')!;

  it('clicking the name calls onOpen once', () => {
    const onOpen = vi.fn();
    const { target } = mountRow({ onOpen });
    name(target).click();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('clicking the name while busy does nothing', () => {
    const onOpen = vi.fn();
    const { target } = mountRow({ onOpen, busy: true });
    name(target).click();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('in a published version the name still opens', () => {
    const onOpen = vi.fn();
    const { target } = mountRow({ onOpen, canStructure: false });
    name(target).click();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('selecting the name\'s text does not open the item', () => {
    const onOpen = vi.fn();
    const { target } = mountRow({ onOpen });
    const range = document.createRange();
    range.selectNodeContents(name(target));
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    name(target).click();
    sel.removeAllRanges();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('the name is not focusable and has no role', () => {
    const { target } = mountRow();
    const n = name(target);
    expect(n.tagName).toBe('SPAN');
    expect(n.hasAttribute('tabindex')).toBe(false);
    expect(n.hasAttribute('role')).toBe(false);
  });
});
