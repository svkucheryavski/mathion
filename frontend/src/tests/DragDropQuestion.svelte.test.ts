import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { fakeSizes, fakeWideAndFraction, realSizes, stopAttrs } from './support/fakeSizes';
import { mount, unmount, flushSync, tick } from 'svelte';
import DragDrop from '../components/items/quiz/DragDropQuestion.svelte';
import type { Answer, BoardKeyItem, DragDropQuestion, StudentBoard } from '../lib/types';
import type { Placements } from '../lib/dnd/board';

const Z1 = 'zleft0000';
const Z2 = 'zright000';
const IA = 'ialpha000';
const IB = 'ibeta0000';

function board(over: Partial<StudentBoard> = {}): StudentBoard {
  return {
    frame: { width: 400, height: 200 },
    background: { url: '/assets/made-up-map.png', description: 'A made-up map' },
    zones: [
      { key: Z1, number: 1, label: 'Left', description: '', x: 0, y: 0, w: 5000, h: 10000 },
      { key: Z2, number: 2, label: '', description: 'Right half', x: 5000, y: 0, w: 5000, h: 10000 },
    ],
    items: [
      { key: IA, text_html: 'Alpha' },
      { key: IB, text_html: 'Beta' },
    ],
    one_per_zone: false,
    show_labels: true,
    show_borders: true,
    ...over,
  };
}

function question(b: StudentBoard = board()): DragDropQuestion {
  return { id: 9, order: 1, type: 'drag_and_drop', text_md: '', text_html: '<p>Place the words.</p>', board: b };
}

type Props = {
  question: DragDropQuestion;
  value: Answer | undefined;
  onanswer: (a: Placements) => void;
  disabled: boolean;
  boardKey: BoardKeyItem[] | null;
};

let host: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let props: Props;
let onanswer: ReturnType<typeof vi.fn>;

/** Mount with QuizItem's contract: `onanswer` feeds the value back in. */
function render(over: Partial<Omit<Props, 'onanswer'>> = {}): HTMLDivElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  onanswer = vi.fn((a: Placements) => { props.value = a; });
  const reactive = $state<Props>({
    question: question(),
    value: undefined,
    onanswer: (a: Placements) => onanswer(a),
    disabled: false,
    boardKey: null,
    ...over,
  });
  props = reactive;
  component = mount(DragDrop, { target: host, props: reactive });
  flushSync();
  stubRect();
  return host;
}

function stubRect(rect = { left: 0, top: 0, width: 400, height: 200 }): void {
  const el = host.querySelector<HTMLElement>('.dnd-board')!;
  el.getBoundingClientRect = () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect;
}

afterEach(() => {
  if (component) { unmount(component); component = null; }
  if (host?.parentNode) host.parentNode.removeChild(host);
});

const one = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const all = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const item = (key: string) => one<HTMLButtonElement>(`button.dnd-item[data-key="${key}"]`);
const chip = (key: string) => one<HTMLButtonElement>(`button.dnd-chip[data-key="${key}"]`);
const zoneEl = (key: string) => one(`.dnd-zone[data-key="${key}"]`)!;
const live = () => one('.dnd-live')!.textContent;

function click(el: Element, x = 0, y = 0, detail = 1): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail }));
  flushSync();
}
/** Sends a keydown; true when the component prevented it. */
function key(el: Element, k: string, shift = false, more: KeyboardEventInit = {}): boolean {
  const e = new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true, ...more });
  el.dispatchEvent(e);
  flushSync();
  return e.defaultPrevented;
}
async function settle(): Promise<void> {
  flushSync();
  await tick();
  flushSync();
}

describe('DragDropQuestion: the board', () => {
  it("draws the box with the frame's ratio", () => {
    render();
    expect(one('.dnd-board')!.getAttribute('style')).toContain('aspect-ratio: 400 / 200');
  });

  it('names a zone with an invisible-only label as no label, in its tag and its spoken name', () => {
    const zones = [
      { key: Z1, number: 1, label: '\u200b', description: '\u2060', x: 0, y: 0, w: 5000, h: 10000 },
      { key: Z2, number: 2, label: '\u200bRight\u200b', description: '', x: 5000, y: 0, w: 5000, h: 10000 },
    ];
    render({ question: question(board({ zones })) });
    expect(zoneEl(Z1).querySelector('.dnd-tag')!.textContent).toBe('Zone 1');
    expect(zoneEl(Z2).querySelector('.dnd-tag')!.textContent).toBe('Zone 2, Right');
    expect(zoneEl(Z1).getAttribute('aria-label')).toBe('Zone 1, holds nothing');
  });

  it('labels show only with show_labels, but are always spoken', () => {
    render({ question: question(board({ show_labels: false })) });
    expect(one('.dnd-board')!.textContent).not.toContain('Left');
    expect(zoneEl(Z1).getAttribute('aria-label')).toMatch(/^Zone 1, Left/);
  });
});

