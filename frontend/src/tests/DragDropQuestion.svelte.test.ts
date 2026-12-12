import { describe, it, expect, afterEach, vi } from 'vitest';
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
    expect(chip(IA)!.innerHTML).toBe('A &amp; <code>b</code>');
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
