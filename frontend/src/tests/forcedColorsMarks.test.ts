import { describe, expect, it } from 'vitest';
import header from '../components/chrome/AppHeader.svelte?raw';
import single from '../components/items/quiz/SingleChoiceQuestion.svelte?raw';
import panel from '../pages/superuser/SuperuserShell.svelte?raw';

// The body of the component's `@media (forced-colors: active)` block.
function forcedBlock(src: string): string {
  const at = src.indexOf('@media (forced-colors: active)');
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i).replace(/\s+/g, ' ');
  }
  return '';
}

describe('high contrast keeps marks that are drawn only in colour', () => {
  it('the header rings the current page, as the bold weight alone is too faint', () => {
    expect(forcedBlock(header)).toContain('.links a[aria-current="page"] { outline: 2px solid; outline-offset: -2px; }');
  });

  it('the superuser panel rings its current page the same way', () => {
    expect(forcedBlock(panel)).toContain('.su-pill[aria-current="page"] { outline: 2px solid; outline-offset: -2px; }');
  });

  it('the superuser panel greys its waiting pills during a save', () => {
    expect(forcedBlock(panel)).toContain('.su-pill[aria-disabled="true"] { color: GrayText; }');
  });

  it('a chosen single choice option keeps its dot, drawn in the text colour', () => {
    expect(forcedBlock(single)).toContain('.ctl .dot { forced-color-adjust: none; background: CanvasText; }');
  });
});