describe('DragDropQuestion: click then click', () => {
  it('click an item, then the board, places it', () => {
    render();
    click(item(IA)!);
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    expect(live()).toBe('Alpha placed on zone 2');
  });

  it('a board click outside every zone keeps the item picked up', () => {
    const b = board();
    render({ question: question({ ...b, zones: [b.zones[0]!] }) });
    click(item(IA)!);
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('clicking the picked item again cancels', () => {
    render();
    click(item(IA)!);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
    click(item(IA)!);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a chip can be picked up and moved, even by a click on another chip', () => {
    render({ value: { [IA]: Z1, [IB]: Z2 } });
    click(chip(IA)!);
    click(chip(IB)!, 300, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2, [IB]: Z2 });
  });

  it('a click on the list puts a picked chip back', () => {
    render({ value: { [IA]: Z1 } });
    click(chip(IA)!);
    click(one('.dnd-list')!);
    expect(onanswer).toHaveBeenCalledWith({});
    expect(live()).toBe('Alpha moved back to the list');
  });

  it('one per zone sends the other item back', () => {
    render({ question: question(board({ one_per_zone: true })), value: { [IB]: Z2 } });
    click(item(IA)!);
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    expect(live()).toBe('Alpha placed on zone 2; Beta moved back to the list');
  });
});

describe('DragDropQuestion: keyboard', () => {
  it('Enter picks up and focuses zone 1', async () => {
    render();
    click(item(IA)!, 0, 0, 0);
    await settle();
    expect(document.activeElement).toBe(zoneEl(Z1));
    expect(zoneEl(Z1).getAttribute('tabindex')).toBe('0');
    expect(live()).toBe('Alpha picked up; choose a zone; Esc cancels');
  });

  it('arrows cycle the zones and Back to the list, then wrap', async () => {
    render();
    click(item(IA)!, 0, 0, 0);
    await settle();
    key(zoneEl(Z1), 'ArrowDown');
    expect(document.activeElement).toBe(zoneEl(Z2));
    key(zoneEl(Z2), 'ArrowDown');
    expect(document.activeElement).toBe(one('button.dnd-back'));
    key(one('button.dnd-back')!, 'ArrowDown');
    expect(document.activeElement).toBe(zoneEl(Z1));
    key(zoneEl(Z1), 'Tab', true);
    expect(document.activeElement).toBe(one('button.dnd-back'));
  });

  it('Enter on a zone places and focuses the chip', async () => {
    render();
    click(item(IA)!, 0, 0, 0);
    await settle();
    key(zoneEl(Z1), 'ArrowRight');
    key(zoneEl(Z2), 'Enter');
    await settle();
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    expect(document.activeElement).toBe(chip(IA));
  });

  it('Escape cancels and returns focus to the item', async () => {
    render();
    click(item(IA)!, 0, 0, 0);
    await settle();
    key(zoneEl(Z1), 'Escape');
    await settle();
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(item(IA));
    click(item(IA)!);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
    key(item(IA)!, 'Escape');
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(onanswer).not.toHaveBeenCalled();
  });
});

describe('DragDropQuestion: odd boards and values', () => {
  it('a picture that fails to load shows its description, and zones still work', () => {
    render();
    one('.dnd-board img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(one('.dnd-fallback')!.textContent).toBe('A made-up map');
    expect(one('.dnd-board img')).toBeNull();
    click(item(IA)!);
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a board without picture shows an extreme frame between 1:2 and 3:1', () => {
    render({ question: question(board({ background: null, frame: { width: 10000, height: 10 } })) });
    expect(one<HTMLElement>('.dnd-board')!.style.aspectRatio).toBe('3 / 1');
  });

  it('a board with a picture keeps even an extreme frame', () => {
    render({ question: question(board({ frame: { width: 10000, height: 10 } })) });
    expect(one<HTMLElement>('.dnd-board')!.style.aspectRatio).toBe('10000 / 10');
  });

  it('a board without picture or zones shows 4:3, as the editor does', () => {
    render({ question: question(board({ background: null, zones: [], frame: { width: 300, height: 900 } })) });
    expect(one<HTMLElement>('.dnd-board')!.style.aspectRatio).toBe('800 / 600');
  });

  it('a board without picture or zones draws and keeps every item in the list', () => {
    render({ question: question(board({ background: null, zones: [] })) });
    expect(all('.dnd-item')).toHaveLength(2);
    click(item(IA)!);
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('ignores a non-object or unknown value', () => {
    render({ value: [1] });
    expect(all('.dnd-item')).toHaveLength(2);
    expect(all('.dnd-chip')).toHaveLength(0);
    props.value = { [IA]: 'zgone0000', izzzzzzzz: Z1 };
    flushSync();
    expect(all('.dnd-item')).toHaveLength(2);
    expect(all('.dnd-chip')).toHaveLength(0);
  });

  it('a pick-up is dropped when the board locks, and stays dropped after it unlocks', () => {
    render();
    click(item(IA)!);
    props.disabled = true;
    flushSync();
    props.disabled = false;
    flushSync();
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(one('button.dnd-back')).toBeNull();
  });

  it('disabled shows placements but nothing can be picked up', () => {
    render({ value: { [IA]: Z1 }, disabled: true });
    expect(chip(IA)).not.toBeNull();
    for (const b of all('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
    click(chip(IA)!);
    expect(chip(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(onanswer).not.toHaveBeenCalled();
  });
});

describe('DragDropQuestion: rules pinned in review', () => {
  it('a placed item leaves the list and is no longer picked up', () => {
    render();
    click(item(IA)!); click(one('.dnd-board')!, 300, 100);
    expect(all('.dnd-item').map((b) => b.dataset.key)).toEqual([IB]);
    expect(chip(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(one('button.dnd-back')).toBeNull();
    expect(zoneEl(Z1).getAttribute('tabindex')).toBe('-1');
  });

  it('a click on another chip places by the pointer, not by that chip', () => {
    render({ value: { [IA]: Z1 } });
    click(item(IB)!); click(chip(IA)!, 300, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z1, [IB]: Z2 });
  });

  it('clicking the picked chip again cancels, wherever the pointer is', () => {
    render({ value: { [IA]: Z1 } });
    click(chip(IA)!, 300, 100);
    expect(chip(IA)!.getAttribute('aria-pressed')).toBe('true');
    click(chip(IA)!, 300, 100);
    expect(chip(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a list click ends the pick-up of an unplaced item and sends nothing', () => {
    render();
    click(item(IA)!); click(item(IB)!);
    expect(onanswer).not.toHaveBeenCalled();
    expect(all('[aria-pressed="true"]')).toHaveLength(0);
    expect(one('button.dnd-back')).toBeNull();
  });

  it('keyboard: Back to the list puts a picked chip back and focuses its list item', async () => {
    render({ value: { [IA]: Z1 } });
    click(chip(IA)!, 0, 0, 0); await settle();
    expect(document.activeElement).toBe(zoneEl(Z1));
    key(zoneEl(Z1), 'ArrowUp');
    expect(document.activeElement).toBe(one('button.dnd-back'));
    click(one('button.dnd-back')!, 0, 0, 0); await settle();
    expect(onanswer).toHaveBeenCalledWith({});
    expect(live()).toBe('Alpha moved back to the list');
    expect(document.activeElement).toBe(item(IA));
  });

  it('keyboard: Tab and the side arrows move, Space places, handled keys are prevented', async () => {
    render();
    expect(key(zoneEl(Z1), 'ArrowDown')).toBe(false);
    click(item(IA)!, 0, 0, 0); await settle();
    expect(key(zoneEl(Z1), 'Tab')).toBe(true);
    expect(document.activeElement).toBe(zoneEl(Z2));
    expect(key(zoneEl(Z2), 'ArrowLeft')).toBe(true);
    expect(document.activeElement).toBe(zoneEl(Z1));
    expect(key(zoneEl(Z1), 'ArrowRight')).toBe(true);
    expect(document.activeElement).toBe(zoneEl(Z2));
    expect(key(zoneEl(Z2), 'a')).toBe(false);
    expect(key(zoneEl(Z2), ' ')).toBe(true); await settle();
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('keyboard: Escape works on the picked button only, and is prevented there', () => {
    render();
    click(item(IA)!);
    expect(key(item(IB)!, 'Escape')).toBe(false);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
    expect(key(item(IA)!, 'Escape')).toBe(true);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
  });

  it('keyboard: keys with Ctrl, Cmd or Alt are left to the browser', async () => {
    render();
    click(item(IA)!, 0, 0, 0); await settle();
    expect(key(zoneEl(Z1), 'ArrowDown', false, { ctrlKey: true })).toBe(false);
    expect(key(zoneEl(Z1), 'ArrowLeft', false, { metaKey: true })).toBe(false);
    expect(key(zoneEl(Z1), 'Enter', false, { altKey: true })).toBe(false);
    expect(document.activeElement).toBe(zoneEl(Z1));
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('the mouse moves no focus', async () => {
    render({ value: { [IB]: Z1 } });
    const still = async () => { await settle(); expect(document.activeElement).toBe(document.body); };
    click(item(IA)!); await still();
    click(item(IA)!); await still();
    click(chip(IB)!); await still();
    click(one('.dnd-list')!); await still();
    click(item(IA)!); click(one('.dnd-board')!, 300, 100); await still();
  });

  it('a mouse click that removes the focused button keeps focus on the moved item', async () => {
    render({ value: { [IA]: Z1 } });
    click(chip(IA)!);
    flushSync();
    one<HTMLButtonElement>('button.dnd-back')!.focus();
    click(one('button.dnd-back')!);
    await settle();
    expect(onanswer).toHaveBeenCalledWith({});
    expect(document.activeElement).toBe(item(IA));
  });

  it('draws the zones where the board puts them, with labels, borders and what they hold', () => {
    const b = board();
    render({ question: question({ ...b, items: [{ key: IA, text_html: 'A &amp; <code>b</code>' }, b.items[1]!] }), value: { [IA]: Z2 } });
    const z2 = zoneEl(Z2);
    expect(z2.getAttribute('role')).toBe('button');
    expect(z2.getAttribute('tabindex')).toBe('-1');
    expect([z2.style.left, z2.style.top, z2.style.width, z2.style.height]).toEqual(['50%', '0%', '50%', '100%']);
    expect(z2.classList.contains('bordered')).toBe(true);
    expect(z2.getAttribute('aria-label')).toBe('Zone 2, Right half, holds: A & b');
    expect(zoneEl(Z1).textContent).toContain('Zone 1, Left');
    const stack = chip(IA)!.parentElement!;
    expect(stack.closest('.dnd-zone')).toBeNull();
    expect([stack.style.left, stack.style.top, stack.style.width, stack.style.minHeight]).toEqual(['50%', '0%', '50%', '100%']);
    expect(chip(IA)!.innerHTML.replace(/<!---->/g, '')).toBe('A &amp; <code>b</code>');
    expect(one('.dnd-board img')!.getAttribute('alt')).toBe('A made-up map');
    expect(one('.dnd-live')!.getAttribute('aria-live')).toBe('polite');
    const group = one('[role="group"]')!;
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent).toBe('Place the words.');
  });

  it('without show_borders the zones have no border class', () => {
    render({ question: question(board({ show_borders: false })) });
    expect(zoneEl(Z1).classList.contains('bordered')).toBe(false);
  });

  it("a keyboard press on another chip places the picked item in that chip's zone", async () => {
    render({ value: { [IB]: Z2 } });
    click(item(IA)!); click(chip(IB)!, 0, 0, 0); await settle();
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2, [IB]: Z2 });
    expect(document.activeElement).toBe(chip(IA));
  });

  it('the answer key locks the board', () => {
    render({ value: { [IA]: Z1 }, boardKey: [] });
    for (const b of all('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('a held Enter does not place', async () => {
    render();
    click(item(IA)!, 0, 0, 0); await settle();
    expect(key(zoneEl(Z1), 'Enter', false, { repeat: true })).toBe(true);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a picked item that leaves the board is no longer picked up', async () => {
    render();
    click(item(IA)!);
    props.question = question(board({ items: [{ key: IB, text_html: 'Beta' }] })); await settle();
    expect(one('button.dnd-back')).toBeNull();
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a press without a pointer position on a zone places there', async () => {
    render();
    stubRect({ left: 40, top: 300, width: 400, height: 200 });
    click(item(IA)!); click(zoneEl(Z2), 0, 0, 0); await settle();
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    expect(document.activeElement).toBe(chip(IA));
  });

  it('a cancel clears the live text, so the next pick-up is said again', () => {
    render();
    click(item(IA)!); click(item(IA)!);
    expect(live()).toBe('');
    click(item(IA)!);
    expect(live()).toBe('Alpha picked up; choose a zone; Esc cancels');
  });
});

describe('DragDropQuestion: rules pinned in review, round 2', () => {
  it('a held Enter or Space on a chip or list item does not press it again', async () => {
    render({ value: { [IB]: Z2 } });
    expect(key(item(IA)!, 'Enter', false, { repeat: true })).toBe(true);
    expect(key(item(IA)!, ' ', false, { repeat: true })).toBe(true);
    expect(key(chip(IB)!, 'Enter', false, { repeat: true })).toBe(true);
    expect(key(item(IA)!, 'Enter')).toBe(false);
  });

  it('a press without a pointer position off every zone does nothing', () => {
    render();
    click(item(IA)!); click(one('.dnd-board')!, 0, 0, 0);
    expect(onanswer).not.toHaveBeenCalled();
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('a put-back that changes nothing clears the live text', () => {
    render();
    click(item(IA)!); click(one('.dnd-list')!);
    expect(live()).toBe('');
  });

  it('keyboard: a press on another list item puts the picked chip back and focuses it', async () => {
    render({ value: { [IA]: Z1 } });
    click(chip(IA)!);
    item(IB)!.focus();
    click(item(IB)!, 0, 0, 0); await settle();
    expect(onanswer).toHaveBeenCalledWith({});
    expect(document.activeElement).toBe(item(IA));
  });

  it('a mouse placement leaves focus alone when it is still inside the question', async () => {
    render();
    click(item(IA)!);
    zoneEl(Z2).focus();
    // Zones take no pointer hits: a real mouse click lands on the board.
    click(one('.dnd-board')!, 300, 100); await settle();
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    expect(document.activeElement).toBe(zoneEl(Z2));
  });

  it('keyboard: Escape on a zone is prevented; Enter and Space on Back to the list are left to the button', async () => {
    render();
    click(item(IA)!, 0, 0, 0); await settle();
    expect(key(one('button.dnd-back')!, 'Enter')).toBe(false);
    expect(key(one('button.dnd-back')!, ' ')).toBe(false);
    expect(onanswer).not.toHaveBeenCalled();
    expect(key(zoneEl(Z1), 'Escape')).toBe(true);
  });

  it('list items show their HTML', () => {
    const b = board();
    render({ question: question({ ...b, items: [b.items[0]!, { key: IB, text_html: 'B <code>c</code>' }] }) });
    expect(item(IB)!.innerHTML).toBe('B <code>c</code>');
  });

  it('a mouse cancel while focus is on Back to the list keeps focus on the item', async () => {
    render();
    click(item(IA)!, 0, 0, 0); await settle();
    one<HTMLButtonElement>('button.dnd-back')!.focus();
    click(item(IA)!); await settle();
    expect(one('button.dnd-back')).toBeNull();
    expect(document.activeElement).toBe(item(IA));
  });

  it('a lock that ends a pick-up clears the live text', async () => {
    render();
    click(item(IA)!);
    props.disabled = true; await settle();
    expect(live()).toBe('');
  });

  it('an item that leaves the board and comes back is not picked up any more', async () => {
    render();
    click(item(IA)!);
    props.question = question(board({ items: [{ key: IB, text_html: 'Beta' }] })); await settle();
    expect(live()).toBe('');
    props.question = question(board()); await settle();
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(one('button.dnd-back')).toBeNull();
  });
});

describe('DragDropQuestion: rules pinned in review, round 3', () => {
  it('a held Enter or Space on Back to the list presses nothing', async () => {
    render({ value: { [IA]: Z1 } });
    click(chip(IA)!, 0, 0, 0); await settle();
    key(zoneEl(Z1), 'ArrowUp');
    expect(document.activeElement).toBe(one('button.dnd-back'));
    expect(key(one('button.dnd-back')!, 'Enter', false, { repeat: true })).toBe(true);
    expect(key(one('button.dnd-back')!, ' ', false, { repeat: true })).toBe(true);
    expect(key(one('button.dnd-back')!, 'Enter')).toBe(false);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a held Enter on Back to the list of a board without zones presses nothing', async () => {
    render({ question: question(board({ zones: [] })) });
    click(item(IA)!, 0, 0, 0); await settle();
    expect(document.activeElement).toBe(one('button.dnd-back'));
    expect(key(one('button.dnd-back')!, 'Enter', false, { repeat: true })).toBe(true);
  });

  it('Escape with Ctrl, Cmd or Alt on the picked button is left to the browser', () => {
    render();
    click(item(IA)!);
    expect(key(item(IA)!, 'Escape', false, { ctrlKey: true })).toBe(false);
    expect(key(item(IA)!, 'Escape', false, { metaKey: true })).toBe(false);
    expect(key(item(IA)!, 'Escape', false, { altKey: true })).toBe(false);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
    expect(key(item(IA)!, 'Escape', true)).toBe(true);
  });

  it('the board is marked while an item is picked up', () => {
    render();
    expect(one('.dnd-board')!.classList.contains('picking')).toBe(false);
    click(item(IA)!);
    expect(one('.dnd-board')!.classList.contains('picking')).toBe(true);
    click(item(IA)!);
    expect(one('.dnd-board')!.classList.contains('picking')).toBe(false);
  });

  it('a press sent to a zone places there, even over a smaller zone', () => {
    const b = board();
    const big = { ...b.zones[0]!, w: 10000 };
    const small = { ...b.zones[1]!, x: 4000, y: 4000, w: 2000, h: 2000 };
    render({ question: question({ ...b, zones: [big, small] }) });
    click(item(IA)!);
    // A screen reader may press with real coordinates at the zone's centre.
    click(zoneEl(Z1), 200, 100, 1);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z1 });
  });
});

describe('DragDropQuestion: chip stacks grow into the board', () => {
  it('a stack in the top half hangs from its zone and grows down; in the bottom half it grows up', () => {
    const b = board();
    const top = { ...b.zones[0]!, x: 0, y: 0, w: 5000, h: 2000 };
    const bottom = { ...b.zones[1]!, x: 5000, y: 9500, w: 5000, h: 500 };
    render({ question: question({ ...b, zones: [top, bottom] }), value: { [IA]: Z1, [IB]: Z2 } });
    const up = chip(IA)!.parentElement!;
    expect([up.style.left, up.style.top, up.style.width, up.style.minHeight]).toEqual(['0%', '0%', '50%', '20%']);
    expect(up.style.bottom).toBe('');
    expect(up.style.height).toBe('');
    const down = chip(IB)!.parentElement!;
    expect([down.style.left, down.style.bottom, down.style.width, down.style.minHeight]).toEqual(['50%', '0%', '50%', '5%']);
    expect(down.style.top).toBe('');
  });
});

describe('DragDropQuestion: the 115 % zoom', () => {
  afterEach(() => { document.documentElement.style.removeProperty('--app-zoom'); });

  it('lands by the box fractions where the box is reported unzoomed (older Safari)', () => {
    // jsdom measures no zoom on the probe, as Safari before 26.4 does.
    document.documentElement.style.setProperty('--app-zoom', '1.15');
    render();
    stubRect({ left: 200, top: 300, width: 800, height: 400 });
    click(item(IA)!);
    // 45 % across and 95 % down of the board as drawn on screen (230, 345, 920 x 460).
    click(one('.dnd-board')!, 230 + 0.45 * 920, 345 + 0.95 * 460);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z1 });
  });

  it('lands by the box fractions where the box is reported zoomed (current engines)', () => {
    document.documentElement.style.setProperty('--app-zoom', '1.13');
    const real = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-zoom-probe')) return { width: 113, height: 0, left: 0, top: 0, right: 113, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      return real.call(this);
    };
    try {
      render();
      stubRect({ left: 226, top: 339, width: 904, height: 452 });
      click(item(IA)!);
      click(one('.dnd-board')!, 226 + 0.55 * 904, 339 + 0.95 * 452);
      expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    } finally {
      HTMLElement.prototype.getBoundingClientRect = real;
    }
  });
});

describe('DragDropQuestion: the board border', () => {
  afterEach(() => { document.documentElement.style.removeProperty('--app-zoom'); });

  it('measures the fractions inside the border, where the zones are drawn', () => {
    render();
    one('.dnd-board')!.style.cssText += ';border-style:solid;border-width:20px 60px 20px 20px';
    // The inner box runs 20..420 across (middle 220) and 20..220 down.
    stubRect({ left: 0, top: 0, width: 480, height: 240 });
    click(item(IA)!);
    click(one('.dnd-board')!, 215, 120);
    expect(onanswer).toHaveBeenLastCalledWith({ [IA]: Z1 });
    props.value = { [IA]: Z1 };
    flushSync();
    click(item(IB)!);
    click(one('.dnd-board')!, 230, 120);
    expect(onanswer).toHaveBeenLastCalledWith({ [IA]: Z1, [IB]: Z2 });
    props.value = { [IA]: Z1, [IB]: Z2 };
    flushSync();
    // With Beta picked up, a click on the top or bottom border band is outside every zone.
    click(chip(IB)!);
    click(one('.dnd-board')!, 100, 10);
    click(one('.dnd-board')!, 100, 230);
    expect(onanswer).toHaveBeenCalledTimes(2);
    expect(chip(IB)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('scales the border with the zoom where the box is reported zoomed', () => {
    document.documentElement.style.setProperty('--app-zoom', '1.25');
    const real = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-zoom-probe')) return { width: 125, height: 0, left: 0, top: 0, right: 125, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      return real.call(this);
    };
    try {
      render();
      one('.dnd-board')!.style.cssText += ';border-style:solid;border-width:0 0 0 40px';
      // 40 layout px of border are 50 px on screen: inner box 50..550, middle 300 (295 if unscaled).
      stubRect({ left: 0, top: 0, width: 550, height: 250 });
      click(item(IA)!);
      click(one('.dnd-board')!, 297, 125);
      expect(onanswer).toHaveBeenCalledWith({ [IA]: Z1 });
    } finally {
      HTMLElement.prototype.getBoundingClientRect = real;
    }
  });

  it('leaves the border unscaled where the box is reported unzoomed (older Safari)', () => {
    // jsdom measures no zoom on the probe, as Safari before 26.4 does.
    document.documentElement.style.setProperty('--app-zoom', '1.15');
    render();
    one('.dnd-board')!.style.cssText += ';border-style:solid;border-width:0 0 0 40px';
    // 278 on screen is 241.7 in the box's own px: inner box 40..440, middle 240 (243 if the border took the zoom).
    stubRect({ left: 0, top: 0, width: 440, height: 200 });
    click(item(IA)!);
    click(one('.dnd-board')!, 278, 115);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });
});

describe('DragDropQuestion: dragging', () => {
  let frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty('--app-zoom');
  });

  // jsdom has no PointerEvent: a MouseEvent with the pointer event's name.
  type Extra = { pointerId?: number; button?: number; buttons?: number; isPrimary?: boolean; pointerType?: string };
  function pointer(target: EventTarget, type: string, x: number, y: number, o: Extra = {}): void {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: o.button ?? 0, buttons: o.buttons ?? 0 });
    for (const k of ['pointerId', 'isPrimary', 'pointerType'] as const) {
      if (o[k] !== undefined) Object.defineProperty(e, k, { value: o[k] });
    }
    target.dispatchEvent(e);
    flushSync();
  }
  function drag(el: Element, from: [number, number], to: [number, number], end: 'pointerup' | 'pointercancel' = 'pointerup'): void {
    pointer(el, 'pointerdown', ...from);
    pointer(window, 'pointermove', ...to);
    pointer(window, end, ...to);
  }
  const ghost = () => one('.dnd-ghost');

  it('dragging an item onto a zone places it, and the click that follows picks nothing up', () => {
    render();
    drag(item(IA)!, [10, 250], [300, 100]);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
    expect(live()).toBe('Alpha placed on zone 2');
    click(chip(IA)!, 300, 100);
    expect(chip(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(ghost()).toBeNull();
  });

  it('a drag released outside every zone puts a chip back', () => {
    render({ value: { [IA]: Z1 } });
    drag(chip(IA)!, [100, 100], [300, 400]);
    expect(onanswer).toHaveBeenCalledWith({});
    expect(live()).toBe('Alpha moved back to the list');
  });

  it('a list item dragged and dropped outside every zone sends nothing', () => {
    render();
    drag(item(IA)!, [10, 250], [10, 400]);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a press that moves under 5 px is a click', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 13, 252);
    pointer(window, 'pointerup', 13, 252);
    expect(ghost()).toBeNull();
    click(item(IA)!, 13, 252);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('pointercancel puts nothing anywhere', () => {
    render({ value: { [IA]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 300, 100);
    expect(ghost()).not.toBeNull();
    expect(chip(IA)!.classList.contains('lifted')).toBe(true);
    pointer(window, 'pointercancel', 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
    expect(chip(IA)!.classList.contains('lifted')).toBe(false);
  });

  it('the floating copy shows the item and is hidden from screen readers', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 60, 250);
    expect(ghost()!.textContent).toBe('Alpha');
    expect(ghost()!.getAttribute('aria-hidden')).toBe('true');
    pointer(window, 'pointerup', 60, 250);
  });

  it('dragging near the window bottom edge scrolls the page', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    vi.stubGlobal('innerHeight', 800);
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 10, 790);
    expect(frames.length).toBeGreaterThan(0);
    frames.shift()!(0);
    expect(scrollBy).toHaveBeenCalledWith(0, 12);
    pointer(window, 'pointerup', 10, 790);
    expect(frames).toHaveLength(0);
  });

  it('under the 115 % zoom the drop lands by the box fractions and the copy follows in layout px', () => {
    document.documentElement.style.setProperty('--app-zoom', '1.15');
    render();
    stubRect({ left: 0, top: 0, width: 460, height: 230 });
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 30, 250);
    const x0 = parseFloat(ghost()!.style.left);
    pointer(window, 'pointermove', 145, 250);
    expect(parseFloat(ghost()!.style.left) - x0).toBeCloseTo(100, 5);
    pointer(window, 'pointermove', 345, 115);
    pointer(window, 'pointerup', 345, 115);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('starting a drag ends a pick-up', () => {
    render();
    click(item(IB)!);
    drag(item(IA)!, [10, 250], [300, 100]);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('false');
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('only the pointer that started the drag moves or ends it', () => {
    render();
    const send = (target: EventTarget, type: string, x: number, y: number, id: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(e, 'pointerId', { value: id });
      target.dispatchEvent(e);
      flushSync();
    };
    send(item(IA)!, 'pointerdown', 10, 250, 1);
    send(window, 'pointermove', 300, 100, 1);
    const left = ghost()!.style.left;
    send(window, 'pointermove', 50, 50, 2);
    expect(ghost()!.style.left).toBe(left);
    send(window, 'pointercancel', 50, 50, 2);
    send(window, 'pointerup', 50, 50, 2);
    expect(ghost()).not.toBeNull();
    send(window, 'pointerup', 300, 100, 1);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a mouse move with no button held ends the drag with nothing placed', async () => {
    render();
    const m = { pointerType: 'mouse', buttons: 1 };
    pointer(item(IA)!, 'pointerdown', 10, 250, m);
    pointer(window, 'pointermove', 300, 100, m);
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointermove', 310, 100, { pointerType: 'mouse', buttons: 0 });
    expect(ghost()).toBeNull();
    expect(item(IA)!.classList.contains('lifted')).toBe(false);
    pointer(window, 'pointerup', 310, 100, { pointerType: 'mouse', buttons: 0 });
    expect(onanswer).not.toHaveBeenCalled();
    // A later click comes in a later task, after the swallow flag clears.
    await new Promise((r) => setTimeout(r, 0));
    click(item(IB)!);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('a press whose pointerup was lost never becomes a drag', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'mouse', buttons: 0 });
    expect(ghost()).toBeNull();
    pointer(window, 'pointermove', 310, 100, { pointerType: 'mouse', buttons: 0 });
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 310, 100, { pointerType: 'mouse' });
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('releasing the main button while another is held ends the drag', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'mouse', buttons: 3 });
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointermove', 310, 100, { pointerType: 'mouse', buttons: 2 });
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 310, 100, { pointerType: 'mouse', button: 2 });
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('releasing another button over a zone, the main one still held, drops nothing', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'mouse', buttons: 3 });
    pointer(window, 'pointerup', 300, 100, { pointerType: 'mouse', button: 2, buttons: 1 });
    expect(onanswer).not.toHaveBeenCalled();
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointerup', 300, 100, { pointerType: 'mouse', buttons: 0 });
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a context menu during a drag ends it with nothing placed, and a still click on a zone after it places nothing', async () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'mouse', buttons: 3 });
    pointer(window, 'contextmenu', 300, 100, { button: 2, buttons: 3 });
    expect(ghost()).toBeNull();
    expect(item(IA)!.classList.contains('lifted')).toBe(false);
    await new Promise((r) => setTimeout(r, 0)); // the menu is open a while
    pointer(window, 'pointerup', 300, 100, { pointerType: 'mouse', button: 2, buttons: 1 });
    pointer(window, 'pointerup', 300, 100, { pointerType: 'mouse', buttons: 0 });
    click(one('.dnd-board')!, 300, 100);
    await new Promise((r) => setTimeout(r, 0));
    pointer(one('.dnd-board')!, 'pointerdown', 300, 100, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointerup', 300, 100, { pointerType: 'mouse', buttons: 0 });
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
    expect(item(IA)!.getAttribute('aria-pressed')).not.toBe('true');
  });

  it('after a context menu, a scroll marks no zone under the old mouse position for a card picked up meanwhile', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'contextmenu', 300, 100, { button: 2, buttons: 3 });
    click(item(IB)!);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('true');
    window.dispatchEvent(new Event('scroll'));
    flushSync();
    expect(all('.dnd-zone.over')).toHaveLength(0);
  });

  it('after a context menu, the left release over the card does not pick it up', async () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 20, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'contextmenu', 20, 250, { button: 2, buttons: 3 });
    await new Promise((r) => setTimeout(r, 0)); // the menu is open a while
    pointer(window, 'pointermove', 22, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointerup', 22, 250, { pointerType: 'mouse', buttons: 0 });
    click(item(IA)!);
    expect(item(IA)!.getAttribute('aria-pressed')).not.toBe('true');
    await new Promise((r) => setTimeout(r, 0));
    click(one('.dnd-board')!, 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a release of another button with every button up ends the drag with nothing placed', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'pen', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'pen', buttons: 1 });
    pointer(window, 'pointerup', 300, 100, { pointerType: 'pen', button: 2, buttons: 0 });
    expect(ghost()).toBeNull();
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a context menu during a touch drag keeps it (a long press can raise one)', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'touch', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'touch', buttons: 1 });
    pointer(window, 'contextmenu', 300, 100);
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointerup', 300, 100, { pointerType: 'touch', buttons: 0 });
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('each drag starts its edge scroll with one plain step', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    vi.stubGlobal('innerHeight', 800);
    render();
    for (const t of [1000, 1040]) {
      pointer(item(IA)!, 'pointerdown', 10, 250);
      pointer(window, 'pointermove', 10, 790);
      frames.shift()!(t);
      pointer(window, 'pointercancel', 10, 790);
    }
    const steps = scrollBy.mock.calls.map((c) => c[1] as number);
    expect(steps).toHaveLength(2);
    steps.forEach((v) => expect(v).toBeCloseTo(12, 6));
  });

  it('the click that follows a chorded release is not a pick-up', async () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 20, 250, { pointerType: 'mouse', buttons: 3 });
    pointer(window, 'pointermove', 20, 250, { pointerType: 'mouse', buttons: 2 });
    click(item(IA)!, 20, 250);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    await new Promise((r) => setTimeout(r, 0));
    click(item(IA)!, 20, 250);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('the window losing focus ends the drag, the copy and the scroll loop', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 10, 400);
    expect(frames).toHaveLength(1);
    window.dispatchEvent(new Event('blur'));
    flushSync();
    expect(ghost()).toBeNull();
    expect(frames).toHaveLength(0);
    pointer(window, 'pointerup', 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a pen hovering with no button held ends the drag', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'pen', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'pen', buttons: 1 });
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointermove', 310, 100, { pointerType: 'pen', buttons: 0 });
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 310, 100, { pointerType: 'pen' });
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a new press of the same pointer ends a drag whose release was lost', () => {
    render({ value: { [IA]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    expect(ghost()).not.toBeNull();
    pointer(document.body, 'pointerdown', 700, 700, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointerup', 700, 700, { pointerId: 1, pointerType: 'mouse' });
    expect(ghost()).toBeNull();
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a new press on an item after a lost release starts a fresh press on that item', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(item(IB)!, 'pointerdown', 40, 250, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    expect(ghost()).toBeNull();
    pointer(window, 'pointermove', 300, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    expect(ghost()!.textContent).toBe('Beta');
    pointer(window, 'pointerup', 300, 100, { pointerId: 1, pointerType: 'mouse' });
    expect(onanswer).toHaveBeenCalledTimes(1);
    expect(onanswer).toHaveBeenCalledWith({ [IB]: Z2 });
  });

  it('a new press after a lost release of a press that did not travel drags the newly pressed item', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(item(IB)!, 'pointerdown', 40, 250, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    expect(ghost()!.textContent).toBe('Beta');
    pointer(window, 'pointerup', 300, 100, { pointerId: 1, pointerType: 'mouse' });
    expect(onanswer).toHaveBeenCalledTimes(1);
    expect(onanswer).toHaveBeenCalledWith({ [IB]: Z2 });
  });

  it('a new press with another button also ends a drag whose release was lost', () => {
    render({ value: { [IA]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 300, 100, { pointerId: 1, pointerType: 'mouse', buttons: 1 });
    pointer(document.body, 'pointerdown', 700, 700, { pointerId: 1, pointerType: 'mouse', button: 2, buttons: 2 });
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 700, 700, { pointerId: 1, pointerType: 'mouse', button: 2 });
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a new primary touch ends a touch drag whose release was lost', () => {
    render();
    const t = (id: number, primary: boolean) => ({ pointerId: id, pointerType: 'touch', isPrimary: primary });
    pointer(item(IA)!, 'pointerdown', 10, 250, t(10, true));
    pointer(window, 'pointermove', 300, 100, t(10, true));
    expect(ghost()!.textContent).toBe('Alpha');
    pointer(item(IB)!, 'pointerdown', 40, 250, t(11, true));
    expect(ghost()).toBeNull();
    pointer(window, 'pointermove', 300, 100, t(11, true));
    expect(ghost()!.textContent).toBe('Beta');
    pointer(window, 'pointerup', 300, 100, t(11, true));
    expect(onanswer).toHaveBeenCalledTimes(1);
    expect(onanswer).toHaveBeenCalledWith({ [IB]: Z2 });
  });

  it('a second finger does not end a live touch drag', () => {
    render();
    const t = (id: number, primary: boolean) => ({ pointerId: id, pointerType: 'touch', isPrimary: primary });
    pointer(item(IA)!, 'pointerdown', 10, 250, t(10, true));
    pointer(window, 'pointermove', 300, 100, t(10, true));
    pointer(item(IB)!, 'pointerdown', 40, 250, t(11, false));
    expect(ghost()!.textContent).toBe('Alpha');
    pointer(window, 'pointerup', 300, 100, t(10, true));
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a primary press of another pointer type does not end a drag', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerId: 10, pointerType: 'touch', isPrimary: true });
    pointer(window, 'pointermove', 300, 100, { pointerId: 10, pointerType: 'touch', isPrimary: true });
    pointer(document.body, 'pointerdown', 700, 700, { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 });
    expect(ghost()!.textContent).toBe('Alpha');
    pointer(window, 'pointerup', 300, 100, { pointerId: 10, pointerType: 'touch', isPrimary: true });
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('the new-press listener is removed at capture, as it was added', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const flags = (spy: typeof add) => spy.mock.calls.filter((c) => c[0] === 'pointerdown').map((c) => c[2]);
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointerup', 10, 250);
    expect(flags(add)).toEqual([true]);
    expect(flags(remove)).toEqual([true]);
    add.mockRestore();
    remove.mockRestore();
  });

  it('a new primary touch ends a touch press that did not travel and whose release was lost', () => {
    render();
    const t = (id: number) => ({ pointerId: id, pointerType: 'touch', isPrimary: true });
    pointer(item(IA)!, 'pointerdown', 10, 250, t(10));
    pointer(item(IB)!, 'pointerdown', 40, 250, t(11));
    pointer(window, 'pointermove', 300, 100, t(11));
    expect(ghost()!.textContent).toBe('Beta');
    pointer(window, 'pointerup', 300, 100, t(11));
    expect(onanswer).toHaveBeenCalledTimes(1);
    expect(onanswer).toHaveBeenCalledWith({ [IB]: Z2 });
  });

  it('a new primary touch leaves a chip whose release was lost where it was', () => {
    render({ value: { [IA]: Z1 } });
    const t = (id: number) => ({ pointerId: id, pointerType: 'touch', isPrimary: true });
    pointer(chip(IA)!, 'pointerdown', 100, 100, t(10));
    pointer(window, 'pointermove', 300, 100, t(10));
    pointer(document.body, 'pointerdown', 700, 700, t(11));
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 700, 700, t(11));
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a pen that comes back with a new id ends a pen drag whose release was lost', () => {
    render();
    const p = (id: number) => ({ pointerId: id, pointerType: 'pen', isPrimary: true, buttons: 1 });
    pointer(item(IA)!, 'pointerdown', 10, 250, p(20));
    pointer(window, 'pointermove', 300, 100, p(20));
    expect(ghost()!.textContent).toBe('Alpha');
    pointer(item(IB)!, 'pointerdown', 40, 250, p(21));
    expect(ghost()).toBeNull();
    pointer(window, 'pointermove', 300, 100, p(21));
    expect(ghost()!.textContent).toBe('Beta');
  });

  it('a primary touch does not end a mouse drag', () => {
    render();
    const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 };
    pointer(item(IA)!, 'pointerdown', 10, 250, mouse);
    pointer(window, 'pointermove', 300, 100, mouse);
    pointer(document.body, 'pointerdown', 700, 700, { pointerId: 10, pointerType: 'touch', isPrimary: true });
    expect(ghost()!.textContent).toBe('Alpha');
    pointer(window, 'pointerup', 300, 100, { ...mouse, buttons: 0 });
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a chorded release of a press that did not travel is still a click', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'mouse', buttons: 1 });
    pointer(window, 'pointermove', 10, 250, { pointerType: 'mouse', buttons: 3 });
    pointer(window, 'pointermove', 10, 250, { pointerType: 'mouse', buttons: 2 });
    click(item(IA)!, 10, 250);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('the blur listener lives only while a press is held', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const blurs = (spy: typeof add) => spy.mock.calls.filter((c) => c[0] === 'blur').length;
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    expect(blurs(add)).toBe(1);
    pointer(window, 'pointerup', 10, 250);
    expect(blurs(remove)).toBe(1);
    add.mockRestore();
    remove.mockRestore();
  });

  it('the window losing focus leaves a dragged chip where it was, and the next click acts', () => {
    render({ value: { [IA]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 300, 100);
    window.dispatchEvent(new Event('blur'));
    flushSync();
    expect(ghost()).toBeNull();
    expect(onanswer).not.toHaveBeenCalled();
    click(item(IB)!);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('another element losing focus during a press does not end it', () => {
    render();
    item(IB)!.focus();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    item(IB)!.blur();
    pointer(window, 'pointermove', 300, 100);
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointerup', 300, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a touch move reports no buttons and still drags', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerType: 'touch' });
    pointer(window, 'pointermove', 300, 100, { pointerType: 'touch', buttons: 0 });
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointerup', 300, 100, { pointerType: 'touch' });
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('an item that leaves the board mid-drag ends the drag and sends nothing', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    props.question = question(board({ items: [{ key: IB, text_html: 'Beta' }] }));
    flushSync();
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a chip moved between the press and the drag start is measured where it is now', () => {
    render({ value: { [IA]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100);
    props.value = { [IA]: Z2 };
    flushSync();
    const c = chip(IA)!;
    c.getBoundingClientRect = () => ({ left: 250, top: 50, width: 60, height: 20, right: 310, bottom: 70, x: 250, y: 50, toJSON: () => ({}) }) as DOMRect;
    pointer(window, 'pointermove', 300, 100);
    expect(ghost()!.style.left).toBe('450px');
    expect(ghost()!.style.top).toBe('50px');
    expect(ghost()!.style.width).toBe('60px');
    pointer(window, 'pointerup', 300, 100);
  });

  it('the edge scroll keeps its speed on a faster screen, and a long frame gap is capped', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    vi.stubGlobal('innerHeight', 800);
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 10, 790);
    frames.shift()!(1000);
    frames.shift()!(1000 + 1000 / 120);
    frames.shift()!(2000);
    const steps = scrollBy.mock.calls.map((c) => c[1] as number);
    expect(steps).toHaveLength(3);
    [12, 6, 36].forEach((v, i) => expect(steps[i]).toBeCloseTo(v, 6));
    pointer(window, 'pointerup', 10, 790);
  });

  // Pins from review.
  it('disabled: a press that travels shows no copy and starts no frame', () => {
    render({ value: { [IA]: Z1 }, disabled: true });
    pointer(chip(IA)!, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 300, 100);
    expect(ghost()).toBeNull();
    expect(frames).toHaveLength(0);
  });

  it('a second press while one is held is ignored', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250, { pointerId: 1 });
    pointer(item(IB)!, 'pointerdown', 40, 250, { pointerId: 2 });
    pointer(window, 'pointermove', 300, 100, { pointerId: 1 });
    expect(ghost()!.textContent).toBe('Alpha');
    pointer(window, 'pointerup', 300, 100, { pointerId: 1 });
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z2 });
  });

  it('a press with another button, or a pointer that is not primary, never drags', () => {
    render();
    for (const o of [{ button: 2 }, { isPrimary: false }]) {
      pointer(item(IA)!, 'pointerdown', 10, 250, o);
      pointer(window, 'pointermove', 300, 100, o);
      expect(ghost()).toBeNull();
      pointer(window, 'pointerup', 300, 100, o);
    }
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('exactly 5 px of travel starts a drag', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 13, 254);
    expect(ghost()).not.toBeNull();
    pointer(window, 'pointercancel', 13, 254);
  });

  it('the drag start ends a pick-up at once, and a cancel does not bring it back', () => {
    render();
    click(item(IB)!);
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('false');
    expect(live()).toBe('');
    pointer(window, 'pointercancel', 300, 100);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('false');
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('the copy starts under the pointer under zoom when the box is unzoomed (older Safari)', () => {
    document.documentElement.style.setProperty('--app-zoom', '1.15');
    render();
    item(IA)!.getBoundingClientRect = () => ({ left: 23, top: 300, width: 80, height: 24, right: 103, bottom: 324, x: 23, y: 300, toJSON: () => ({}) }) as DOMRect;
    pointer(item(IA)!, 'pointerdown', 46, 322);
    pointer(window, 'pointermove', 115, 230);
    expect(parseFloat(ghost()!.style.left)).toBeCloseTo(83, 5);
    expect(parseFloat(ghost()!.style.top)).toBeCloseTo(220, 5);
    expect(ghost()!.style.width).toBe('80px');
    pointer(window, 'pointercancel', 115, 230);
  });

  it('the copy starts under the pointer under zoom when the box is zoomed (current engines)', () => {
    document.documentElement.style.setProperty('--app-zoom', '1.25');
    const real = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-zoom-probe')) return { width: 125, height: 0, left: 0, top: 0, right: 125, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      return real.call(this);
    };
    try {
      render();
      item(IA)!.getBoundingClientRect = () => ({ left: 25, top: 300, width: 100, height: 20, right: 125, bottom: 320, x: 25, y: 300, toJSON: () => ({}) }) as DOMRect;
      pointer(item(IA)!, 'pointerdown', 50, 325);
      pointer(window, 'pointermove', 250, 125);
      expect(parseFloat(ghost()!.style.left)).toBeCloseTo(180, 5);
      expect(parseFloat(ghost()!.style.top)).toBeCloseTo(80, 5);
      expect(parseFloat(ghost()!.style.width)).toBeCloseTo(80, 5);
      pointer(window, 'pointercancel', 250, 125);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = real;
    }
  });

  it('a lock mid-drag removes the copy, the dimming and the frame at once', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    props.disabled = true;
    flushSync();
    expect(ghost()).toBeNull();
    expect(item(IA)!.classList.contains('lifted')).toBe(false);
    expect(frames).toHaveLength(0);
    pointer(window, 'pointermove', 310, 100);
    expect(ghost()).toBeNull();
  });

  it('after a touch drop with no click, the next click works', async () => {
    render();
    drag(item(IA)!, [10, 250], [300, 100]);
    await new Promise((r) => setTimeout(r, 0));
    click(item(IB)!);
    expect(item(IB)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('a drop does not pull focus onto the board when focus was outside', async () => {
    render({ value: { [IB]: Z1 } });
    (document.activeElement as HTMLElement | null)?.blur();
    drag(item(IA)!, [10, 250], [300, 100]);
    await settle();
    expect(host.contains(document.activeElement)).toBe(false);
    drag(chip(IB)!, [100, 100], [100, 400]);
    await settle();
    expect(host.contains(document.activeElement)).toBe(false);
  });

  it('the edge scroll runs every frame while the pointer stays at the edge', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    vi.stubGlobal('innerHeight', 800);
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 10, 790);
    for (let i = 0; i < 3; i++) frames.shift()!(i * 16);
    expect(scrollBy).toHaveBeenCalledTimes(3);
    expect(frames).toHaveLength(1);
    pointer(window, 'pointerup', 10, 790);
  });

  it('window pointer listeners live only while a press is held', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const count = (spy: typeof add) => spy.mock.calls.filter((c) => String(c[0]).startsWith('pointer')).length;
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    expect(count(add)).toBe(4);
    pointer(window, 'pointerup', 10, 250);
    expect(count(remove)).toBe(4);
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointercancel', 10, 250);
    expect(count(add)).toBe(8);
    expect(count(remove)).toBe(8);
    add.mockRestore();
    remove.mockRestore();
  });

  it('unmounting mid-drag stops the frame loop and the listeners', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    unmount(component!);
    component = null;
    expect(frames).toHaveLength(0);
    pointer(window, 'pointerup', 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('a second drag after a drop works', () => {
    render();
    drag(item(IA)!, [10, 250], [300, 100]);
    pointer(item(IB)!, 'pointerdown', 40, 250);
    pointer(window, 'pointermove', 100, 100);
    expect(ghost()!.textContent).toBe('Beta');
    pointer(window, 'pointerup', 100, 100);
    expect(onanswer).toHaveBeenLastCalledWith({ [IA]: Z2, [IB]: Z1 });
  });

  it('a list item dragged a little and let go is not picked up by the click that follows', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 10, 260);
    expect(item(IA)!.classList.contains('lifted')).toBe(true);
    pointer(window, 'pointerup', 10, 260);
    click(item(IA)!);
    expect(item(IA)!.getAttribute('aria-pressed')).toBe('false');
    expect(live()).toBe('');
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('only the dragged chip is dimmed', () => {
    render({ value: { [IA]: Z1, [IB]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 300, 100);
    expect(chip(IA)!.classList.contains('lifted')).toBe(true);
    expect(chip(IB)!.classList.contains('lifted')).toBe(false);
    pointer(window, 'pointercancel', 300, 100);
  });

  it('disabled ignores a drag', () => {
    render({ value: { [IA]: Z1 }, disabled: true });
    drag(chip(IA)!, [100, 100], [300, 100]);
    expect(onanswer).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  it('a board that locks during a drag drops nothing', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    props.disabled = true;
    flushSync();
    pointer(window, 'pointerup', 300, 100);
    expect(onanswer).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  const marked = () => all('.dnd-zone.over').map((z) => z.dataset.key);

  it('the zone under a dragged item is marked, and the mark follows the pointer', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    expect(marked()).toEqual([]);
    pointer(window, 'pointermove', 300, 100);
    expect(marked()).toEqual([Z2]);
    pointer(window, 'pointermove', 100, 100);
    expect(marked()).toEqual([Z1]);
    pointer(window, 'pointermove', 100, 400);
    expect(marked()).toEqual([]);
    pointer(window, 'pointermove', 100, 100);
    pointer(window, 'pointerup', 100, 100);
    expect(marked()).toEqual([]);
  });

  it('a cancelled drag leaves no mark', () => {
    render({ value: { [IA]: Z1 } });
    pointer(chip(IA)!, 'pointerdown', 100, 100);
    pointer(window, 'pointermove', 300, 100);
    pointer(window, 'pointercancel', 300, 100);
    expect(marked()).toEqual([]);
  });

  it('a zone without a border is marked too', () => {
    render({ question: question(board({ show_borders: false })) });
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    expect(marked()).toEqual([Z2]);
    expect(zoneEl(Z2).classList.contains('bordered')).toBe(false);
    pointer(window, 'pointerup', 300, 100);
  });

  it('the mark follows the board while the edge scroll moves it', () => {
    vi.stubGlobal('scrollBy', vi.fn());
    vi.stubGlobal('innerHeight', 800);
    render();
    stubRect({ left: 0, top: 700, width: 400, height: 200 });
    pointer(item(IA)!, 'pointerdown', 10, 950);
    pointer(window, 'pointermove', 300, 790);
    expect(marked()).toEqual([Z2]);
    stubRect({ left: 0, top: 500, width: 400, height: 200 });
    frames.shift()!(0);
    flushSync();
    expect(marked()).toEqual([]);
    pointer(window, 'pointerup', 300, 790);
  });

  it('with an item picked up, the zone under the mouse is marked until it leaves the board', () => {
    render();
    const b = one('.dnd-board')!;
    pointer(b, 'pointermove', 300, 100, { pointerType: 'mouse' });
    expect(marked()).toEqual([]);
    click(item(IA)!);
    pointer(b, 'pointermove', 300, 100, { pointerType: 'mouse' });
    expect(marked()).toEqual([Z2]);
    pointer(b, 'pointerleave', 300, 100, { pointerType: 'mouse' });
    expect(marked()).toEqual([]);
    pointer(b, 'pointermove', 100, 100, { pointerType: 'mouse' });
    click(b, 100, 100);
    expect(onanswer).toHaveBeenCalledWith({ [IA]: Z1 });
    expect(marked()).toEqual([]);
  });

  it('a new pick-up starts without the last mark', () => {
    render();
    const b = one('.dnd-board')!;
    click(item(IA)!);
    pointer(b, 'pointermove', 300, 100, { pointerType: 'mouse' });
    click(b, 300, 100);
    click(item(IB)!);
    expect(marked()).toEqual([]);
  });

  it('the picked chip itself marks nothing, since a click there cancels', () => {
    render({ value: { [IA]: Z2 } });
    click(chip(IA)!, 300, 100);
    pointer(chip(IA)!, 'pointermove', 300, 100, { pointerType: 'mouse' });
    expect(marked()).toEqual([]);
  });

  it('a scroll under a still pointer moves the mark', () => {
    render();
    pointer(item(IA)!, 'pointerdown', 10, 250);
    pointer(window, 'pointermove', 300, 100);
    expect(marked()).toEqual([Z2]);
    stubRect({ left: 0, top: 300, width: 400, height: 200 });
    window.dispatchEvent(new Event('scroll'));
    flushSync();
    expect(marked()).toEqual([]);
    pointer(window, 'pointerup', 300, 100);
  });

  it('in click mode a scroll moves the mark, but not after the pointer left the board', () => {
    render();
    const b = one('.dnd-board')!;
    click(item(IA)!);
    stubRect({ left: 0, top: 300, width: 400, height: 200 });
    pointer(b, 'pointermove', 300, 350, { pointerType: 'mouse' });
    expect(marked()).toEqual([Z2]);
    stubRect({ left: 0, top: 0, width: 400, height: 200 });
    window.dispatchEvent(new Event('scroll'));
    flushSync();
    expect(marked()).toEqual([]);
    pointer(b, 'pointerleave', 300, 350, { pointerType: 'mouse' });
    stubRect({ left: 0, top: 300, width: 400, height: 200 });
    window.dispatchEvent(new Event('scroll'));
    flushSync();
    expect(marked()).toEqual([]);
  });

  it('a touch on the board marks nothing in click mode', () => {
    render();
    click(item(IA)!);
    pointer(one('.dnd-board')!, 'pointermove', 300, 100, { pointerType: 'touch' });
    expect(marked()).toEqual([]);
  });
});

describe('DragDropQuestion: zone availability', () => {
  it('zones are marked unavailable until an item is picked up', () => {
    render();
    expect(zoneEl(Z1).getAttribute('aria-disabled')).toBe('true');
    click(item(IA)!);
    expect(zoneEl(Z1).getAttribute('aria-disabled')).toBe('false');
    click(item(IA)!);
    expect(zoneEl(Z1).getAttribute('aria-disabled')).toBe('true');
  });
});

describe('DragDropQuestion: the reveal', () => {
  const Z3 = 'zthird000';
  const IC = 'icharl000';
  const ID = 'idecoy000';
  const IE = 'iecho0000';
  const rb = (over: Partial<StudentBoard> = {}) => board({
    zones: [
      { key: Z1, number: 1, label: 'Left', description: '', x: 0, y: 0, w: 3000, h: 10000 },
      { key: Z2, number: 2, label: '', description: '', x: 3000, y: 0, w: 3000, h: 10000 },
      { key: Z3, number: 3, label: '', description: '', x: 6000, y: 0, w: 4000, h: 10000 },
    ],
    items: [
      { key: IA, text_html: 'Alpha' },
      { key: IB, text_html: 'Beta' },
      { key: IC, text_html: 'Charlie' },
      { key: ID, text_html: 'Delta' },
      { key: IE, text_html: 'Echo' },
    ],
    ...over,
  });
  const keyRows: BoardKeyItem[] = [
    { key: IA, zones: [Z1], right_html: 'Yes A', wrong_html: 'No A' },
    { key: IB, zones: [Z3, Z2], right_html: '', wrong_html: 'No B' },
    { key: IC, zones: [Z1], right_html: '', wrong_html: '' },
    { key: ID, zones: [], right_html: '', wrong_html: 'Not this one' },
    { key: IE, zones: [], right_html: '', wrong_html: '' },
  ];
  const value = { [IA]: Z1, [IB]: Z1, [ID]: Z2 };
  const row = (k: string) => one(`.dnd-reveal [data-key="${k}"]`)!.textContent!.replace(/\s+/g, ' ');

  it('the five reveal states read in words', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    expect(row(IA)).toContain('Right');
    expect(row(IA)).toContain('Yes A');
    expect(row(IA)).not.toContain('No A');
    expect(row(IB)).toContain('Wrong');
    expect(row(IB)).toContain('No B');
    expect(row(IB)).toContain('Belongs in: Zone 2; Zone 3');
    expect(row(IC)).toContain('Left out');
    expect(row(IC)).toContain('Belongs in: Zone 1, Left');
    expect(row(ID)).toContain('Wrong, decoy: costs one point');
    expect(row(ID)).toContain('Not this one');
    expect(row(IE)).toContain('Decoy: belongs nowhere');
    expect(row(IE)).not.toContain('Belongs in');
    expect(all('.dnd-reveal [data-key]').map((el) => el.dataset.key)).toEqual([IA, IB, IC, ID, IE]);
    expect(one('.dnd-list')).toBeNull();
  });

  it('the Belongs in line names a zone with an invisible-only label as no label', () => {
    const zones = [
      { key: Z1, number: 1, label: 'Left', description: '', x: 0, y: 0, w: 3000, h: 10000 },
      { key: Z2, number: 2, label: '\u200b', description: '', x: 3000, y: 0, w: 3000, h: 10000 },
      { key: Z3, number: 3, label: '\u200bFar\u200b', description: '', x: 6000, y: 0, w: 4000, h: 10000 },
    ];
    render({ question: question(rb({ zones })), value, boardKey: keyRows });
    expect(one(`.dnd-reveal [data-key="${IB}"] .dnd-home`)!.textContent).toBe('Belongs in: Zone 2; Zone 3, Far');
  });

  it('the reveal shows zone tags and borders whatever the settings', () => {
    render({ question: question(rb({ show_labels: false, show_borders: false })), value, boardKey: keyRows });
    for (const [k, name] of [[Z1, 'Zone 1, Left'], [Z2, 'Zone 2'], [Z3, 'Zone 3']]) {
      expect(zoneEl(k).textContent).toContain(name);
      expect(zoneEl(k).classList.contains('bordered')).toBe(true);
    }
  });

  it('chips carry right and wrong marks', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    expect(chip(IA)!.querySelector('.vh')!.textContent).toBe('right');
    expect(chip(IB)!.querySelector('.vh')!.textContent).toBe('wrong');
    expect(chip(ID)!.querySelector('.vh')!.textContent).toBe('wrong');
    expect(chip(IA)!.textContent).toContain('✓');
    expect(chip(IB)!.textContent).toContain('✗');
    for (const k of [IA, IB, ID]) expect(chip(k)!.disabled).toBe(true);
  });

  it('the key alone, with no placements, marks real items left out and decoys neutral', () => {
    render({ question: question(rb()), value: undefined, boardKey: keyRows });
    for (const k of [IA, IB, IC]) expect(row(k)).toContain('Left out');
    for (const k of [ID, IE]) expect(row(k)).toContain('Decoy: belongs nowhere');
    expect(all('.dnd-chip')).toHaveLength(0);
  });

  it('a wide item text or message in the reveal is a named Tab stop; a short one or a fraction is not', () => {
    fakeWideAndFraction();
    try {
      const items = [
        { key: IA, text_html: '<em>a long</em> text with a &lt; b and more than forty characters' }, { key: IB, text_html: 'Beta' }, { key: IC, text_html: 'a frac' },
        { key: ID, text_html: 'Delta' }, { key: IE, text_html: 'Echo' },
      ];
      const rows = [
        { ...keyRows[0]!, right_html: 'a long note' }, { ...keyRows[1]!, wrong_html: 'a frac note' }, ...keyRows.slice(2),
      ];
      render({ question: question(rb({ items })), value, boardKey: rows });
      const at = (k: string, sel: string) => stopAttrs(one(`.dnd-reveal [data-key="${k}"] ${sel}`));
      expect([at(IA, '.dnd-text'), at(IB, '.dnd-text'), at(IC, '.dnd-text')])
        .toEqual([['0', 'region', 'Item "a long text with a < b and more than for…"'], [null, null, null], [null, null, null]]);
      expect([at(IA, '.dnd-msg'), at(IB, '.dnd-msg')])
        .toEqual([['0', 'region', 'Message for "a long text with a < b and more than for…"'], [null, null, null]]);
    } finally {
      realSizes();
    }
  });

  it('nothing else becomes a Tab stop: chips, list buttons and "Belongs in" stay as they are', () => {
    fakeSizes(() => 0, () => 0, () => 900, () => 200);   // every box is wide
    try {
      render({ question: question(rb()), value });
      const others = () => all('.dnd-item, .dnd-chip, .dnd-home').map(stopAttrs);
      expect(others()).toEqual(Array(5).fill([null, null, null]));   // 3 chips, 2 list buttons
      props.boardKey = keyRows;
      flushSync();
      expect(others()).toEqual(Array(5).fill([null, null, null]));   // 3 chips, 2 "Belongs in" lines
      expect(all('[role="region"]').every((e) => e.matches('.dnd-text, .dnd-msg'))).toBe(true);
    } finally {
      realSizes();
    }
  });

  it('before the reveal there are no marks', () => {
    render({ question: question(rb()), value, boardKey: null });
    expect(one('.dnd-reveal')).toBeNull();
    for (const k of [IA, IB, ID]) expect(chip(k)!.textContent).not.toMatch(/right|wrong|✓|✗/);
    expect(host.textContent).not.toContain('Belongs in');
  });

  it('nothing can be picked up or dragged during the reveal', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    click(chip(IA)!);
    expect(chip(IA)!.getAttribute('aria-pressed')).toBe('false');
    pointer(chip(IA)!, 'pointerdown', 50, 50);
    pointer(window, 'pointermove', 350, 100);
    expect(one('.dnd-ghost')).toBeNull();
    pointer(window, 'pointerup', 350, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('zones are marked unavailable on a locked board, also when the lock comes with an item picked up', () => {
    render({ question: question(rb()), value });
    click(chip(IA)!);
    expect(zoneEl(Z1).getAttribute('aria-disabled')).toBe('false');
    props.disabled = true;
    flushSync();
    for (const k of [Z1, Z2, Z3]) expect(zoneEl(k).getAttribute('aria-disabled')).toBe('true');
  });

  it('the key arriving in the middle of a drag ends the drag', () => {
    render({ question: question(rb()), value });
    pointer(chip(IA)!, 'pointerdown', 50, 50);
    pointer(window, 'pointermove', 350, 100);
    expect(one('.dnd-ghost')).not.toBeNull();
    expect(zoneEl(Z3).getAttribute('aria-disabled')).toBe('true');
    props.boardKey = keyRows;
    flushSync();
    expect(one('.dnd-ghost')).toBeNull();
    pointer(window, 'pointerup', 350, 100);
    expect(onanswer).not.toHaveBeenCalled();
  });

  it('zones are marked unavailable during the reveal', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    for (const k of [Z1, Z2, Z3]) expect(zoneEl(k).getAttribute('aria-disabled')).toBe('true');
  });

  it('"Belongs in" separates zones so a label cannot read as another zone', () => {
    const rows = keyRows.map((k) => (k.key === IC ? { ...k, zones: [Z3, Z1] } : k));
    render({ question: question(rb()), value, boardKey: rows });
    expect(row(IC)).toContain('Belongs in: Zone 1, Left; Zone 3');
  });

  it('a mark is followed by a space on the chip and in the row', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    expect(chip(IA)!.textContent).toBe('✓right Alpha');
    expect(rowEl(IA).querySelector('.dnd-verdict')!.textContent).toBe('✓ Right');
  });

  it('a row reads with a pause after its verdict', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    expect(row(IA).startsWith('✓ Right: Alpha')).toBe(true);
    expect(rowEl(IA).querySelector('.dnd-head .vh')!.textContent).toBe(':');
  });

  it('a message of spaces only shows no message box', () => {
    const rows = keyRows.map((k) => (k.key === IA ? { ...k, right_html: '   ' } : k));
    render({ question: question(rb()), value, boardKey: rows });
    expect(rowEl(IA).querySelector('.dnd-msg')).toBeNull();
  });

  const rowEl = (k: string) => one(`.dnd-reveal [data-key="${k}"]`)!;

  it('every row has the spoken colon, and a message with spaces around it keeps its box', () => {
    const rows = keyRows.map((k) => (k.key === IA ? { ...k, right_html: ' Yes A ' } : k));
    render({ question: question(rb()), value, boardKey: rows });
    for (const k of [IA, IB, IC, ID, IE]) {
      const colon = rowEl(k).querySelector('.dnd-head .vh')!;
      expect(colon.textContent).toBe(':');
      expect(colon.hasAttribute('aria-hidden')).toBe(false);
    }
    expect(row(IC).startsWith('Left out: Charlie')).toBe(true);
    expect(row(IE).startsWith('Decoy: belongs nowhere: Echo')).toBe(true);
    expect(rowEl(IA).querySelector('.dnd-msg')!.textContent).toBe(' Yes A ');
  });

  it('a key row without message fields still draws its row', () => {
    const bare = [{ key: IA, zones: [Z1] }, { key: IB, zones: [Z2] }] as unknown as BoardKeyItem[];
    render({ question: question(rb()), value, boardKey: bare });
    expect(row(IA)).toContain('Right');
    expect(row(IB)).toContain('Wrong');
    expect(rowEl(IA).querySelector('.dnd-msg')).toBeNull();
  });
  const STATES = ['right', 'wrong', 'left_out', 'decoy_out', 'decoy_placed'];
  /** A row's state class, its icon and its words, each on its own. */
  function verdict(k: string): string[] {
    const el = rowEl(k).querySelector('.dnd-verdict')!;
    const icon = el.querySelector('[aria-hidden="true"]')?.textContent ?? '';
    return [STATES.filter((c) => rowEl(k).classList.contains(c)).join(' '), icon, el.textContent!.replace(icon, '').trim()];
  }

  it('each row has its own state class, icon and exact words', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    expect(verdict(IA)).toEqual(['right', '✓', 'Right']);
    expect(verdict(IB)).toEqual(['wrong', '✗', 'Wrong']);
    expect(verdict(IC)).toEqual(['left_out', '', 'Left out']);
    expect(verdict(ID)).toEqual(['decoy_placed', '✗', 'Wrong, decoy: costs one point']);
    expect(verdict(IE)).toEqual(['decoy_out', '', 'Decoy: belongs nowhere']);
  });

  it('a row shows only the details of its own state', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    for (const k of [IA, ID, IE]) expect(row(k)).not.toContain('Belongs in');
    expect(rowEl(IC).querySelector('.dnd-msg')).toBeNull();
    expect(rowEl(IE).querySelector('.dnd-msg')).toBeNull();
    props.value = { [IA]: Z2 };
    flushSync();
    expect(row(IA)).toContain('No A');
    expect(row(IA)).not.toContain('Yes A');
    props.value = undefined;
    flushSync();
    expect(row(IA)).not.toMatch(/Yes A|No A/);
    expect(row(ID)).not.toContain('Not this one');
  });

  it('chip marks carry the icon, hidden from speech, and the colour class', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    const mark = (k: string) => chip(k)!.querySelector('.dnd-mark')!;
    expect([mark(IA).textContent, mark(IB).textContent, mark(ID).textContent]).toEqual(['✓', '✗', '✗']);
    expect([IA, IB, ID].map((k) => mark(k).classList.contains('ok'))).toEqual([true, false, false]);
    expect([IA, IB, ID].map((k) => mark(k).classList.contains('bad'))).toEqual([false, true, true]);
    for (const k of [IA, IB, ID]) expect(mark(k).getAttribute('aria-hidden')).toBe('true');
  });

  it('chips in the reveal are tinted right or wrong; before it they are plain', () => {
    render({ question: question(rb()), value, boardKey: keyRows });
    expect([IA, IB, ID].map((k) => chip(k)!.classList.contains('ok'))).toEqual([true, false, false]);
    expect([IA, IB, ID].map((k) => chip(k)!.classList.contains('bad'))).toEqual([false, true, true]);
    props.boardKey = null;
    flushSync();
    expect(all('.dnd-chip').some((c) => c.classList.contains('ok') || c.classList.contains('bad'))).toBe(false);
  });

  it("the key may come in the author's order, not the board's", () => {
    render({ question: question(rb()), value, boardKey: [...keyRows].reverse() });
    expect(row(IA)).toContain('Yes A');
    expect(row(IB)).toContain('No B');
    expect(row(IB)).toContain('Belongs in: Zone 2; Zone 3');
    expect(row(IC)).toContain('Belongs in: Zone 1, Left');
    expect(row(ID)).toContain('Not this one');
    expect(row(IE)).not.toContain('Belongs in');
    expect([IA, IB, ID].map((k) => chip(k)!.classList.contains('ok'))).toEqual([true, false, false]);
  });

  it('"Belongs in" follows the zone numbers, not the board order', () => {
    const b = rb();
    render({ question: question({ ...b, zones: [b.zones[2]!, b.zones[0]!, b.zones[1]!] }), value, boardKey: keyRows });
    expect(row(IB)).toContain('Belongs in: Zone 2; Zone 3');
  });

  it('a placement in a zone that is not on the board counts as left out', () => {
    render({ question: question(rb()), value: { [IA]: 'znowhere0', ighost000: Z1 }, boardKey: keyRows });
    expect(verdict(IA)).toEqual(['left_out', '', 'Left out']);
    expect(row(IA)).toContain('Belongs in: Zone 1, Left');
    expect(all('.dnd-chip')).toHaveLength(0);
  });

  it('odd keys: an item with no key row is a decoy, and unknown rows and zones are ignored', () => {
    const odd: BoardKeyItem[] = [
      { key: 'ighost000', zones: [Z1], right_html: 'Ghost', wrong_html: 'Ghost' },
      { key: IB, zones: ['znowhere0', Z2], right_html: '', wrong_html: 'No B' },
      { key: IC, zones: ['znowhere0'], right_html: '', wrong_html: '' },
    ];
    render({ question: question(rb()), value: { [IB]: Z1, [ID]: Z2 }, boardKey: odd });
    expect(all('.dnd-reveal [data-key]').map((el) => el.dataset.key)).toEqual([IA, IB, IC, ID, IE]);
    expect(verdict(IA)).toEqual(['decoy_out', '', 'Decoy: belongs nowhere']);
    expect(row(IB)).toContain('Belongs in: Zone 2');
    expect(row(IB)).not.toContain('Zone 2;');
    expect(verdict(IC)).toEqual(['left_out', '', 'Left out']);
    expect(row(IC)).not.toContain('Belongs in');
    expect(verdict(ID)).toEqual(['decoy_placed', '✗', 'Wrong, decoy: costs one point']);
    expect(rowEl(ID).querySelector('.dnd-msg')).toBeNull();
    expect(host.textContent).not.toContain('Ghost');
  });

  it('the item text and the message are shown as HTML, and the list has its label', () => {
    const b = rb();
    const items = [{ key: IA, text_html: 'A &amp; <code>b</code>' }, ...b.items.slice(1)];
    const rows = [{ key: IA, zones: [Z1], right_html: 'Yes <code>x</code> &lt; 2', wrong_html: '' }, ...keyRows.slice(1)];
    render({ question: question({ ...b, items }), value, boardKey: rows });
    expect(rowEl(IA).querySelector('.dnd-text')!.innerHTML.replace(/<!---->/g, '')).toBe('A &amp; <code>b</code>');
    expect(rowEl(IA).querySelector('.dnd-msg')!.innerHTML.replace(/<!---->/g, '')).toBe('Yes <code>x</code> &lt; 2');
    expect(one('.dnd-reveal')!.getAttribute('aria-label')).toBe('Answers');
    expect(one('.dnd-reveal')!.tagName).toBe('UL');
  });

  it('a link to another site in a message opens in a new tab', () => {
    const rows = [{ key: IA, zones: [Z1], right_html: 'See <a href="https://example.org/why">why</a>', wrong_html: '' }, ...keyRows.slice(1)];
    render({ question: question(rb()), value, boardKey: rows });
    const a = rowEl(IA).querySelector('.dnd-msg a')!;
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.hasAttribute('data-new-tab')).toBe(true);
  });

  function pointer(target: EventTarget, type: string, x: number, y: number): void {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    flushSync();
  }
});
