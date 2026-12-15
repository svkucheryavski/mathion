import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import ZoneName from '../components/editor/quiz/board/ZoneName.svelte';
import source from '../components/editor/quiz/board/ZoneName.svelte?raw';

let target: HTMLDivElement;
let cmp: ReturnType<typeof mount> | null = null;
afterEach(() => { if (cmp) unmount(cmp); cmp = null; target?.remove(); });

function render(number: number, label: string) {
  target = document.createElement('div');
  document.body.appendChild(target);
  cmp = mount(ZoneName, { target, props: { number, label } });
  flushSync();
}

describe('ZoneName', () => {
  it('shows the number and the trimmed label', () => {
    render(2, ' Sea ');
    // A no-break space keeps the number on the label's line.
    expect(target.textContent).toBe('2.\u00a0Sea');
    expect(target.querySelector('.zone-none')).toBeNull();
  });

  it('shows a muted "no label" for a blank label', () => {
    render(1, '   ');
    expect(target.textContent).toBe('1.\u00a0no label');
    expect(target.querySelector('.zone-none')?.textContent).toBe('no label');
  });

  it('drops invisible characters around a label, so nothing breaks after the number', () => {
    render(4, '\u200b Sea\u200b\u00ad');
    expect(target.textContent).toBe('4.\u00a0Sea');
  });

  it('counts a label of invisible characters as no label', () => {
    render(1, '\u200b\u00ad');
    expect(target.textContent).toBe('1.\u00a0no label');
  });

  it('counts a label of only a direction mark as no label', () => {
    render(1, '\u200e ');
    expect(target.textContent).toBe('1.\u00a0no label');
  });

  it('may shrink below its longest word, so Safari wraps it in a flex label', () => {
    // jsdom has no layout; WebKit kept the name at its full width without this rule.
    expect(source).toMatch(/\.zone-name \{[^}]*\bmin-width: 0;[^}]*\boverflow-wrap: anywhere;/);
  });

  it('is one element', () => {
    render(3, 'Beach');
    expect([...target.children].map((c) => `${c.tagName} ${c.className}`)).toEqual([expect.stringMatching(/^SPAN zone-name\b/)]);
    // The whole name sits inside it, so the dialogs' flex labels keep it together.
    expect(target.children[0]!.textContent).toBe(target.textContent);
    expect(target.textContent).toBe('3.\u00a0Beach');
  });
});
