import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, unmount, flushSync, createRawSnippet } from 'svelte';
import AccordionHeader, { type HeaderMode } from '../components/editor/AccordionHeader.svelte';
import { createDirtyRegistry, DIRTY_REGISTRY_KEY, type DirtyRegistry } from '../lib/dirtyRegistry.svelte';
import { ApiError } from '../lib/api';
import { toasts, clearToasts } from '../stores/toasts.svelte';
import { settle } from './support/settle';

// Slice-5c T2: the header shows the title only (D5); its controls depend on
// where it sits relative to the focus (D4) and on the version's permissions;
// the open node carries ✎ (inline title, D8) and its own trash (D6). The
// chevron stays a pointer-only convenience (5a D14).

let target: HTMLDivElement;
let cmp: ReturnType<typeof mount> | null = null;
let registry: DirtyRegistry;
afterEach(() => { if (cmp) unmount(cmp); cmp = null; target?.remove(); clearToasts(); vi.restoreAllMocks(); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function render(over: Record<string, any> = {}) {
  target = document.createElement('div');
  document.body.appendChild(target);
  registry = createDirtyRegistry();
  const props = $state({
    headerId: 'h', panelId: 'p', level: 'sequence' as 'block' | 'sequence', mode: 'open-focus' as HeaderMode, title: 'Linear combinations' as string | null, changeNo: 0,
    slug: 'linear-combinations' as string | null, index: 1, expanded: true, busy: false, canStructure: true, canEditTitle: true,
    canReorderUp: true, canReorderDown: true, deleteBlockedReason: null as string | null,
    onToggle: vi.fn(), onMoveUp: vi.fn(), onMoveDown: vi.fn(), onDelete: vi.fn(),
    onRename: vi.fn((_t: string) => Promise.resolve()), ...over,
  });
  cmp = mount(AccordionHeader, { target, props, context: new Map([[DIRTY_REGISTRY_KEY, registry]]) });
  flushSync();
  return props;
}
const btn = (label: string) => target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const pencil = () => btn('Edit the sequence title');
const input = () => target.querySelector<HTMLInputElement>('input.title-input');
const up = () => btn('Move sequence up: Linear combinations');
const down = () => btn('Move sequence down: Linear combinations');
const trash = () => btn('Delete sequence Linear combinations');
function type(v: string) { const el = input()!; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); flushSync(); }
function key(k: string) { input()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); flushSync(); }

