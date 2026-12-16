import { describe, it, expect, afterEach } from 'vitest';
import { isSaveKey } from '../lib/dnd/boardDialog.svelte';

afterEach(() => { document.body.replaceChildren(); });

function panel(id: string): HTMLInputElement {
  const s = document.body.appendChild(document.createElement('section'));
  s.className = 'modal-panel';
  s.setAttribute('aria-labelledby', id);
  s.innerHTML = `<h2 id="${id}">T</h2><input>`;
  return s.querySelector('input')!;
}
const key = (target: EventTarget, o: KeyboardEventInit) => {
  const e = new KeyboardEvent('keydown', { key: 's', bubbles: true, ...o });
  Object.defineProperty(e, 'target', { value: target });
  return e;
};

describe('isSaveKey (item 6)', () => {
  it('Cmd+S or Ctrl+S inside this dialog saves; a capital S too', () => {
    const f = panel('a');
    expect(isSaveKey(key(f, { metaKey: true }), 'a')).toBe(true);
    expect(isSaveKey(key(f, { ctrlKey: true }), 'a')).toBe(true);
    expect(isSaveKey(key(f, { ctrlKey: true, key: 'S' }), 'a')).toBe(true);
  });

  it('not without Cmd/Ctrl, not with Alt or Shift, not another key', () => {
    const f = panel('a');
    expect(isSaveKey(key(f, {}), 'a')).toBe(false);
    expect(isSaveKey(key(f, { ctrlKey: true, altKey: true }), 'a')).toBe(false);
    expect(isSaveKey(key(f, { metaKey: true, shiftKey: true }), 'a')).toBe(false);
    expect(isSaveKey(key(f, { ctrlKey: true, key: 'd' }), 'a')).toBe(false);
  });

  it('not from another dialog, nor from loose focus when this dialog is not on top', () => {
    panel('a');
    const other = panel('b');
    expect(isSaveKey(key(other, { ctrlKey: true }), 'a')).toBe(false);
    expect(isSaveKey(key(document.body, { ctrlKey: true }), 'a')).toBe(false);
  });
});
