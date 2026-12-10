// The superuser panel's hover list: an element's `data-tip` as a fixed tooltip the pointer can move onto.
import { tick } from 'svelte';
import { on } from 'svelte/events';
import { tipSpace } from './tipSpace';
import { tipHover } from './tipHover';

export interface HoverTip { text: string; top: number; maxH: number; below: boolean; left?: number; right?: number }

export class HoverList {
  /** What <HoverListBox> shows; null while no list is open. */
  tip = $state<HoverTip | null>(null);
  /** The box's element, bound by <HoverListBox>. */
  box = $state<HTMLElement | null>(null);
  #tipEl: HTMLElement | null = null;
  #focusEl: HTMLElement | null = null;
  // The chip the keyboard is on, kept after Escape or a hand-back closes its tip.
  #keyEl: HTMLElement | null = null;
  // A press on the tip blurs its chip; that blur keeps the tip.
  #pressing = false;
  // A press on a tip moves focus to the tip; the keyboard-focused chip gets it back when the tip closes.
  #returnTo: HTMLElement | null = null;
  #returning = false;
  // The pointer can move from a chip onto its tip; leaving the tip closes it.
  #hover = tipHover(() => this.restore());

  #place(el: HTMLElement): void {
    const text = el.dataset.tip ?? '';
    // Layout px: the fixed tip is placed in the zoomed space.
    const s = tipSpace();
    const r = s.box(el.getBoundingClientRect());
    const below = r.top < s.height / 2;
    const top = below ? r.bottom + 4 : r.top - 4;
    // A long list scrolls inside the room on its side.
    const maxH = below ? s.height - top - 8 : top - 8;
    if (el !== this.#tipEl && this.box) this.box.scrollTop = 0;
    this.#tipEl = el;
    // Near the right edge the tip ends where the chip ends, so it stays under the pointer's path.
    this.tip = r.left > s.width - 328
      ? { text, below, top, maxH, right: Math.max(8, s.width - r.right) }
      : { text, below, top, maxH, left: Math.max(8, r.left) };
  }
  #hide(): void {
    const back = this.#returnTo;
    const box = this.box;
    this.tip = null; this.#tipEl = null; this.#pressing = false; this.#returnTo = null;
    if (back?.isConnected && box && document.activeElement === box) {
      this.#returning = true;
      // focusVisible: a focus from the mouse-pressed tip would show no ring.
      back.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      this.#returning = false;
    }
  }

  /** An attachment for a chip that carries its list in `data-tip`. */
  anchor = (el: HTMLElement): (() => void) => {
    const offs = [
      on(el, 'mouseenter', () => { this.#hover.cancel(); this.#place(el); }),
      on(el, 'mouseleave', this.#hover.leaveAnchor),
      // Only keyboard focus keeps a tip after a mouse-out.
      on(el, 'focus', () => {
        if (this.#returning) { this.#keyEl = el; return; }
        this.#returnTo = null;
        this.#hover.cancel();
        this.#place(el);
        this.#focusEl = el.matches(':focus-visible') ? el : null;
        this.#keyEl = this.#focusEl;
      }),
      on(el, 'blur', () => {
        if (this.#focusEl === el) this.#focusEl = null;
        if (this.#keyEl === el) this.#keyEl = null;
        if (this.#tipEl === el && !this.#pressing) this.#hide();
      }),
    ];
    return () => {
      for (const off of offs) off();
      // A chip a re-render removes gets no mouse-out, so its tip goes with it.
      if (this.#focusEl === el) this.#focusEl = null;
      if (this.#keyEl === el) this.#keyEl = null;
      if (this.#tipEl === el) this.#hide();
    };
  };

  /** For a scroll or a resize: a focused chip's tip moves with it, any other closes. */
  restore = (): void => {
    if (this.#focusEl && document.activeElement === this.#focusEl) this.#place(this.#focusEl);
    else this.#hide();
  };

  /** After a reload: a tip on a chip that stays follows its new place and list. */
  follow = (): void => {
    void tick().then(() => { if (this.#tipEl?.isConnected) this.#place(this.#tipEl); });
  };

  // The rest is for <HoverListBox>.
  key = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { this.#hover.cancel(); this.#hide(); this.#focusEl = null; }
  };
  enterBox = (): void => { this.#hover.enterTip(); };
  leaveBox = (): void => { this.#pressing = false; this.#hover.leaveTip(); };
  // A chip under the tip takes over once the pointer reaches it, unless a drag-select is on.
  move = (e: MouseEvent): void => {
    if (e.buttons) return;
    const under = document.elementsFromPoint?.(e.clientX, e.clientY) ?? [];
    const chip = under.map((n) => n.closest<HTMLElement>('[data-tip]')).find((c) => c && c !== this.#tipEl);
    if (chip) { this.#hover.cancel(); this.#place(chip); }
  };
  press = (): void => {
    this.#pressing = true;
    if (this.#keyEl) this.#returnTo = this.#keyEl;
  };
  release = (): void => { this.#pressing = false; };
  cancel = (): void => { this.#hover.cancel(); };
}