// User, 2026-10-08: a block's title is numbered "1. Title"; sequences and items are not.
describe('AccordionHeader — block number', () => {
  const blk = { level: 'block' as const, title: 'Vectors', slug: 'vectors', index: 3 };
  for (const mode of ['row-focus', 'row-outside', 'open-focus', 'open-parent'] as HeaderMode[]) {
    it(`a block header shows "3." before the title (${mode})`, () => {
      render({ ...blk, mode });
      const num = target.querySelector('.num')!;
      expect(num.textContent).toBe('3.');
      expect((num.compareDocumentPosition(target.querySelector('.title')!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
      // The accessible name stays the title (the number is the list position).
      expect(target.querySelector('button.toggle')!.getAttribute('aria-label')).toBe('Vectors');
    });
  }
  it('the number stays while the block title is being edited', async () => {
    render(blk);
    btn('Edit the block title')!.click(); await settle();
    expect(input()).not.toBeNull();
    expect(target.querySelector('.num')!.textContent).toBe('3.');
    // Outside the aria-labelled toggle now: hidden, so "3." isn't read before the field (review r1).
    expect(target.querySelector('.num')!.getAttribute('aria-hidden')).toBe('true');
  });
  // Safari pass (D90): while the title is edited the row aligns to the top, so
  // an error line under the field does not pull ✓/× and the number down.
  it('the row is marked renaming only while the title is being edited', async () => {
    render(blk);
    const row = () => target.querySelector('.acc-row')!;
    expect(row().classList.contains('renaming')).toBe(false);
    btn('Edit the block title')!.click(); await settle();
    expect(row().classList.contains('renaming')).toBe(true);
    btn('Cancel editing the block title')!.click(); await settle();
    expect(row().classList.contains('renaming')).toBe(false);
  });
  // The id moves to the field inside the heading: the region stays named, and focus lookups find a focusable field.
  it('while renaming, the field inside the h3 holds the header id', async () => {
    render(blk);
    btn('Edit the block title')!.click(); await settle();
    expect(document.getElementById('h')).toBe(input());
    expect(document.querySelectorAll('#h').length).toBe(1);
    const h = input()!.closest('h3')!;
    expect(h).not.toBeNull();
    type('');
    key('Enter'); await settle();
    const err = target.querySelector('p.err');
    expect(err).not.toBeNull();
    expect(h.contains(err)).toBe(false);
  });
  it('a sequence keeps its h4 around the field while renaming', async () => {
    render();
    pencil()!.click(); await settle();
    expect(document.getElementById('h')).toBe(input());
    expect(input()!.closest('h4')).not.toBeNull();
  });
  it('a sequence header has no number', () => {
    render({ index: 2 });
    expect(target.querySelector('.num')).toBeNull();
    expect(target.querySelector('.acc-row')!.textContent).not.toContain('2.');
  });
});

describe('AccordionHeader — title only, no badge or slug (D5)', () => {
  it('shows the title; no B/S code, no /slug', () => {
    render();
    expect(target.querySelector('.title')!.textContent).toBe('Linear combinations');
    expect(target.querySelector('.code')).toBeNull();
    expect(target.querySelector('.slug')).toBeNull();
    expect(target.textContent).not.toContain('/linear-combinations');
  });
  it('keeps the heading toggle and its ARIA contract (block → h3, sequence → h4)', () => {
    render({ level: 'block', title: 'Vectors' });
    const t = target.querySelector<HTMLButtonElement>('#h')!;
    expect(t.parentElement!.tagName).toBe('H3');
    expect(t.getAttribute('aria-expanded')).toBe('true');
    expect(t.getAttribute('aria-controls')).toBe('p');
    expect(t.getAttribute('aria-label')).toBe('Vectors');
  });
  it('the toggle calls onToggle; the chevron is pointer-only (tabindex -1, aria-hidden)', () => {
    const p = render({ level: 'sequence' });
    expect(target.querySelector('#h')!.parentElement!.tagName).toBe('H4');
    target.querySelector<HTMLButtonElement>('#h')!.click();
    expect(p.onToggle).toHaveBeenCalledTimes(1);
    const chev = target.querySelector<HTMLButtonElement>('button[data-glyph="chevron"]')!;
    expect(chev.getAttribute('tabindex')).toBe('-1');
    expect(chev.getAttribute('aria-hidden')).toBe('true');
    chev.click();
    expect(p.onToggle).toHaveBeenCalledTimes(2);
  });
  it('the chevron never takes focus on mousedown (5a D14) and swaps Collapse / Expand', () => {
    const p = render();
    const chev = () => target.querySelector<HTMLButtonElement>('button[data-glyph^="chevron"]')!;
    const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    chev().dispatchEvent(md);
    expect(md.defaultPrevented).toBe(true);
    expect(chev().title).toBe('Collapse');
    p.expanded = false; p.mode = 'row-focus'; flushSync();
    expect(chev().title).toBe('Expand');
    expect(chev().getAttribute('data-glyph')).toBe('chevron-right');
  });
  it('without title and slug: "(sequence 1)" visible, "sequence 1" as the name', () => {
    render({ title: null, slug: null });
    expect(target.querySelector('.title')!.textContent).toBe('(sequence 1)');
    expect(target.querySelector('#h')!.getAttribute('aria-label')).toBe('sequence 1');
  });
});

describe('AccordionHeader — controls per mode (D4, D6)', () => {
  it('open-focus: ✎ ↑ ↓ trash and the chevron, in that order', () => {
    render();
    const glyphs = [...target.querySelectorAll('.actions button')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs).toEqual(['pencil', 'up', 'down', 'trash', 'chevron']);
  });
  it('row-focus: ↑ ↓ and the chevron only (no ✎, no trash)', () => {
    render({ mode: 'row-focus', expanded: false });
    const glyphs = [...target.querySelectorAll('.actions button')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs).toEqual(['up', 'down', 'chevron-right']);
  });
  it('row-outside: the title only, no buttons besides the toggle', () => {
    render({ mode: 'row-outside', expanded: false });
    expect(target.querySelectorAll('.actions button').length).toBe(0);
  });
  it('open-parent: the title and the chevron only', () => {
    render({ mode: 'open-parent' });
    const glyphs = [...target.querySelectorAll('.actions button')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs).toEqual(['chevron']);
  });
  it('published (canStructure false, canEditTitle true): ✎ only', () => {
    render({ canStructure: false });
    expect(pencil()).not.toBeNull();
    expect(up()).toBeNull();
    expect(down()).toBeNull();
    expect(trash()).toBeNull();
  });
  it('archived / disabled (both false): nothing but the chevron', () => {
    render({ canStructure: false, canEditTitle: false });
    const glyphs = [...target.querySelectorAll('.actions button')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs).toEqual(['chevron']);
  });
  it('a blocked delete stays visible, disabled, with the reason as its title', () => {
    render({ deleteBlockedReason: 'Remove its items first' });
    expect(trash()!.disabled).toBe(true);
    expect(trash()!.title).toBe('Remove its items first');
  });
  it('an allowed delete: titled "Delete this sequence"; the trash calls onDelete', () => {
    const p = render();
    expect(trash()!.title).toBe('Delete this sequence');
    trash()!.click();
    expect(p.onDelete).toHaveBeenCalledTimes(1);
  });
  it('no arrows when the row can move neither way (owner, 2026-12-09)', () => {
    render({ canReorderUp: false, canReorderDown: false });
    expect(up()).toBeNull();
    expect(down()).toBeNull();
    expect(pencil()).not.toBeNull();
    expect(trash()).not.toBeNull();
  });
  it('one blocked direction keeps both arrows, the blocked one disabled with its reason', () => {
    render({ canReorderUp: false });
    expect(up()!.disabled).toBe(true);
    expect(up()!.title).toBe('Move up — already first');
    expect(down()!.disabled).toBe(false);
    unmount(cmp!); cmp = null; target.remove();
    render({ canReorderDown: false, upBlockedReason: 'Move up — the block above is published' });
    expect(up()!.disabled).toBe(false);
    expect(down()!.disabled).toBe(true);
    expect(down()!.title).toBe('Move down — already last');
  });
  it('arrows call onMoveUp / onMoveDown', () => {
    const p = render();
    up()!.click();
    down()!.click();
    expect(p.onMoveUp).toHaveBeenCalledTimes(1);
    expect(p.onMoveDown).toHaveBeenCalledTimes(1);
  });
  it('busy disables ✎ and the trash; the arrows stay focusable, blocked, and ignore presses (Task 17)', () => {
    const p = render({ busy: true });
    expect(pencil()!.disabled).toBe(true);
    expect(trash()!.disabled).toBe(true);
    for (const b of [up()!, down()!]) {
      expect(b.disabled).toBe(false);
      expect(b.getAttribute('aria-disabled')).toBe('true');
      b.click();
    }
    expect(p.onMoveUp).not.toHaveBeenCalled();
    expect(p.onMoveDown).not.toHaveBeenCalled();
  });
  it('busy at the end of the list: that arrow stays natively disabled (Task 17)', () => {
    render({ busy: true, canReorderDown: false });
    expect(down()!.disabled).toBe(true);
    expect(up()!.disabled).toBe(false);
  });
  it('a press begun while busy does not move the row when it ends after (Codex, Task 17)', () => {
    const p = render({ busy: true });
    up()!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    p.busy = false; flushSync();
    up()!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true }));
    up()!.click();
    down()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    p.busy = true; flushSync(); p.busy = false; flushSync();
    expect(p.onMoveUp).not.toHaveBeenCalled();
    p.busy = true; flushSync();
    down()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    p.busy = false; flushSync();
    down()!.click();
    expect(p.onMoveDown).not.toHaveBeenCalled();
    up()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    up()!.click();
    expect(p.onMoveUp).toHaveBeenCalledTimes(1);
  });
  it('a mouse press on up and a Space press on down, begun while busy, do not move the row (Codex, Task 17)', () => {
    const p = render({ busy: true });
    up()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    down()!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    p.busy = false; flushSync();
    up()!.click();
    down()!.click();
    expect(p.onMoveUp).not.toHaveBeenCalled();
    expect(p.onMoveDown).not.toHaveBeenCalled();
  });
  it('a held Enter moves the row once, not again after each save (Fable, Task 17)', () => {
    const p = render();
    const enter = (repeat: boolean) => { up()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true })); up()!.click(); };
    enter(false);
    p.busy = true; flushSync();
    enter(true);
    p.busy = false; flushSync();
    enter(true);
    expect(p.onMoveUp).toHaveBeenCalledTimes(1);
    enter(false);
    expect(p.onMoveUp).toHaveBeenCalledTimes(2);
  });
  it('the arrows take their ids from the header id (Task 17)', () => {
    render();
    expect(up()!.id).toBe('h-up');
    expect(down()!.id).toBe('h-down');
  });
});

