// A box whose text overflows becomes a named Tab stop, so the keyboard can scroll it (Safari too).
// Pass the content too, so a new content re-runs the attachment.
// axis 'x' ignores height, for a box that only scrolls sideways (a fraction stands a little taller).
// A null label gives a bare Tab stop, for a text inside a label whose control must keep its own name.
export function scrollStop(label: string | null, content?: unknown, axis: 'x' | 'y' | 'both' = 'both') {
  return (el: HTMLElement) => {
    void content;
    const check = () => {
      const tall = axis !== 'x' && el.scrollHeight > el.clientHeight + 1;
      const wide = axis !== 'y' && el.scrollWidth > el.clientWidth + 1;
      if (tall || wide) {
        el.tabIndex = 0;
        if (label !== null) {
          el.setAttribute('role', 'region');
          el.setAttribute('aria-label', label);
        }
      } else {
        for (const a of ['tabindex', 'role', 'aria-label']) el.removeAttribute(a);
      }
    };
    check();
    // A label drops a click on a Tab stop inside it (the standard), so pass it to the control.
    const pass = (e: MouseEvent) => {
      const control = el.closest('label')?.control;
      if (!control || !el.hasAttribute('tabindex')) return;
      // A link inside the text is followed, as on a plain label.
      const link = e.target instanceof Element ? e.target.closest('a') : null;
      if (link && el.contains(link)) return;
      // A drag that selected text is no click on the answer, as on a plain label.
      if (e.detail === 1 && getSelection()?.type === 'Range') return;
      e.preventDefault();
      control.focus();
      control.click();
    };
    el.addEventListener('click', pass);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(el);
    // The text itself can grow without the box changing size (a late font).
    for (const c of el.children) ro?.observe(c);
    return () => {
      ro?.disconnect();
      el.removeEventListener('click', pass);
    };
  };
}
