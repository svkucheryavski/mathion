import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FormulaPreview from '../components/formula/FormulaPreview.svelte';

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function show(props: Record<string, unknown>) {
  app = mount(FormulaPreview, {
    target: document.body,
    props: { kind: 'math', names: ['x'], caseSensitive: false, errorId: 'e1', ...props } as never,
  });
  flushSync();
}

describe('FormulaPreview', () => {
  it('draws a readable formula in a focusable box, with no live region', () => {
    show({ text: 'x^2' });
    const box = document.querySelector('.formula-box');
    expect(box?.getAttribute('tabindex')).toBe('0');
    expect(box?.querySelector('math msup')).not.toBeNull();
    expect(document.querySelector('[aria-live]')).toBeNull();
    expect(document.getElementById('e1')).toBeNull();
  });

  it('shows the error for an unknown name, and none when names are not checked', () => {
    show({ text: 'y+1' });
    expect(document.getElementById('e1')?.textContent).toBe('y is not a variable of this question.');
    unmount(app!);
    show({ text: 'y+1', checkNames: false });
    expect(document.getElementById('e1')).toBeNull();
    expect(document.querySelector('.formula-box math')).not.toBeNull();
  });

  it('shows nothing for an empty field', () => {
    show({ text: '  ' });
    expect(document.querySelector('.formula-box')).toBeNull();
    expect(document.getElementById('e1')).toBeNull();
  });

  it('draws chemistry with its hint', () => {
    show({ text: 'SO4^-2', kind: 'chem' });
    expect(document.querySelector('.formula-box math')).not.toBeNull();
    expect(document.getElementById('e1')?.textContent).toBe('Write the charge count first: 2-.');
  });
});