describe('AccordionHeader — inline title (D8)', () => {
  it('✎ turns the title into a focused field holding the title; the toggle leaves', async () => {
    render();
    pencil()!.click(); await settle();
    expect(input()!.value).toBe('Linear combinations');
    expect(input()!.getAttribute('aria-label')).toBe('Sequence title');
    expect(document.activeElement).toBe(input());
    expect(document.getElementById('h')).toBe(input());
  });
  it('Enter saves through onRename with the trimmed title and the number the rename opened with, then closes and refocuses ✎', async () => {
    const p = render({ changeNo: 3 });
    pencil()!.click(); await settle();
    p.changeNo = 5;   // the tree loads again under the open field
    type('  Combinations  '); key('Enter'); await settle();
    expect(p.onRename).toHaveBeenCalledWith('Combinations', 3, expect.any(Function));
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(pencil());
  });
  it('✓ saves like Enter', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('Combinations');
    btn('Save the sequence title')!.click(); await settle();
    expect(p.onRename).toHaveBeenCalledWith('Combinations', 0, expect.any(Function));
    expect(input()).toBeNull();
  });
  it('Esc cancels without a request and refocuses ✎', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('X'); key('Escape'); await settle();
    expect(p.onRename).not.toHaveBeenCalled();
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(pencil());
  });
  it('✕ cancels like Esc', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('X');
    btn('Cancel editing the sequence title')!.click(); await settle();
    expect(p.onRename).not.toHaveBeenCalled();
    expect(input()).toBeNull();
  });
  it('Esc does not bubble (an enclosing handler must not see it)', async () => {
    render();
    const spy = vi.fn();
    window.addEventListener('keydown', spy);
    pencil()!.click(); await settle();
    key('Escape');
    window.removeEventListener('keydown', spy);
    expect(spy).not.toHaveBeenCalled();
  });
  it('an empty title is refused in place', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('   '); key('Enter'); await settle();
    expect(p.onRename).not.toHaveBeenCalled();
    expect(target.querySelector('.err')!.textContent).toBe('Title is required');
    expect(input()!.getAttribute('aria-invalid')).toBe('true');
  });
  it('the alert is in place, empty, before the refusal fills it (VoiceOver drops one mounted with its text)', async () => {
    render();
    pencil()!.click(); await settle();
    const alert = target.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('');
    expect(input()!.hasAttribute('aria-describedby')).toBe(false);
    type(''); key('Enter'); await settle();
    expect(target.querySelector('[role="alert"]')).toBe(alert);
    expect(alert!.textContent).toBe('Title is required');
  });
  it('an unchanged title closes without a request', async () => {
    const p = render();
    pencil()!.click(); await settle();
    key('Enter'); await settle();
    expect(p.onRename).not.toHaveBeenCalled();
    expect(input()).toBeNull();
  });
  it('error keeps the field open with the message and the draft; typing clears it', async () => {
    render({ onRename: vi.fn(() => Promise.reject(new Error('nope'))) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(input()!.value).toBe('New');
    expect(target.querySelector('.err')!.textContent).toBe('Save failed');
    expect(document.activeElement).toBe(input());
    type('Newer');
    expect(target.querySelector('.err')!.textContent).toBe('');
    expect(input()!.hasAttribute('aria-describedby')).toBe(false);
  });
  it('an API error shows its message', async () => {
    render({ onRename: vi.fn(() => Promise.reject(new ApiError(409, 'Title already taken'))) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(target.querySelector('.err')!.textContent).toBe('Title already taken');
  });
  it('a failure that is not about the title leaves the title valid (review t5-r1)', async () => {
    render({ onRename: vi.fn(() => Promise.reject(new Error('nope'))) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(target.querySelector('.err')!.textContent).toBe('Save failed');
    expect(input()!.hasAttribute('aria-invalid')).toBe(false);
    expect(input()!.getAttribute('aria-describedby')).toBe(target.querySelector('.err')!.id);
  });
  it('a server validation error on the title (422) marks the title invalid (review t5-r2)', async () => {
    render({ onRename: vi.fn(() => Promise.reject(new ApiError(422, [{ loc: ['body', 'title'], msg: 'Must contain a Latin letter or digit', type: 'value_error' }]))) });
    pencil()!.click(); await settle();
    type('???'); key('Enter'); await settle();
    expect(target.querySelector('.err')!.textContent).toBe('Must contain a Latin letter or digit');
    expect(input()!.getAttribute('aria-invalid')).toBe('true');
  });
  it('a title conflict (409) marks the title invalid (review t5-r1)', async () => {
    render({ onRename: vi.fn(() => Promise.reject(new ApiError(409, 'Title already taken'))) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(input()!.getAttribute('aria-invalid')).toBe('true');
  });
  it('while saving, a second Enter sends nothing and the field is read-only', async () => {
    let release!: () => void;
    const p = render({ onRename: vi.fn(() => new Promise<void>((r) => { release = r; })) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(input()!.readOnly).toBe(true);
    key('Enter'); await settle();
    expect(p.onRename).toHaveBeenCalledTimes(1);
    release(); await settle();
    expect(input()).toBeNull();
  });
  it('rename is guard-dirty only when the draft differs; discardAll closes it', async () => {
    render();
    pencil()!.click(); await settle();
    expect(registry.isAnyDirty()).toBe(false);
    type('Changed');
    expect(registry.isAnyDirty()).toBe(true);
    registry.discardAll(); flushSync();
    expect(input()).toBeNull();
  });
  it('read-only flip closes the field', async () => {
    const p = render();
    pencil()!.click(); await settle();
    p.canEditTitle = false; flushSync();
    expect(input()).toBeNull();
  });
  it('leaving the focus closes the field', async () => {
    const p = render();
    pencil()!.click(); await settle();
    p.mode = 'open-parent'; flushSync();
    expect(input()).toBeNull();
  });
  it('a failure after the field closed (e.g. Back mid-save) toasts instead', async () => {
    let reject!: (e: unknown) => void;
    const p = render({ onRename: vi.fn(() => new Promise<void>((_r, j) => { reject = j; })) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    p.mode = 'open-parent'; flushSync();
    reject(new Error('x')); await settle();
    expect(toasts.list.map((t) => t.message)).toContain('Save failed');
  });
});

describe('AccordionHeader — backlog round (VR-B)', () => {
  it('Enter mid-IME does not commit a title', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('New');
    input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false, bubbles: true, cancelable: true }));
    await settle();
    expect(p.onRename).not.toHaveBeenCalled();
    expect(input()).not.toBeNull();
  });
  it('a read-only flip under an edited title toasts and refocuses the row', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('Changed');
    p.canEditTitle = false; flushSync(); await settle();
    expect(input()).toBeNull();
    expect(toasts.list.map((t) => [t.message, t.kind])).toEqual([['Editing closed — this version is no longer editable', 'info']]);
    expect(document.activeElement).toBe(target.querySelector('#h'));
  });
  it('a read-only flip under an unchanged title closes without a toast', async () => {
    const p = render();
    pencil()!.click(); await settle();
    p.canEditTitle = false; flushSync(); await settle();
    expect(input()).toBeNull();
    expect(toasts.list).toEqual([]);
    expect(document.activeElement).toBe(target.querySelector('#h'));
  });
  it('a read-only flip mid-save leaves the message to the save', async () => {
    let release!: () => void;
    const p = render({ onRename: vi.fn(() => new Promise<void>((r) => { release = r; })) });
    pencil()!.click(); await settle();
    type('Changed'); key('Enter'); await settle();
    p.canEditTitle = false; flushSync(); await settle();
    expect(input()).toBeNull();
    expect(toasts.list).toEqual([]);
    expect(document.activeElement).toBe(target.querySelector('#h'));
    release(); await settle();
  });
  it('an offline rename says OFFLINE_MESSAGE', async () => {
    render({ onRename: vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(target.querySelector('.err')!.textContent).toBe('Could not reach server. Check your connection.');
  });
  it('a mode close of an edited title neither toasts nor moves focus to the row', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('Changed');
    p.mode = 'open-parent'; flushSync(); await settle();
    expect(input()).toBeNull();
    expect(toasts.list).toEqual([]);
    expect(document.activeElement).not.toBe(target.querySelector('#h'));
  });
  it('a read-only flip that also brings a new title does not toast an untouched field', async () => {
    const p = render();
    pencil()!.click(); await settle();
    p.title = 'Renamed elsewhere'; p.canEditTitle = false; flushSync(); await settle();
    expect(input()).toBeNull();
    expect(toasts.list).toEqual([]);
  });
  it('a read-only flip does not take focus the author moved elsewhere', async () => {
    const p = render();
    pencil()!.click(); await settle();
    type('Changed');
    const other = document.createElement('button');
    document.body.appendChild(other);
    other.focus();
    p.canEditTitle = false; flushSync(); await settle();
    expect(document.activeElement).toBe(other);
    other.remove();
  });
  it('✎ is disabled while a closed rename still saves', async () => {
    let release!: () => void;
    const p = render({ onRename: vi.fn(() => new Promise<void>((r) => { release = r; })) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    p.mode = 'open-parent'; flushSync();
    p.mode = 'open-focus'; flushSync();
    expect(pencil()!.disabled).toBe(true);
    release(); await settle();
    expect(pencil()!.disabled).toBe(false);
  });
  it('the leave guard does not ask while a rename is saving', async () => {
    let reject!: (e: unknown) => void;
    render({ onRename: vi.fn(() => new Promise<void>((_r, j) => { reject = j; })) });
    pencil()!.click(); await settle();
    type('New'); key('Enter'); await settle();
    expect(registry.isAnyDirty()).toBe(false);
    reject(new Error('x')); await settle();
    expect(registry.isAnyDirty()).toBe(true);
  });
  it('the ✕ Cancel rings gray; ✓ does not', async () => {
    render();
    pencil()!.click(); await settle();
    expect(btn('Cancel editing the sequence title')!.classList.contains('cancel')).toBe(true);
    expect(btn('Save the sequence title')!.classList.contains('cancel')).toBe(false);
  });
});

// Task 15: a block's publishing state and its button sit on the header row.
describe('AccordionHeader — publishing spots', () => {
  const blk = { level: 'block' as const, title: 'Vectors', slug: 'vectors', index: 2 };
  const status = createRawSnippet(() => ({ render: () => '<span class="st-x" id="st-x">Draft</span>' }));
  const action = createRawSnippet(() => ({ render: () => '<button class="ac-x">Publish</button>' }));
  it('draws the status spot after the title and the action spot before the arrows', () => {
    render({ ...blk, status, action });
    const row = target.querySelector('.acc-row')!;
    const order = [...row.querySelectorAll('.title, .st-x, .ac-x, button[data-glyph]')]
      .map((e) => e.getAttribute('data-glyph') ?? e.className.split(' ')[0]);
    // The button sits directly before the arrows (owner, 2026-12-09).
    expect(order).toEqual(['title', 'st-x', 'pencil', 'ac-x', 'up', 'down', 'trash', 'chevron']);
    // The state is read with the title, which stays the toggle's name.
    const toggle = target.querySelector('button.toggle')!;
    expect(toggle.getAttribute('aria-label')).toBe('Vectors');
    const desc = toggle.getAttribute('aria-describedby')!;
    expect(document.getElementById(desc)!.textContent).toBe('Draft');
  });
  it('draws neither spot while renaming', async () => {
    render({ ...blk, status, action });
    btn('Edit the block title')!.click();
    await settle();
    expect(input()).not.toBeNull();
    expect(target.querySelector('.st-x')).toBeNull();
    expect(target.querySelector('.ac-x')).toBeNull();
  });
  it('a row without spots is unchanged', () => {
    render();
    expect(target.querySelector('.status')).toBeNull();
    expect(target.querySelector('button.toggle')!.hasAttribute('aria-describedby')).toBe(false);
    const glyphs = [...target.querySelectorAll('.actions button')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs).toEqual(['pencil', 'up', 'down', 'trash', 'chevron']);
  });
});
