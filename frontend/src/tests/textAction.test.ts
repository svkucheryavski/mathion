// The shared underline for clickable text with no box (text actions).
import { describe, it, expect } from 'vitest';
import appHeader from '../components/chrome/AppHeader.svelte?raw';
import superuserShell from '../pages/superuser/SuperuserShell.svelte?raw';

const fs = () => process.getBuiltinModule('node:fs');
// A `.css?raw` import is empty under vitest, so read the file itself.
const base = fs().readFileSync('src/styles/base.css', 'utf8');

const RULES = `.text-action, .text-action:hover, .text-action-label {
  text-decoration-line: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
button.text-action:is(:disabled, [aria-disabled="true"]):not([aria-busy="true"]),
button:is(:disabled, [aria-disabled="true"]):not([aria-busy="true"]) .text-action-label {
  text-decoration-line: none;
}
@media (hover: hover) {
  .text-action:hover:not(:disabled, [aria-disabled="true"], [aria-busy="true"]),
  button:hover:not(:disabled, [aria-disabled="true"], [aria-busy="true"]) .text-action-label {
    text-decoration-thickness: 2px;
  }
}`;

describe('the shared text-action rules', () => {
  it('base.css holds the three rules verbatim', () => {
    expect(base).toContain(RULES);
  });

  it('they sit after a:hover in base.css', () => {
    const hover = base.indexOf('a:hover');
    expect(hover).toBeGreaterThan(-1);
    expect(base.indexOf(RULES)).toBeGreaterThan(hover);
  });
});

describe('navigation ghost buttons stay plain', () => {
  it('Logout passes plain', () => {
    expect(appHeader).toMatch(/<Button variant="ghost" plain[^>]*>Logout</);
  });

  it('Sign out passes plain', () => {
    expect(superuserShell).toMatch(/<Button variant="ghost" plain[^>]*>Sign out</);
  });
});
